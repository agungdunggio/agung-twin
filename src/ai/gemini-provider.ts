import { GoogleGenAI, type Part } from '@google/genai';
import type { Logger } from 'pino';
import { buildReplyPrompt } from './prompt-builder.js';
import {
  replyDecisionSchema,
  type AIProvider,
  type ReplyDecision,
  type ReplyGenerationInput,
} from './types.js';

export interface GeminiProviderOptions {
  apiKey: string;
  model: string;
  fallbackModels?: string[];
  apiVersion?: string;
  retryDelayMs?: number;
  maxAttemptsPerModel?: number;
  logger: Logger;
}

const TRANSIENT_STATUS_CODES = new Set([429, 500, 502, 503, 504]);

function isTransientError(err: unknown): boolean {
  const status = (err as { status?: number } | null | undefined)?.status;
  if (typeof status === 'number' && TRANSIENT_STATUS_CODES.has(status)) {
    return true;
  }
  const message = err instanceof Error ? err.message : String(err ?? '');
  return /\b(429|503|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand)\b/i.test(message);
}

function isModelNotFoundError(err: unknown): boolean {
  const status = (err as { status?: number } | null | undefined)?.status;
  if (status === 404) return true;
  const message = err instanceof Error ? err.message : String(err ?? '');
  return /\bNOT_FOUND\b/i.test(message);
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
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

    const parts: Part[] = [{ text: userText }];
    for (const msg of input.currentBatch) {
      if (msg.media) {
        parts.push({
          inlineData: {
            mimeType: msg.media.mimeType,
            data: msg.media.data.toString('base64'),
          },
        });
      }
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

    let lastErr: unknown;

    for (const model of models) {
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
          const response = await this.ai.models.generateContent({
            model,
            contents: [{ role: 'user', parts }],
            config: {
              systemInstruction,
              responseMimeType: 'application/json',
              temperature: 0.7,
            },
          });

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
          lastErr = err;

          if (isTransientError(err) && attempt < maxAttempts) {
            this.options.logger.warn(
              { model, attempt, retryDelayMs },
              'Gemini transient error, retrying...'
            );
            await sleep(retryDelayMs * attempt);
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

    this.options.logger.error({ err: lastErr, models }, 'All Gemini models failed, escalating safely');
    return {
      action: 'escalate',
      bubbles: [],
      escalationReason: 'Gagal memproses respons AI secara aman.',
      newMemories: [],
    };
  }
}
