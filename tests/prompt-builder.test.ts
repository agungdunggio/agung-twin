import { describe, expect, it } from 'vitest';
import { buildReplyPrompt } from '../src/ai/prompt-builder.js';
import type { ReplyGenerationInput } from '../src/ai/types.js';

const baseInput: ReplyGenerationInput = {
  personaText: 'Kamu adalah pemilik akun.',
  contact: {
    id: 'target-1',
    channel: 'whatsapp',
    externalId: '6280000000000@s.whatsapp.net',
    displayName: 'Budi',
    relationship: 'sahabat',
    styleNotes: 'Santai',
    enabled: true,
    pausedUntil: null,
    createdAt: 1000,
    updatedAt: 1000,
  },
  memories: [],
  recentHistory: [
    {
      id: 1,
      contactId: 'target-1',
      role: 'owner_manual',
      content: 'ntar ya gw kabarin lagi',
      mediaType: null,
      externalMessageId: 'self-1',
      createdAt: 1500,
    },
  ],
  currentBatch: [
    {
      channel: 'whatsapp',
      chatId: '6280000000000@s.whatsapp.net',
      messageId: 'm1',
      text: 'oke sip',
      timestamp: 2000,
      isGroup: false,
    },
  ],
};

describe('buildReplyPrompt', () => {
  it('documents action: ignore in systemInstruction and omits post-pause section by default', () => {
    const { systemInstruction, userText } = buildReplyPrompt(baseInput);

    expect(systemInstruction).toContain('"action": "reply" | "ignore" | "escalate" | "reply_and_escalate"');
    expect(systemInstruction).toContain('action: "ignore"');
    expect(systemInstruction).toContain('"oke"');
    expect(userText).toContain('### Pesan Baru yang Baru Saja Masuk (dalam 1 rangkaian bubble):');
    expect(userText).not.toContain('### Konteks Post-Pause Catch-Up:');
  });

  it('includes explicit post-pause catch-up context and closer-ignore instructions when isPostPauseCatchup is true', () => {
    const { userText } = buildReplyPrompt({
      ...baseInput,
      isPostPauseCatchup: true,
    });

    expect(userText).toContain('### Konteks Post-Pause Catch-Up:');
    expect(userText).toContain('action: "ignore"');
    expect(userText).toContain('### Pesan yang Masuk Selama Masa Pause (belum dibalas pemilik):');
    expect(userText).toContain('[1] Budi: oke sip');
  });
});
