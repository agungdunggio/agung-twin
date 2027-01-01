import { HarmBlockThreshold, HarmCategory } from '@google/genai';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { replyDecisionSchema, type ReplyGenerationInput } from '../src/ai/types.js';
import { loadEnv } from '../src/config/env.js';

const mockGenerateContent = vi.fn();

vi.mock('@google/genai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@google/genai')>();
  return {
    ...actual,
    GoogleGenAI: class {
      models = {
        generateContent: mockGenerateContent,
      };
    },
  };
});

const { GeminiProvider } = await import('../src/ai/gemini-provider.js');

const sampleInput: ReplyGenerationInput = {
  personaText: 'Kamu adalah pemilik akun.',
  contact: {
    id: 'target-1',
    channel: 'whatsapp',
    externalId: '6280000000000@s.whatsapp.net',
    displayName: 'Budi',
    relationship: 'sahabat',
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
      text: 'sehat bro?',
      timestamp: 2000,
      isGroup: false,
    },
  ],
};

describe('GeminiProvider', () => {
  const originalSafetyEnv = process.env.GEMINI_SAFETY_THRESHOLD;

  beforeEach(() => {
    mockGenerateContent.mockReset();
  });

  afterEach(() => {
    if (originalSafetyEnv === undefined) {
      delete process.env.GEMINI_SAFETY_THRESHOLD;
    } else {
      process.env.GEMINI_SAFETY_THRESHOLD = originalSafetyEnv;
    }
  });

  it('retries primary model once on 503 and succeeds without calling fallback', async () => {
    mockGenerateContent
      .mockRejectedValueOnce(Object.assign(new Error('high demand'), { status: 503 }))
      .mockResolvedValueOnce({
        text: JSON.stringify({
          action: 'reply',
          bubbles: ['sehat, aman'],
          newMemories: [],
        }),
      });

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      model: 'gemini-3-flash-preview',
      fallbackModels: ['gemini-3.1-flash-lite'],
      retryDelayMs: 0,
      logger: pino({ level: 'silent' }),
    });

    const decision = await provider.generateReply(sampleInput);

    expect(decision).toEqual({
      action: 'reply',
      bubbles: ['sehat, aman'],
      newMemories: [],
    });
    expect(mockGenerateContent).toHaveBeenCalledTimes(2);
    expect(mockGenerateContent).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ model: 'gemini-3-flash-preview' })
    );
    expect(mockGenerateContent).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ model: 'gemini-3-flash-preview' })
    );
  });

  it('falls back to gemini-3.1-flash-lite when primary model returns 503 on both attempts', async () => {
    mockGenerateContent
      .mockRejectedValueOnce(Object.assign(new Error('UNAVAILABLE'), { status: 503 }))
      .mockRejectedValueOnce(Object.assign(new Error('UNAVAILABLE'), { status: 503 }))
      .mockResolvedValueOnce({
        text: JSON.stringify({
          action: 'reply',
          bubbles: ['aman'],
          newMemories: [],
        }),
      });

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      model: 'gemini-3-flash-preview',
      fallbackModels: ['gemini-3.1-flash-lite'],
      retryDelayMs: 0,
      logger: pino({ level: 'silent' }),
    });

    const decision = await provider.generateReply(sampleInput);

    expect(decision).toEqual({
      action: 'reply',
      bubbles: ['aman'],
      newMemories: [],
    });
    expect(mockGenerateContent).toHaveBeenCalledTimes(3);
    expect(mockGenerateContent).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ model: 'gemini-3.1-flash-lite' })
    );
  });

  it('escalates safely when both primary and fallback models return 503', async () => {
    mockGenerateContent.mockRejectedValue(
      Object.assign(new Error('UNAVAILABLE'), { status: 503 })
    );

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      model: 'gemini-3-flash-preview',
      fallbackModels: ['gemini-3.1-flash-lite'],
      retryDelayMs: 0,
      logger: pino({ level: 'silent' }),
    });

    const decision = await provider.generateReply(sampleInput);

    expect(decision.action).toBe('escalate');
    expect(decision.bubbles).toEqual([]);
    expect(mockGenerateContent).toHaveBeenCalledTimes(4);
  });

  it('accepts null escalationReason and newMemories on reply JSON', async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        action: 'reply',
        bubbles: ['oke santai'],
        escalationReason: null,
        newMemories: null,
      }),
    });

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      model: 'gemini-3-flash-preview',
      retryDelayMs: 0,
      logger: pino({ level: 'silent' }),
    });

    const decision = await provider.generateReply(sampleInput);

    expect(decision).toEqual({
      action: 'reply',
      bubbles: ['oke santai'],
      escalationReason: undefined,
      newMemories: [],
    });
  });

  it('preserves action: ignore with empty bubbles in replyDecisionSchema and GeminiProvider', async () => {
    expect(
      replyDecisionSchema.parse({
        action: 'ignore',
        bubbles: [],
        newMemories: ['fakta baru'],
      })
    ).toEqual({
      action: 'ignore',
      bubbles: [],
      escalationReason: undefined,
      newMemories: ['fakta baru'],
    });

    expect(replyDecisionSchema.parse({ action: 'ignore' })).toEqual({
      action: 'ignore',
      bubbles: [],
      escalationReason: undefined,
      newMemories: [],
    });

    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        action: 'ignore',
        bubbles: [],
        newMemories: ['Budi sudah mengiyakan'],
      }),
    });

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      model: 'gemini-3-flash-preview',
      retryDelayMs: 0,
      logger: pino({ level: 'silent' }),
    });

    const decision = await provider.generateReply(sampleInput);

    expect(decision).toEqual({
      action: 'ignore',
      bubbles: [],
      escalationReason: undefined,
      newMemories: ['Budi sudah mengiyakan'],
    });
  });

  it('still falls back to escalate when action: reply returns empty bubbles', async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        action: 'reply',
        bubbles: [],
        newMemories: [],
      }),
    });

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      model: 'gemini-3-flash-preview',
      retryDelayMs: 0,
      logger: pino({ level: 'silent' }),
    });

    const decision = await provider.generateReply(sampleInput);

    expect(decision).toEqual({
      action: 'escalate',
      bubbles: [],
      escalationReason: 'Model tidak menghasilkan teks balasan.',
      newMemories: [],
    });
  });

  it('passes loosened safetySettings (OFF by default) across all 4 harm categories', async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        action: 'reply',
        bubbles: ['wkwk santai'],
        newMemories: [],
      }),
    });

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      model: 'gemini-3-flash-preview',
      retryDelayMs: 0,
      logger: pino({ level: 'silent' }),
    });

    await provider.generateReply(sampleInput);

    expect(mockGenerateContent).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          safetySettings: [
            { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.OFF },
            { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.OFF },
            {
              category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
              threshold: HarmBlockThreshold.OFF,
            },
            {
              category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
              threshold: HarmBlockThreshold.OFF,
            },
          ],
        }),
      })
    );
  });

  it('respects custom safetyThreshold option such as BLOCK_NONE', async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({
        action: 'reply',
        bubbles: ['aman'],
        newMemories: [],
      }),
    });

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      model: 'gemini-3-flash-preview',
      safetyThreshold: HarmBlockThreshold.BLOCK_NONE,
      retryDelayMs: 0,
      logger: pino({ level: 'silent' }),
    });

    await provider.generateReply(sampleInput);

    expect(mockGenerateContent).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          safetySettings: [
            {
              category: HarmCategory.HARM_CATEGORY_HARASSMENT,
              threshold: HarmBlockThreshold.BLOCK_NONE,
            },
            {
              category: HarmCategory.HARM_CATEGORY_HATE_SPEECH,
              threshold: HarmBlockThreshold.BLOCK_NONE,
            },
            {
              category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
              threshold: HarmBlockThreshold.BLOCK_NONE,
            },
            {
              category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
              threshold: HarmBlockThreshold.BLOCK_NONE,
            },
          ],
        }),
      })
    );
  });

  it('escalates safely without retrying fallback when Gemini blocks promptFeedback or finishReason', async () => {
    mockGenerateContent.mockResolvedValueOnce({
      promptFeedback: { blockReason: 'SAFETY' },
      text: undefined,
    });

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      model: 'gemini-3-flash-preview',
      fallbackModels: ['gemini-3.1-flash-lite'],
      retryDelayMs: 0,
      logger: pino({ level: 'silent' }),
    });

    const promptBlocked = await provider.generateReply(sampleInput);
    expect(promptBlocked).toEqual({
      action: 'escalate',
      bubbles: [],
      escalationReason: 'Konten diblokir oleh filter keamanan AI, butuh dicek pemilik akun.',
      newMemories: [],
    });
    expect(mockGenerateContent).toHaveBeenCalledTimes(1);

    mockGenerateContent.mockResolvedValueOnce({
      candidates: [{ finishReason: 'SAFETY' }],
      text: undefined,
    });

    const candidateBlocked = await provider.generateReply(sampleInput);
    expect(candidateBlocked).toEqual({
      action: 'escalate',
      bubbles: [],
      escalationReason: 'Konten diblokir oleh filter keamanan AI, butuh dicek pemilik akun.',
      newMemories: [],
    });
    expect(mockGenerateContent).toHaveBeenCalledTimes(2);
  });

  it('parses GEMINI_SAFETY_THRESHOLD from env with OFF default and rejects invalid values', () => {
    delete process.env.GEMINI_SAFETY_THRESHOLD;
    expect(loadEnv({ requireAiKey: false }).GEMINI_SAFETY_THRESHOLD).toBe('OFF');

    process.env.GEMINI_SAFETY_THRESHOLD = '';
    expect(loadEnv({ requireAiKey: false }).GEMINI_SAFETY_THRESHOLD).toBe('OFF');

    process.env.GEMINI_SAFETY_THRESHOLD = 'BLOCK_NONE';
    expect(loadEnv({ requireAiKey: false }).GEMINI_SAFETY_THRESHOLD).toBe('BLOCK_NONE');

    process.env.GEMINI_SAFETY_THRESHOLD = 'INVALID_THRESHOLD';
    expect(() => loadEnv({ requireAiKey: false })).toThrow();
  });

  it('surfaces providerFailure with quota_exhausted when all models fail with 429 RESOURCE_EXHAUSTED', async () => {
    mockGenerateContent.mockRejectedValue(
      Object.assign(new Error('429 RESOURCE_EXHAUSTED: quota exceeded'), { status: 429 })
    );

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      model: 'gemini-3-flash-preview',
      fallbackModels: ['gemini-3.1-flash-lite'],
      retryDelayMs: 0,
      logger: pino({ level: 'silent' }),
    });

    const decision = await provider.generateReply(sampleInput);

    expect(decision.action).toBe('escalate');
    expect(decision.bubbles).toEqual([]);
    expect(decision.providerFailure).toEqual({
      kind: 'quota_exhausted',
      modelsTried: ['gemini-3-flash-preview', 'gemini-3.1-flash-lite'],
      statusCode: 429,
      summary:
        'Kuota/rate limit Gemini habis (429 RESOURCE_EXHAUSTED) di semua model (gemini-3-flash-preview, gemini-3.1-flash-lite).',
    });
  });

  it('surfaces quota_exhausted when primary hits 429 and fallback hits 503', async () => {
    mockGenerateContent
      .mockRejectedValueOnce(Object.assign(new Error('RESOURCE_EXHAUSTED'), { status: 429 }))
      .mockRejectedValueOnce(Object.assign(new Error('RESOURCE_EXHAUSTED'), { status: 429 }))
      .mockRejectedValue(Object.assign(new Error('UNAVAILABLE'), { status: 503 }));

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      model: 'gemini-3-flash-preview',
      fallbackModels: ['gemini-3.1-flash-lite'],
      retryDelayMs: 0,
      logger: pino({ level: 'silent' }),
    });

    const decision = await provider.generateReply(sampleInput);

    expect(decision.action).toBe('escalate');
    expect(decision.providerFailure?.kind).toBe('quota_exhausted');
    expect(decision.providerFailure?.modelsTried).toEqual([
      'gemini-3-flash-preview',
      'gemini-3.1-flash-lite',
    ]);
  });

  it('surfaces all_models_failed when all models fail with 503 without quota errors', async () => {
    mockGenerateContent.mockRejectedValue(
      Object.assign(new Error('UNAVAILABLE'), { status: 503 })
    );

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      model: 'gemini-3-flash-preview',
      fallbackModels: ['gemini-3.1-flash-lite'],
      retryDelayMs: 0,
      logger: pino({ level: 'silent' }),
    });

    const decision = await provider.generateReply(sampleInput);

    expect(decision.action).toBe('escalate');
    expect(decision.providerFailure).toEqual({
      kind: 'all_models_failed',
      modelsTried: ['gemini-3-flash-preview', 'gemini-3.1-flash-lite'],
      statusCode: 503,
      summary:
        'Semua model Gemini gagal/tidak tersedia (gemini-3-flash-preview, gemini-3.1-flash-lite).',
    });
  });

  it('retries transient fetch failed network errors and surfaces providerFailure', async () => {
    mockGenerateContent.mockRejectedValue(new Error('TypeError: fetch failed'));

    const provider = new GeminiProvider({
      apiKey: 'test-key',
      model: 'gemini-3-flash-preview',
      fallbackModels: ['gemini-3.1-flash-lite'],
      retryDelayMs: 0,
      logger: pino({ level: 'silent' }),
    });

    const decision = await provider.generateReply(sampleInput);

    expect(mockGenerateContent).toHaveBeenCalledTimes(4);
    expect(decision.action).toBe('escalate');
    expect(decision.providerFailure).toEqual({
      kind: 'all_models_failed',
      modelsTried: ['gemini-3-flash-preview', 'gemini-3.1-flash-lite'],
      summary:
        'Semua model Gemini gagal/tidak tersedia (gemini-3-flash-preview, gemini-3.1-flash-lite).',
    });
  });
});
