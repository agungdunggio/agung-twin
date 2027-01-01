import type { Logger } from 'pino';
import { buildReplyPrompt } from './prompt-builder.js';
import {
  replyDecisionSchema,
  type AIProvider,
  type ReplyDecision,
  type ReplyGenerationInput,
} from './types.js';

export interface OpenAICompatibleProviderOptions {
  providerName: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  fallbackModels?: string[];
  extraHeaders?: Record<string, string>;
  useJsonResponseFormat?: boolean;
  retryDelayMs?: number;
  maxAttemptsPerModel?: number;
  requestTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  logger: Logger;
}

const TRANSIENT_STATUS_CODES = new Set([429, 500, 502, 503, 504]);

/**
 * Extracts a JSON object string from LLM output that may include reasoning
 * blocks (`<think>...</think>`), markdown code fences, or surrounding prose.
 */
export function extractJsonText(raw: string): string {
  let cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }

  if (!cleaned.startsWith('{')) {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      cleaned = cleaned.slice(firstBrace, lastBrace + 1).trim();
    }
  }

  return cleaned;
}

/**
 * Redacts API keys and bearer tokens from provider error text, collapses
 * whitespace, and truncates to 200 characters for safe logging.
 */
export function sanitizeProviderErrorText(raw: string, apiKey: string): string {
  let sanitized = raw;
  if (apiKey) {
    sanitized = sanitized.split(apiKey).join('[REDACTED]');
  }
  sanitized = sanitized.replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]');
  return sanitized.replace(/\s+/g, ' ').trim().slice(0, 200);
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

function extractMessageText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (
          part &&
          typeof part === 'object' &&
          'text' in part &&
          typeof (part as { text?: unknown }).text === 'string'
        ) {
          return (part as { text: string }).text;
        }
        return '';
      })
      .join('');
  }
  return '';
}

function isIgnoreDecision(): ReplyDecision {
  return {
    action: 'ignore',
    bubbles: [],
    escalationReason: undefined,
    newMemories: [],
  };
}

async function readBoundedText(response: Response, maxBytes = 8192): Promise<string> {
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let totalBytes = 0;
    let text = '';
    try {
      while (totalBytes < maxBytes) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          const remaining = maxBytes - totalBytes;
          const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
          totalBytes += slice.byteLength;
          text += decoder.decode(slice, { stream: totalBytes < maxBytes });
        }
      }
      if (totalBytes >= maxBytes) {
        await reader.cancel().catch(() => {});
      }
    } finally {
      reader.releaseLock();
    }
    return text + decoder.decode();
  }
  return (await response.text()).slice(0, maxBytes);
}

interface ChatCompletionsChoice {
  finish_reason?: string | null;
  message?: {
    content?: unknown;
  };
}

interface ChatCompletionsResponse {
  choices?: ChatCompletionsChoice[];
}

export class OpenAICompatibleProvider implements AIProvider {
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly options: OpenAICompatibleProviderOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.fetchFn = options.fetchImpl ?? globalThis.fetch;
  }

  async generateReply(input: ReplyGenerationInput): Promise<ReplyDecision> {
    if (input.signal?.aborted) {
      return isIgnoreDecision();
    }

    if (input.currentBatch.some((m) => m.media !== undefined)) {
      this.options.logger.warn(
        { provider: this.options.providerName },
        'Fallback provider does not support media attachments, escalating safely'
      );
      return {
        action: 'escalate',
        bubbles: [],
        escalationReason:
          'Provider fallback tidak mendukung lampiran media (foto/voice note), butuh dicek pemilik akun.',
        newMemories: [],
      };
    }

    const { systemInstruction, userText } = buildReplyPrompt(input);
    const models = [
      ...new Set(
        [this.options.model, ...(this.options.fallbackModels ?? [])]
          .map((m) => m.trim())
          .filter(Boolean)
      ),
    ];
    const maxAttempts = Math.max(1, this.options.maxAttemptsPerModel ?? 2);
    const retryDelayMs = this.options.retryDelayMs ?? 1500;
    const requestTimeoutMs = this.options.requestTimeoutMs ?? 30_000;
    const useJsonResponseFormat = this.options.useJsonResponseFormat ?? true;

    let sawQuotaError = false;
    let lastStatusCode: number | undefined;
    let authFailed = false;
    const modelsTried: string[] = [];

    for (const model of models) {
      if (authFailed) break;
      modelsTried.push(model);

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        if (input.signal?.aborted) {
          return isIgnoreDecision();
        }

        const requestController = new AbortController();
        const onExternalAbort = (): void => {
          requestController.abort(input.signal?.reason);
        };
        if (input.signal) {
          input.signal.addEventListener('abort', onExternalAbort, { once: true });
        }
        const timeoutTimer = setTimeout(() => {
          requestController.abort(new Error(`Request timed out after ${requestTimeoutMs}ms`));
        }, requestTimeoutMs);

        let response: Response;
        try {
          const payload: Record<string, unknown> = {
            model,
            temperature: 0.7,
            messages: [
              { role: 'system', content: systemInstruction },
              { role: 'user', content: userText },
            ],
          };
          if (useJsonResponseFormat) {
            payload.response_format = { type: 'json_object' };
          }

          response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${this.options.apiKey}`,
              'Content-Type': 'application/json',
              ...this.options.extraHeaders,
            },
            body: JSON.stringify(payload),
            signal: requestController.signal,
          });
        } catch (err) {
          clearTimeout(timeoutTimer);
          input.signal?.removeEventListener('abort', onExternalAbort);

          if (input.signal?.aborted) {
            return isIgnoreDecision();
          }

          const safeError = sanitizeProviderErrorText(
            err instanceof Error ? err.message : String(err ?? ''),
            this.options.apiKey
          );

          if (attempt < maxAttempts) {
            this.options.logger.warn(
              { provider: this.options.providerName, model, attempt, retryDelayMs, err: safeError },
              'OpenAI-compatible provider network/timeout error, retrying...'
            );
            await sleep(retryDelayMs * attempt, input.signal);
            continue;
          }

          this.options.logger.warn(
            { provider: this.options.providerName, model, err: safeError },
            'OpenAI-compatible provider network/timeout error, trying next fallback model if available'
          );
          break;
        }

        if (!response.ok) {
          let rawBody = '';
          try {
            rawBody = await readBoundedText(response);
          } catch {
            rawBody = '';
          } finally {
            clearTimeout(timeoutTimer);
            input.signal?.removeEventListener('abort', onExternalAbort);
          }

          if (input.signal?.aborted) {
            return isIgnoreDecision();
          }

          const status = response.status;
          lastStatusCode = status;
          const safeError = sanitizeProviderErrorText(rawBody, this.options.apiKey);

          if (status === 401 || status === 403) {
            this.options.logger.error(
              { provider: this.options.providerName, model, status, err: safeError },
              'OpenAI-compatible provider auth failed, aborting remaining models for this provider'
            );
            authFailed = true;
            break;
          }

          if (status === 402) {
            sawQuotaError = true;
            this.options.logger.warn(
              { provider: this.options.providerName, model, status, err: safeError },
              'OpenAI-compatible provider quota/credit limit reached (402), trying next model'
            );
            break;
          }

          if (status === 429) {
            sawQuotaError = true;
            if (attempt < maxAttempts) {
              this.options.logger.warn(
                { provider: this.options.providerName, model, attempt, status, retryDelayMs },
                'OpenAI-compatible provider rate limited (429), retrying...'
              );
              await sleep(retryDelayMs * attempt, input.signal);
              continue;
            }
            this.options.logger.warn(
              { provider: this.options.providerName, model, status, err: safeError },
              'OpenAI-compatible provider rate limited (429), trying next fallback model if available'
            );
            break;
          }

          if (TRANSIENT_STATUS_CODES.has(status)) {
            if (attempt < maxAttempts) {
              this.options.logger.warn(
                { provider: this.options.providerName, model, attempt, status, retryDelayMs },
                'OpenAI-compatible provider transient HTTP error, retrying...'
              );
              await sleep(retryDelayMs * attempt, input.signal);
              continue;
            }
            this.options.logger.warn(
              { provider: this.options.providerName, model, status, err: safeError },
              'OpenAI-compatible provider unavailable, trying next fallback model if available'
            );
            break;
          }

          this.options.logger.warn(
            { provider: this.options.providerName, model, status, err: safeError },
            'OpenAI-compatible provider HTTP error, trying next fallback model if available'
          );
          break;
        }

        let bodyJson: unknown;
        try {
          bodyJson = await response.json();
        } catch (err) {
          if (input.signal?.aborted) {
            return isIgnoreDecision();
          }

          const safeError = sanitizeProviderErrorText(
            err instanceof Error ? err.message : String(err ?? ''),
            this.options.apiKey
          );
          this.options.logger.warn(
            { provider: this.options.providerName, model, err: safeError },
            'OpenAI-compatible provider returned invalid JSON body, trying next model'
          );
          break;
        } finally {
          clearTimeout(timeoutTimer);
          input.signal?.removeEventListener('abort', onExternalAbort);
        }

        if (input.signal?.aborted) {
          return isIgnoreDecision();
        }

        const choice =
          bodyJson && typeof bodyJson === 'object'
            ? (bodyJson as ChatCompletionsResponse).choices?.[0]
            : undefined;
        if (choice?.finish_reason === 'content_filter') {
          this.options.logger.warn(
            { provider: this.options.providerName, model, finishReason: choice.finish_reason },
            'OpenAI-compatible provider blocked content due to safety policy, escalating safely'
          );
          return {
            action: 'escalate',
            bubbles: [],
            escalationReason: 'Konten diblokir oleh filter keamanan AI, butuh dicek pemilik akun.',
            newMemories: [],
          };
        }

        try {
          const rawText = extractMessageText(choice?.message?.content);
          const jsonText = extractJsonText(rawText);
          const parsedJson = JSON.parse(jsonText);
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
              { provider: this.options.providerName, model, primaryModel: this.options.model },
              'OpenAI-compatible fallback model succeeded'
            );
          }

          return validated;
        } catch (err) {
          const safeError = sanitizeProviderErrorText(
            err instanceof Error ? err.name : 'ParseError',
            this.options.apiKey
          );
          this.options.logger.warn(
            { provider: this.options.providerName, model, errType: safeError },
            'OpenAI-compatible provider returned invalid decision JSON, trying next model'
          );
          break;
        }
      }
    }

    const failureKind = sawQuotaError ? 'quota_exhausted' : 'all_models_failed';
    const summary = authFailed
      ? `Autentikasi provider ${this.options.providerName} gagal (HTTP ${lastStatusCode}).`
      : sawQuotaError
        ? `Kuota/rate limit ${this.options.providerName} habis (${lastStatusCode ?? 429}) di semua model (${modelsTried.join(', ')}).`
        : `Semua model ${this.options.providerName} gagal/tidak tersedia (${modelsTried.join(', ')}).`;

    this.options.logger.error(
      {
        provider: this.options.providerName,
        models: modelsTried,
        failureKind,
        statusCode: lastStatusCode,
      },
      'All models failed for OpenAI-compatible provider'
    );

    return {
      action: 'escalate',
      bubbles: [],
      escalationReason: summary,
      newMemories: [],
      providerFailure: {
        kind: failureKind,
        modelsTried,
        ...(lastStatusCode !== undefined ? { statusCode: lastStatusCode } : {}),
        summary,
      },
    };
  }
}
