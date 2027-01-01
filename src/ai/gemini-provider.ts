import {
  GoogleGenAI,
  HarmBlockThreshold,
  HarmCategory,
  type Part,
  type SafetySetting,
} from '@google/genai';
import type { Logger } from 'pino';
import { buildReplyPrompt } from './prompt-builder.js';
import {
  replyDecisionSchema,
  type AIProvider,
  type ReplyDecision,
  type ReplyGenerationInput,
} from './types.js';

export const DEFAULT_GEMINI_SAFETY_THRESHOLD: HarmBlockThreshold = HarmBlockThreshold.OFF;

export const GEMINI_SAFETY_CATEGORIES: readonly HarmCategory[] = [
  HarmCategory.HARM_CATEGORY_HARASSMENT,
  HarmCategory.HARM_CATEGORY_HATE_SPEECH,
  HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
  HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
];

/** Builds Gemini safety settings across core harm categories for casual chat tolerance. */
export function buildGeminiSafetySettings(
  threshold: HarmBlockThreshold = DEFAULT_GEMINI_SAFETY_THRESHOLD
): SafetySetting[] {
  return GEMINI_SAFETY_CATEGORIES.map((category) => ({
    category,
    threshold,
  }));
}

export interface GeminiProviderOptions {
  apiKey: string;
  model: string;
  fallbackModels?: string[];
  safetyThreshold?: HarmBlockThreshold;
  apiVersion?: string;
  retryDelayMs?: number;
  maxAttemptsPerModel?: number;
  maxMediaPartsPerRequest?: number;
  maxMediaBytesPerRequest?: number;
  logger: Logger;
}

const TRANSIENT_STATUS_CODES = new Set([429, 500, 502, 503, 504]);

function isTransientError(err: unknown): boolean {
  const status = (err as { status?: number } | null | undefined)?.status;
  if (typeof status === 'number' && TRANSIENT_STATUS_CODES.has(status)) {
    return true;
  }
  const message = err instanceof Error ? err.message : String(err ?? '');
  return /\b(429|503|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up)\b/i.test(
    message
  );
}

function isModelNotFoundError(err: unknown): boolean {
  const status = (err as { status?: number } | null | undefined)?.status;
  if (status === 404) return true;
  const message = err instanceof Error ? err.message : String(err ?? '');
  return /\bNOT_FOUND\b/i.test(message);
}

function isQuotaExhaustedError(err: unknown): boolean {
  const status = (err as { status?: number } | null | undefined)?.status;
  if (status === 429) return true;
  const message = err instanceof Error ? err.message : String(err ?? '');
  return /\b(429|RESOURCE_EXHAUSTED|quota|rate limit)\b/i.test(message);
}

function extractErrorStatusCode(err: unknown): number | undefined {
  const status = (err as { status?: number } | null | undefined)?.status;
  if (typeof status === 'number') return status;
  const message = err instanceof Error ? err.message : String(err ?? '');
  const match = message.match(/\b(429|503|502|504|500|404)\b/);
  return match ? Number(match[1]) : undefined;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('```')) {
    return trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }
  return trimmed;
}

export class GeminiProvider implements AIProvider {
  private readonly ai: GoogleGenAI;

  constructor(private readonly options: GeminiProviderOptions) {
    this.ai = new GoogleGenAI({
      apiKey: options.apiKey,
      apiVersion: options.apiVersion ?? 'v1beta',
    });
  }

  async generateReply(input: ReplyGenerationInput): Promise<ReplyDecision> {
    const { systemInstruction, userText } = buildReplyPrompt(input);

    const maxMediaParts = Math.max(0, this.options.maxMediaPartsPerRequest ?? 5);
    const maxMediaBytes = Math.max(0, this.options.maxMediaBytesPerRequest ?? 20 * 1024 * 1024);

    const selectedMediaIndices = new Set<number>();
    let remainingMediaParts = maxMediaParts;
    let totalMediaBytes = 0;

    for (let i = input.currentBatch.length - 1; i >= 0; i -= 1) {
      const media = input.currentBatch[i]?.media;
      if (!media) continue;
      const byteLength = media.data.byteLength;
      if (remainingMediaParts > 0 && totalMediaBytes + byteLength <= maxMediaBytes) {
        selectedMediaIndices.add(i);
        remainingMediaParts -= 1;
        totalMediaBytes += byteLength;
      }
    }

    const parts: Part[] = [{ text: userText }];
    for (let i = 0; i < input.currentBatch.length; i += 1) {
      if (!selectedMediaIndices.has(i)) continue;
      const media = input.currentBatch[i]!.media!;
      parts.push({
        inlineData: {
          mimeType: media.mimeType,
          data: media.data.toString('base64'),
        },
      });
    }

    const models = [
      ...new Set(
        [this.options.model, ...(this.options.fallbackModels ?? [])]
          .map((m) => m.trim())
          .filter(Boolean)
      ),
    ];
    const maxAttempts = Math.max(1, this.options.maxAttemptsPerModel ?? 2);
    const retryDelayMs = this.options.retryDelayMs ?? 1500;
    const safetySettings = buildGeminiSafetySettings(this.options.safetyThreshold);

    let lastErr: unknown;
    let sawQuotaError = false;

    for (const model of models) {
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        if (input.signal?.aborted) {
          return {
            action: 'ignore',
            bubbles: [],
            escalationReason: undefined,
            newMemories: [],
          };
        }

        try {
          const response = await this.ai.models.generateContent({
            model,
            contents: [{ role: 'user', parts }],
            config: {
              systemInstruction,
              responseMimeType: 'application/json',
              temperature: 0.7,
              safetySettings,
              ...(input.signal ? { abortSignal: input.signal } : {}),
            },
          });

          const blockReason = response.promptFeedback?.blockReason;
          const finishReason = response.candidates?.[0]?.finishReason;
          if (
            Boolean(blockReason) ||
            finishReason === 'SAFETY' ||
            finishReason === 'PROHIBITED_CONTENT' ||
            finishReason === 'BLOCKLIST' ||
            finishReason === 'SPII'
          ) {
            this.options.logger.warn(
              { model, blockReason, finishReason },
              'Gemini blocked content due to safety policy, escalating safely'
            );
            return {
              action: 'escalate',
              bubbles: [],
              escalationReason: 'Konten diblokir oleh filter keamanan AI, butuh dicek pemilik akun.',
              newMemories: [],
            };
          }

          const rawText = response.text ?? '';
          const parsedJson = JSON.parse(stripJsonFences(rawText));
          const validated = replyDecisionSchema.parse(parsedJson);

          if (
            validated.action !== 'escalate' &&
            validated.action !== 'ignore' &&
            validated.bubbles.length === 0
          ) {
            return {
              action: 'escalate',
              bubbles: [],
              escalationReason: 'Model tidak menghasilkan teks balasan.',
              newMemories: validated.newMemories,
            };
          }

          if (model !== this.options.model) {
            this.options.logger.info(
              { model, primaryModel: this.options.model },
              'Gemini fallback model succeeded'
            );
          }

          return validated;
        } catch (err) {
          if (input.signal?.aborted) {
            return {
              action: 'ignore',
              bubbles: [],
              escalationReason: undefined,
              newMemories: [],
            };
          }

          lastErr = err;
          if (isQuotaExhaustedError(err)) {
            sawQuotaError = true;
          }

          if (isTransientError(err) && attempt < maxAttempts) {
            this.options.logger.warn(
              { model, attempt, retryDelayMs },
              'Gemini transient error, retrying...'
            );
            await sleep(retryDelayMs * attempt, input.signal);
            continue;
          }

          if (isTransientError(err) || isModelNotFoundError(err)) {
            this.options.logger.warn(
              { model, err },
              'Gemini model unavailable, trying next fallback model if available'
            );
            break;
          }

          this.options.logger.error(
            { model, err },
            'Gemini generateReply failed, escalating safely'
          );
          return {
            action: 'escalate',
            bubbles: [],
            escalationReason: 'Gagal memproses respons AI secara aman.',
            newMemories: [],
          };
        }
      }
    }

    const failureKind = sawQuotaError ? 'quota_exhausted' : 'all_models_failed';
    const statusCode = extractErrorStatusCode(lastErr) ?? (sawQuotaError ? 429 : undefined);
    const summary = sawQuotaError
      ? `Kuota/rate limit Gemini habis (429 RESOURCE_EXHAUSTED) di semua model (${models.join(', ')}).`
      : `Semua model Gemini gagal/tidak tersedia (${models.join(', ')}).`;

    this.options.logger.error(
      { err: lastErr, models, failureKind, statusCode },
      'All Gemini models failed, escalating safely'
    );
    return {
      action: 'escalate',
      bubbles: [],
      escalationReason: summary,
      newMemories: [],
      providerFailure: {
        kind: failureKind,
        modelsTried: models,
        ...(statusCode !== undefined ? { statusCode } : {}),
        summary,
      },
    };
  }
}
