import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAIProvider, FallbackAIProvider } from '../src/ai/fallback-provider.js';
import { GeminiProvider } from '../src/ai/gemini-provider.js';
import {
  extractJsonText,
  OpenAICompatibleProvider,
  sanitizeProviderErrorText,
} from '../src/ai/openai-compatible-provider.js';
import type { AIProvider, ReplyDecision, ReplyGenerationInput } from '../src/ai/types.js';
import { loadEnv, type Env } from '../src/config/env.js';
import { LOGGER_REDACT_PATHS } from '../src/config/logger.js';

const silentLogger = pino({ level: 'silent' });

const baseInput: ReplyGenerationInput = {
  personaText: 'Kamu adalah pemilik akun.',
  contact: {
    id: 'target-1',
    channel: 'whatsapp',
    externalId: '6280000000000@s.whatsapp.net',
    displayName: 'Budi',
    relationship: 'teman',
    styleNotes: 'Santai',
    languageStyle: 'auto',
    closeness: 'normal',
    enabled: true,
    pausedUntil: null,
    createdAt: 1000,
    updatedAt: 1000,
  },
  memories: [],
  recentHistory: [],
  currentBatch: [
    {
      channel: 'whatsapp',
      chatId: '6280000000000@s.whatsapp.net',
      messageId: 'm1',
      text: 'halo bro',
      timestamp: 2000,
      isGroup: false,
    },
  ],
};

function makeMediaInput(): ReplyGenerationInput {
  return {
    ...baseInput,
    currentBatch: [
      {
        ...baseInput.currentBatch[0]!,
        media: {
          kind: 'image',
          mimeType: 'image/jpeg',
          data: Buffer.from('fake-jpeg'),
        },
        mediaType: 'image',
      },
    ],
  };
}

function makeTestEnv(overrides?: Partial<Env>): Env {
  return {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    AI_PROVIDER: 'gemini',
    GEMINI_API_KEY: 'gem-secret',
    GEMINI_MODEL: 'gemini-3-flash-preview',
    GEMINI_FALLBACK_MODELS: 'gemini-3.1-flash-lite',
    GEMINI_SAFETY_THRESHOLD: 'OFF',
    GROQ_MODEL: 'llama-3.3-70b-versatile',
    GROQ_FALLBACK_MODELS: 'llama-3.1-8b-instant',
    OPENROUTER_MODEL: 'openrouter/free',
    OPENROUTER_FALLBACK_MODELS: '',
    DATABASE_URL: 'file::memory:',
    WA_AUTH_DIR: './data/auth',
    PERSONA_PATH: './config/persona.md',
    CONTACTS_PATH: './config/contacts.json',
    STYLE_SAMPLES_DIR: './data/style-samples',
    RESPONSE_MODE: 'normal',
    DEBOUNCE_MS: 12000,
    DEBOUNCE_MAX_WAIT_MS: 60000,
    REPLY_DELAY_MIN_MS: 10000,
    REPLY_DELAY_MAX_MS: 30000,
    AUTO_PAUSE_MINUTES: 30,
    HISTORY_LIMIT: 25,
    TELEGRAM_COMMANDS_ENABLED: true,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('extractJsonText', () => {
  it('strips <think> blocks, markdown code fences, and surrounding prose', () => {
    const raw = [
      '<think>thinking step\nmore reasoning</think>',
      'Berikut balasannya:',
      '```json',
      '{"action":"reply","bubbles":["aman bro"],"newMemories":[]}',
      '```',
      'Semoga membantu.',
    ].join('\n');

    expect(extractJsonText(raw)).toBe('{"action":"reply","bubbles":["aman bro"],"newMemories":[]}');
  });

  it('extracts JSON object from plain prose without code fences', () => {
    expect(extractJsonText('Result: {"action":"ignore","bubbles":[]} done')).toBe(
      '{"action":"ignore","bubbles":[]}'
    );
  });
});

describe('sanitizeProviderErrorText', () => {
  it('masks api key, bearer tokens, collapses whitespace, and truncates to 200 chars', () => {
    const apiKey = 'gsk_super_secret_123';
    const raw = `Error ${apiKey}\nAuthorization: Bearer tok_xyz_999 ${'a'.repeat(250)}`;
    const sanitized = sanitizeProviderErrorText(raw, apiKey);

    expect(sanitized).not.toContain(apiKey);
    expect(sanitized).not.toContain('tok_xyz_999');
    expect(sanitized).toContain('[REDACTED]');
    expect(sanitized).toContain('Bearer [REDACTED]');
    expect(sanitized.length).toBeLessThanOrEqual(200);
  });
});

describe('OpenAICompatibleProvider', () => {
  it('sends Authorization, extraHeaders, response_format toggle, and parses reply decision', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: '<think>ok</think>```json\n{"action":"reply","bubbles":["halo juga"],"newMemories":[]}\n```',
            },
          },
        ],
      })
    );

    const provider = new OpenAICompatibleProvider({
      providerName: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1/',
      apiKey: 'sk-or-secret',
      model: 'openrouter/free',
      extraHeaders: { 'X-Title': 'agung-twin' },
      useJsonResponseFormat: false,
      retryDelayMs: 0,
      fetchImpl,
      logger: silentLogger,
    });

    const decision = await provider.generateReply(baseInput);
    expect(decision).toEqual({
      action: 'reply',
      bubbles: ['halo juga'],
      escalationReason: undefined,
      newMemories: [],
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(init?.headers).toEqual({
      Authorization: 'Bearer sk-or-secret',
      'Content-Type': 'application/json',
      'X-Title': 'agung-twin',
    });
    const parsedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(parsedBody.response_format).toBeUndefined();
    expect(parsedBody.model).toBe('openrouter/free');
  });

  it('includes response_format json_object by default', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        choices: [
          {
            finish_reason: 'stop',
            message: { content: '{"action":"reply","bubbles":["sip"],"newMemories":[]}' },
          },
        ],
      })
    );

    const provider = new OpenAICompatibleProvider({
      providerName: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: 'gsk-secret',
      model: 'llama-3.3-70b-versatile',
      retryDelayMs: 0,
      fetchImpl,
      logger: silentLogger,
    });

    await provider.generateReply(baseInput);
    const parsedBody = JSON.parse(String(fetchImpl.mock.calls[0]![1]?.body)) as Record<
      string,
      unknown
    >;
    expect(parsedBody.response_format).toEqual({ type: 'json_object' });
  });

  it('retries 429, 503, and network errors then falls back to fallbackModels', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('rate limit', { status: 429 }))
      .mockRejectedValueOnce(new Error('fetch failed'))
      .mockResolvedValueOnce(new Response('service unavailable', { status: 503 }))
      .mockResolvedValueOnce(
        jsonResponse({
          choices: [
            {
              finish_reason: 'stop',
              message: { content: '{"action":"reply","bubbles":["aman"],"newMemories":[]}' },
            },
          ],
        })
      );

    const provider = new OpenAICompatibleProvider({
      providerName: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: 'gsk-secret',
      model: 'llama-3.3-70b-versatile',
      fallbackModels: ['llama-3.1-8b-instant'],
      retryDelayMs: 0,
      maxAttemptsPerModel: 2,
      fetchImpl,
      logger: silentLogger,
    });

    const decision = await provider.generateReply(baseInput);
    expect(decision.action).toBe('reply');
    expect(decision.bubbles).toEqual(['aman']);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('aborts all remaining models immediately on 401/403 and never leaks apiKey', async () => {
    const apiKey = 'gsk_very_secret_key_987';
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(`Invalid key ${apiKey}`, { status: 401 }));

    const provider = new OpenAICompatibleProvider({
      providerName: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey,
      model: 'model-1',
      fallbackModels: ['model-2'],
      retryDelayMs: 0,
      fetchImpl,
      logger: silentLogger,
    });

    const decision = await provider.generateReply(baseInput);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(decision.action).toBe('escalate');
    expect(decision.providerFailure).toEqual({
      kind: 'all_models_failed',
      modelsTried: ['model-1'],
      statusCode: 401,
      summary: 'Autentikasi provider groq gagal (HTTP 401).',
    });
    expect(JSON.stringify(decision)).not.toContain(apiKey);
  });

  it('treats HTTP 402 as quota_exhausted', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('payment required', { status: 402 }));

    const provider = new OpenAICompatibleProvider({
      providerName: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or-secret',
      model: 'openrouter/free',
      retryDelayMs: 0,
      fetchImpl,
      logger: silentLogger,
    });

    const decision = await provider.generateReply(baseInput);
    expect(decision.providerFailure?.kind).toBe('quota_exhausted');
    expect(decision.providerFailure?.statusCode).toBe(402);
  });

  it('escalates safely without providerFailure when finish_reason is content_filter', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        choices: [{ finish_reason: 'content_filter', message: { content: '' } }],
      })
    );

    const provider = new OpenAICompatibleProvider({
      providerName: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: 'gsk-secret',
      model: 'llama-3.3-70b-versatile',
      fallbackModels: ['llama-3.1-8b-instant'],
      retryDelayMs: 0,
      fetchImpl,
      logger: silentLogger,
    });

    const decision = await provider.generateReply(baseInput);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(decision.action).toBe('escalate');
    expect(decision.providerFailure).toBeUndefined();
  });

  it('escalates safely when action is reply with empty bubbles', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        choices: [
          {
            finish_reason: 'stop',
            message: { content: '{"action":"reply","bubbles":[],"newMemories":["fakta"]}' },
          },
        ],
      })
    );

    const provider = new OpenAICompatibleProvider({
      providerName: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: 'gsk-secret',
      model: 'llama-3.3-70b-versatile',
      retryDelayMs: 0,
      fetchImpl,
      logger: silentLogger,
    });

    const decision = await provider.generateReply(baseInput);
    expect(decision).toEqual({
      action: 'escalate',
      bubbles: [],
      escalationReason: 'Model tidak menghasilkan teks balasan.',
      newMemories: ['fakta'],
    });
  });

  it('refuses media-bearing batches without calling remote API', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const provider = new OpenAICompatibleProvider({
      providerName: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: 'gsk-secret',
      model: 'llama-3.3-70b-versatile',
      retryDelayMs: 0,
      fetchImpl,
      logger: silentLogger,
    });

    const decision = await provider.generateReply(makeMediaInput());
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(decision.action).toBe('escalate');
    expect(decision.providerFailure).toBeUndefined();
  });

  it('returns ignore immediately when AbortSignal is already aborted or aborts in flight', async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    const fetchImpl = vi.fn<typeof fetch>();

    const provider = new OpenAICompatibleProvider({
      providerName: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: 'gsk-secret',
      model: 'llama-3.3-70b-versatile',
      retryDelayMs: 0,
      fetchImpl,
      logger: silentLogger,
    });

    const preDecision = await provider.generateReply({ ...baseInput, signal: preAborted.signal });
    expect(preDecision.action).toBe('ignore');
    expect(fetchImpl).not.toHaveBeenCalled();

    const inFlightController = new AbortController();
    fetchImpl.mockImplementationOnce(async (_url, init) => {
      inFlightController.abort();
      if (init?.signal?.aborted) {
        throw new Error('aborted');
      }
      throw new Error('unexpected');
    });

    const inFlightDecision = await provider.generateReply({
      ...baseInput,
      signal: inFlightController.signal,
    });
    expect(inFlightDecision.action).toBe('ignore');
  });

  it('aborts hanging fetch on requestTimeoutMs and falls back cleanly', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(
        (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => reject(init.signal?.reason ?? new Error('aborted')),
              { once: true }
            );
          })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          choices: [
            {
              finish_reason: 'stop',
              message: { content: '{"action":"reply","bubbles":["timeout ok"],"newMemories":[]}' },
            },
          ],
        })
      );

    const provider = new OpenAICompatibleProvider({
      providerName: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: 'gsk-secret',
      model: 'model-slow',
      fallbackModels: ['model-fast'],
      maxAttemptsPerModel: 1,
      requestTimeoutMs: 25,
      retryDelayMs: 0,
      fetchImpl,
      logger: silentLogger,
    });

    const decision = await provider.generateReply(baseInput);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(decision.action).toBe('reply');
    expect(decision.bubbles).toEqual(['timeout ok']);
  });

  it('falls back cleanly when HTTP 200 returns null or malformed JSON body', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('null', { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(
        new Response('{not-json', { status: 200, headers: { 'Content-Type': 'application/json' } })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          choices: [
            {
              finish_reason: 'stop',
              message: { content: '{"action":"reply","bubbles":["recovered"],"newMemories":[]}' },
            },
          ],
        })
      );

    const provider = new OpenAICompatibleProvider({
      providerName: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: 'gsk-secret',
      model: 'model-1',
      fallbackModels: ['model-2', 'model-3'],
      maxAttemptsPerModel: 1,
      retryDelayMs: 0,
      fetchImpl,
      logger: silentLogger,
    });

    const decision = await provider.generateReply(baseInput);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(decision.action).toBe('reply');
    expect(decision.bubbles).toEqual(['recovered']);
  });

  it('parses array-form message.content parts', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: [
                { type: 'text', text: '{"action":"reply",' },
                { type: 'text', text: '"bubbles":["ok"],"newMemories":[]}' },
              ],
            },
          },
        ],
      })
    );

    const provider = new OpenAICompatibleProvider({
      providerName: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or-secret',
      model: 'openrouter/free',
      retryDelayMs: 0,
      fetchImpl,
      logger: silentLogger,
    });

    const decision = await provider.generateReply(baseInput);
    expect(decision).toEqual({
      action: 'reply',
      bubbles: ['ok'],
      escalationReason: undefined,
      newMemories: [],
    });
  });

  it('deduplicates repeated model IDs across model and fallbackModels', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('unavailable', { status: 503 }));

    const provider = new OpenAICompatibleProvider({
      providerName: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: 'gsk-secret',
      model: 'llama-3.3-70b-versatile',
      fallbackModels: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', ' llama-3.1-8b-instant '],
      maxAttemptsPerModel: 1,
      retryDelayMs: 0,
      fetchImpl,
      logger: silentLogger,
    });

    const decision = await provider.generateReply(baseInput);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(decision.providerFailure?.modelsTried).toEqual([
      'llama-3.3-70b-versatile',
      'llama-3.1-8b-instant',
    ]);
  });
});

describe('FallbackAIProvider', () => {
  const replyOk = (text: string): ReplyDecision => ({
    action: 'reply',
    bubbles: [text],
    escalationReason: undefined,
    newMemories: [],
  });

  const providerFail = (
    kind: 'quota_exhausted' | 'all_models_failed',
    modelsTried: string[],
    statusCode: number
  ): ReplyDecision => ({
    action: 'escalate',
    bubbles: [],
    escalationReason: 'fail',
    newMemories: [],
    providerFailure: { kind, modelsTried, statusCode, summary: 'fail' },
  });

  it('returns primary result without calling fallbacks when primary succeeds', async () => {
    const primary: AIProvider = { generateReply: vi.fn().mockResolvedValue(replyOk('from gemini')) };
    const backup: AIProvider = { generateReply: vi.fn().mockResolvedValue(replyOk('from groq')) };

    const chain = new FallbackAIProvider({
      entries: [
        { name: 'gemini', provider: primary, supportsMedia: true },
        { name: 'groq', provider: backup, supportsMedia: false },
      ],
      logger: silentLogger,
    });

    const decision = await chain.generateReply(baseInput);
    expect(decision.bubbles).toEqual(['from gemini']);
    expect(backup.generateReply).not.toHaveBeenCalled();
  });

  it('does not bypass safety/content escalation (no providerFailure) to backup', async () => {
    const primary: AIProvider = {
      generateReply: vi.fn().mockResolvedValue({
        action: 'escalate',
        bubbles: [],
        escalationReason: 'Konten diblokir oleh filter keamanan AI',
        newMemories: [],
      }),
    };
    const backup: AIProvider = { generateReply: vi.fn().mockResolvedValue(replyOk('from groq')) };

    const chain = new FallbackAIProvider({
      entries: [
        { name: 'gemini', provider: primary, supportsMedia: true },
        { name: 'groq', provider: backup, supportsMedia: false },
      ],
      logger: silentLogger,
    });

    const decision = await chain.generateReply(baseInput);
    expect(decision.action).toBe('escalate');
    expect(backup.generateReply).not.toHaveBeenCalled();
  });

  it('falls back from primary to Groq and then to OpenRouter on providerFailure', async () => {
    const gemini: AIProvider = {
      generateReply: vi.fn().mockResolvedValue(providerFail('quota_exhausted', ['gem-1'], 429)),
    };
    const groq: AIProvider = {
      generateReply: vi.fn().mockResolvedValue(providerFail('all_models_failed', ['llama-70b'], 503)),
    };
    const openrouter: AIProvider = {
      generateReply: vi.fn().mockResolvedValue(replyOk('from openrouter')),
    };

    const chain = new FallbackAIProvider({
      entries: [
        { name: 'gemini', provider: gemini, supportsMedia: true },
        { name: 'groq', provider: groq, supportsMedia: false },
        { name: 'openrouter', provider: openrouter, supportsMedia: false },
      ],
      logger: silentLogger,
    });

    const decision = await chain.generateReply(baseInput);
    expect(decision.bubbles).toEqual(['from openrouter']);
    expect(gemini.generateReply).toHaveBeenCalledTimes(1);
    expect(groq.generateReply).toHaveBeenCalledTimes(1);
    expect(openrouter.generateReply).toHaveBeenCalledTimes(1);
  });

  it('skips text-only fallback providers on media batches and notes skipped providers', async () => {
    const gemini: AIProvider = {
      generateReply: vi.fn().mockResolvedValue(providerFail('quota_exhausted', ['gem-1'], 429)),
    };
    const groq: AIProvider = { generateReply: vi.fn().mockResolvedValue(replyOk('should skip')) };
    const openrouter: AIProvider = {
      generateReply: vi.fn().mockResolvedValue(replyOk('should skip')),
    };

    const chain = new FallbackAIProvider({
      entries: [
        { name: 'gemini', provider: gemini, supportsMedia: true },
        { name: 'groq', provider: groq, supportsMedia: false },
        { name: 'openrouter', provider: openrouter, supportsMedia: false },
      ],
      logger: silentLogger,
    });

    const decision = await chain.generateReply(makeMediaInput());
    expect(groq.generateReply).not.toHaveBeenCalled();
    expect(openrouter.generateReply).not.toHaveBeenCalled();
    expect(decision.providerFailure?.kind).toBe('quota_exhausted');
    expect(decision.providerFailure?.modelsTried).toEqual(['gemini/gem-1']);
    expect(decision.providerFailure?.summary).toContain('groq, openrouter');
    expect(decision.providerFailure?.summary).toContain('media');
  });

  it('stops falling back when AbortSignal aborts between providers', async () => {
    const controller = new AbortController();
    const gemini: AIProvider = {
      generateReply: vi.fn().mockImplementation(async () => {
        controller.abort();
        return providerFail('quota_exhausted', ['gem-1'], 429);
      }),
    };
    const groq: AIProvider = { generateReply: vi.fn().mockResolvedValue(replyOk('should not run')) };

    const chain = new FallbackAIProvider({
      entries: [
        { name: 'gemini', provider: gemini, supportsMedia: true },
        { name: 'groq', provider: groq, supportsMedia: false },
      ],
      logger: silentLogger,
    });

    const decision = await chain.generateReply({ ...baseInput, signal: controller.signal });
    expect(decision.action).toBe('ignore');
    expect(groq.generateReply).not.toHaveBeenCalled();
  });

  it('aggregates modelsTried and quota status when all providers fail', async () => {
    const gemini: AIProvider = {
      generateReply: vi.fn().mockResolvedValue(providerFail('quota_exhausted', ['gem-1'], 429)),
    };
    const groq: AIProvider = {
      generateReply: vi.fn().mockResolvedValue(providerFail('all_models_failed', ['llama-70b'], 503)),
    };

    const chain = new FallbackAIProvider({
      entries: [
        { name: 'gemini', provider: gemini, supportsMedia: true },
        { name: 'groq', provider: groq, supportsMedia: false },
      ],
      logger: silentLogger,
    });

    const decision = await chain.generateReply(baseInput);
    expect(decision.action).toBe('escalate');
    expect(decision.providerFailure).toMatchObject({
      kind: 'quota_exhausted',
      modelsTried: ['gemini/gem-1', 'groq/llama-70b'],
      statusCode: 503,
    });
  });
});

describe('createAIProvider, env defaults, and logger redaction', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('returns GeminiProvider directly when no fallback keys are configured', () => {
    const provider = createAIProvider(makeTestEnv(), silentLogger);
    expect(provider).toBeInstanceOf(GeminiProvider);
  });

  it('returns FallbackAIProvider when GROQ_API_KEY or OPENROUTER_API_KEY is configured', () => {
    expect(createAIProvider(makeTestEnv({ GROQ_API_KEY: 'gsk-key' }), silentLogger)).toBeInstanceOf(
      FallbackAIProvider
    );
    expect(
      createAIProvider(makeTestEnv({ OPENROUTER_API_KEY: 'sk-or-key' }), silentLogger)
    ).toBeInstanceOf(FallbackAIProvider);
  });

  it('parses fallback model defaults and treats empty strings as defaults', () => {
    process.env.GROQ_MODEL = '';
    process.env.OPENROUTER_MODEL = '   ';
    delete process.env.GROQ_FALLBACK_MODELS;
    delete process.env.OPENROUTER_FALLBACK_MODELS;

    const env = loadEnv({ requireAiKey: false });
    expect(env.GROQ_MODEL).toBe('llama-3.3-70b-versatile');
    expect(env.GROQ_FALLBACK_MODELS).toBe('llama-3.1-8b-instant');
    expect(env.OPENROUTER_MODEL).toBe('openrouter/free');
    expect(env.OPENROUTER_FALLBACK_MODELS).toBe('');
  });

  it('redacts GROQ_API_KEY and OPENROUTER_API_KEY in LOGGER_REDACT_PATHS', () => {
    expect(LOGGER_REDACT_PATHS).toContain('GROQ_API_KEY');
    expect(LOGGER_REDACT_PATHS).toContain('*.GROQ_API_KEY');
    expect(LOGGER_REDACT_PATHS).toContain('OPENROUTER_API_KEY');
    expect(LOGGER_REDACT_PATHS).toContain('*.OPENROUTER_API_KEY');
  });
});
