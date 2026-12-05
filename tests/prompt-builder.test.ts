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

  it('instructs defaulting to 1 concise bubble and requires replyTo: null for single-message batches', () => {
    const { systemInstruction, userText } = buildReplyPrompt(baseInput);

    expect(systemInstruction).toContain('Secara default balas dengan 1 bubble ringkas');
    expect(systemInstruction).toContain('Hanya pecah menjadi 2 (maksimal 3) bubble pendek');
    expect(systemInstruction).toContain('Saat hanya ada 1 pesan masuk, `replyTo` WAJIB `null`');
    expect(systemInstruction).toContain('Hanya gunakan nomor `replyTo` saat ada lebih dari 1 pesan masuk');
    expect(userText).toContain('Catatan batch: hanya ada 1 pesan masuk, jadi `replyTo` WAJIB `null`');
  });

  it('omits the single-message replyTo note when currentBatch has multiple messages', () => {
    const { userText } = buildReplyPrompt({
      ...baseInput,
      currentBatch: [
        ...baseInput.currentBatch,
        {
          channel: 'whatsapp',
          chatId: '6280000000000@s.whatsapp.net',
          messageId: 'm2',
          text: 'jadi ketemuan jam 7?',
          timestamp: 2500,
          isGroup: false,
        },
      ],
    });

    expect(userText).toContain('[1] Budi: oke sip');
    expect(userText).toContain('[2] Budi: jadi ketemuan jam 7?');
    expect(userText).not.toContain('Catatan batch: hanya ada 1 pesan masuk');
  });
});
