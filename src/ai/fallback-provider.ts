import { HarmBlockThreshold } from '@google/genai';
import type { Logger } from 'pino';
import type { Env } from '../config/env.js';
import { GeminiProvider } from './gemini-provider.js';
import { OpenAICompatibleProvider } from './openai-compatible-provider.js';
import type { AIProvider, ReplyDecision, ReplyGenerationInput } from './types.js';

export interface FallbackProviderEntry {
  name: string;
  provider: AIProvider;
  supportsMedia: boolean;
}

export interface FallbackAIProviderOptions {
  entries: FallbackProviderEntry[];
  logger: Logger;
}

function splitCsv(raw: string): string[] {
  return raw
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
}

function isIgnoreDecision(): ReplyDecision {
  return {
    action: 'ignore',
    bubbles: [],
    escalationReason: undefined,
    newMemories: [],
  };
}

export class FallbackAIProvider implements AIProvider {
  private readonly entries: FallbackProviderEntry[];
  private readonly logger: Logger;

  constructor(options: FallbackAIProviderOptions) {
    if (options.entries.length === 0) {
      throw new Error('FallbackAIProvider requires at least one provider entry');
    }
    this.entries = options.entries;
    this.logger = options.logger;
  }

  async generateReply(input: ReplyGenerationInput): Promise<ReplyDecision> {
    if (input.signal?.aborted) {
      return isIgnoreDecision();
    }

    const hasMedia = input.currentBatch.some((m) => m.media !== undefined);
    const failedProviders: string[] = [];
    const skippedMediaProviders: string[] = [];
    const modelsTried: string[] = [];
    let sawQuotaError = false;
    let lastStatusCode: number | undefined;

    for (let i = 0; i < this.entries.length; i += 1) {
      if (input.signal?.aborted) {
        return isIgnoreDecision();
      }

      const entry = this.entries[i]!;
      if (i > 0 && hasMedia && !entry.supportsMedia) {
        skippedMediaProviders.push(entry.name);
        this.logger.warn(
          { provider: entry.name },
          'Skipping text-only fallback provider for media-bearing batch'
        );
        continue;
      }

      const decision = await entry.provider.generateReply(input);
      if (input.signal?.aborted) {
        return isIgnoreDecision();
      }

      if (!decision.providerFailure) {
        if (i > 0) {
          this.logger.info(
            { fallbackProvider: entry.name, failedProviders },
            'AI fallback provider succeeded'
          );
        }
        return decision;
      }

      failedProviders.push(entry.name);
      for (const m of decision.providerFailure.modelsTried) {
        modelsTried.push(`${entry.name}/${m}`);
      }
      if (decision.providerFailure.kind === 'quota_exhausted') {
        sawQuotaError = true;
      }
      if (decision.providerFailure.statusCode !== undefined) {
        lastStatusCode = decision.providerFailure.statusCode;
      }

      this.logger.warn(
        {
          provider: entry.name,
          failureKind: decision.providerFailure.kind,
          statusCode: decision.providerFailure.statusCode,
        },
        'AI provider failed, trying next fallback provider if available'
      );
    }

    const failureKind = sawQuotaError ? 'quota_exhausted' : 'all_models_failed';
    const mediaNote =
      skippedMediaProviders.length > 0
        ? ` Fallback teks (${skippedMediaProviders.join(', ')}) dilewati karena pesan mengandung media.`
        : '';
    const summary = sawQuotaError
      ? `Kuota/rate limit habis di provider (${failedProviders.join(', ')}) [${modelsTried.join(', ')}].${mediaNote}`
      : `Semua provider AI gagal/tidak tersedia (${failedProviders.join(', ')}) [${modelsTried.join(', ')}].${mediaNote}`;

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

export function createAIProvider(env: Env, logger: Logger): AIProvider {
  const geminiFallbackModels = splitCsv(env.GEMINI_FALLBACK_MODELS);
  const gemini = new GeminiProvider({
    apiKey: env.GEMINI_API_KEY!,
    model: env.GEMINI_MODEL,
    fallbackModels: geminiFallbackModels,
    safetyThreshold: HarmBlockThreshold[env.GEMINI_SAFETY_THRESHOLD],
    logger,
  });

  const entries: FallbackProviderEntry[] = [
    { name: 'gemini', provider: gemini, supportsMedia: true },
  ];
  const chainSummary: string[] = [`gemini(${[env.GEMINI_MODEL, ...geminiFallbackModels].join(', ')})`];

  if (env.GROQ_API_KEY) {
    const groqFallbackModels = splitCsv(env.GROQ_FALLBACK_MODELS);
    entries.push({
      name: 'groq',
      supportsMedia: false,
      provider: new OpenAICompatibleProvider({
        providerName: 'groq',
        baseUrl: 'https://api.groq.com/openai/v1',
        apiKey: env.GROQ_API_KEY,
        model: env.GROQ_MODEL,
        fallbackModels: groqFallbackModels,
        useJsonResponseFormat: true,
        logger,
      }),
    });
    chainSummary.push(`groq(${[env.GROQ_MODEL, ...groqFallbackModels].join(', ')})`);
  }

  if (env.OPENROUTER_API_KEY) {
    const openRouterFallbackModels = splitCsv(env.OPENROUTER_FALLBACK_MODELS);
    entries.push({
      name: 'openrouter',
      supportsMedia: false,
      provider: new OpenAICompatibleProvider({
        providerName: 'openrouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: env.OPENROUTER_API_KEY,
        model: env.OPENROUTER_MODEL,
        fallbackModels: openRouterFallbackModels,
        useJsonResponseFormat: false,
        extraHeaders: { 'X-Title': 'agung-twin' },
        logger,
      }),
    });
    chainSummary.push(`openrouter(${[env.OPENROUTER_MODEL, ...openRouterFallbackModels].join(', ')})`);
  }

  if (entries.length === 1) {
    return gemini;
  }

  logger.info({ chain: chainSummary }, 'AI fallback provider chain enabled');
  return new FallbackAIProvider({ entries, logger });
}
