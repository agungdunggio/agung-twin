import pino from 'pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { replyDecisionSchema, type ReplyGenerationInput } from '../src/ai/types.js';

const mockGenerateContent = vi.fn();

vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    models = {
      generateContent: mockGenerateContent,
    };
  },
}));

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
  beforeEach(() => {
    mockGenerateContent.mockReset();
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
});
