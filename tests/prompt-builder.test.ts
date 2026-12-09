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
    languageStyle: 'auto',
    closeness: 'normal',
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

  it('includes strict local mode instructions when languageStyle is local', () => {
    const { systemInstruction } = buildReplyPrompt({
      ...baseInput,
      contact: {
        ...baseInput.contact,
        languageStyle: 'local',
        closeness: 'close',
      },
    });

    expect(systemInstruction).toContain('- Mode bahasa / dialek: local');
    expect(systemInstruction).toContain('- Tingkat kedekatan: close');
    expect(systemInstruction).toContain('Aturan mode bahasa (local)');
    expect(systemInstruction).toContain('secara ketat');
    expect(systemInstruction).not.toContain('Aturan mode bahasa (auto)');
  });

  it('includes strict general mode instructions when languageStyle is general', () => {
    const { systemInstruction } = buildReplyPrompt({
      ...baseInput,
      contact: {
        ...baseInput.contact,
        languageStyle: 'general',
        closeness: 'distant',
      },
    });

    expect(systemInstruction).toContain('- Mode bahasa / dialek: general');
    expect(systemInstruction).toContain('- Tingkat kedekatan: distant');
    expect(systemInstruction).toContain('Aturan mode bahasa (general)');
    expect(systemInstruction).toContain('secara ketat');
    expect(systemInstruction).toContain('Jangan mencampur kosakata dialek lokal/daerah');
  });

  it('includes priority-ordered dialect inference and memory recording guidance when languageStyle is auto', () => {
    const { systemInstruction } = buildReplyPrompt({
      ...baseInput,
      contact: {
        ...baseInput.contact,
        languageStyle: 'auto',
      },
    });

    expect(systemInstruction).toContain('- Mode bahasa / dialek: auto');
    expect(systemInstruction).toContain('Aturan mode bahasa (auto)');
    expect(systemInstruction).toContain('styleNotes');
    expect(systemInstruction).toContain('memories');
    expect(systemInstruction).toContain('recentHistory');
    expect(systemInstruction).toContain('styleSamples');
    expect(systemInstruction).toContain('currentBatch');
    expect(systemInstruction).toContain('default aman ke mode `general`');
    expect(systemInstruction).toContain('newMemories');
  });

  it('renders closeness guidance for close, normal, and distant profiles', () => {
    for (const closeness of ['close', 'normal', 'distant'] as const) {
      const { systemInstruction } = buildReplyPrompt({
        ...baseInput,
        contact: {
          ...baseInput.contact,
          closeness,
        },
      });

      expect(systemInstruction).toContain(`- Tingkat kedekatan: ${closeness}`);
      expect(systemInstruction).toContain(`Aturan tingkat kedekatan (${closeness})`);
      expect(systemInstruction).toContain('nada');
      expect(systemInstruction).toContain('ungkapan menunggu');
      expect(systemInstruction).toContain('gaya tanya balik');
    }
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

  it('includes strict multi-context replyTo and 1-bubble-per-topic guidance when currentBatch has multiple messages', () => {
    const { systemInstruction, userText } = buildReplyPrompt({
      ...baseInput,
      currentBatch: [
        ...baseInput.currentBatch,
        {
          channel: 'whatsapp',
          chatId: '6280000000000@s.whatsapp.net',
          messageId: 'm2',
          text: 'lg dmn?',
          timestamp: 2500,
          isGroup: false,
        },
      ],
    });

    expect(systemInstruction).toContain('1 bubble pendek per topik');
    expect(systemInstruction).toContain('PENTING untuk multi-pesan beda konteks');
    expect(userText).toContain('Catatan batch: ada 2 pesan masuk');
    expect(userText).toContain('WAJIB isi `replyTo`');
  });

  it('combines auto dialect inference, close profile, styleSamples, memories, and single-message replyTo note', () => {
    const sharedInput = {
      ...baseInput,
      contact: {
        ...baseInput.contact,
        languageStyle: 'auto' as const,
        closeness: 'close' as const,
      },
      memories: ['Biasa ngobrol santai soal kopi'],
      styleSamples: {
        stats: {
          totalOwnerMessages: 10,
          avgCharsPerBubble: 18,
          multiBubbleRatio: 0.3,
          lowercaseRatio: 0.9,
          topWords: ['iya', 'aman', 'gas'],
        },
        examples: [
          {
            contactBubbles: ['ngopi yuk'],
            ownerBubbles: ['gas jam 5'],
          },
        ],
      },
    };

    const single = buildReplyPrompt(sharedInput);
    expect(single.systemInstruction).toContain('## Profil Lawan Bicara');
    expect(single.systemInstruction).toContain('- Mode bahasa / dialek: auto');
    expect(single.systemInstruction).toContain('- Tingkat kedekatan: close');
    expect(single.systemInstruction).toContain('## Statistik & Contoh Gaya Ketik Asli Pemilik Akun');
    expect(single.systemInstruction).toContain('## Memori Jangka Panjang tentang Lawan Bicara');
    expect(single.systemInstruction).toContain('- Biasa ngobrol santai soal kopi');
    expect(single.systemInstruction).toContain('Aturan mode bahasa (auto)');
    expect(single.userText).toContain('Catatan batch: hanya ada 1 pesan masuk, jadi `replyTo` WAJIB `null`');

    const multi = buildReplyPrompt({
      ...sharedInput,
      currentBatch: [
        ...sharedInput.currentBatch,
        {
          channel: 'whatsapp',
          chatId: '6280000000000@s.whatsapp.net',
          messageId: 'm2',
          text: 'jam 5 ya',
          timestamp: 2500,
          isGroup: false,
        },
      ],
    });
    expect(multi.userText).not.toContain('Catatan batch: hanya ada 1 pesan masuk');
  });

  it('safely defaults to auto and normal when contact languageStyle or closeness are undefined at runtime', () => {
    const legacyShapeContact = {
      ...baseInput.contact,
      languageStyle: undefined,
      closeness: undefined,
    } as unknown as ReplyGenerationInput['contact'];

    const { systemInstruction } = buildReplyPrompt({
      ...baseInput,
      contact: legacyShapeContact,
    });

    expect(systemInstruction).toContain('- Mode bahasa / dialek: auto');
    expect(systemInstruction).toContain('- Tingkat kedekatan: normal');
    expect(systemInstruction).toContain('Aturan mode bahasa (auto)');
    expect(systemInstruction).toContain('Aturan tingkat kedekatan (normal)');
  });

  it('enforces two-tier closeness openness: open/relaxed for close vs concise/guarded for normal and distant', () => {
    const closePrompt = buildReplyPrompt({
      ...baseInput,
      contact: {
        ...baseInput.contact,
        closeness: 'close',
      },
    }).systemInstruction;

    expect(closePrompt).toContain('lebih terbuka');
    expect(closePrompt).toContain('bebas menanggapi');
    expect(closePrompt).toContain('dewasa');
    expect(closePrompt).toContain('kasar/vulgar ringan');

    for (const closeness of ['normal', 'distant'] as const) {
      const guardedPrompt = buildReplyPrompt({
        ...baseInput,
        contact: {
          ...baseInput.contact,
          closeness,
        },
      }).systemInstruction;

      expect(guardedPrompt).toContain('jawab seperlunya saja, singkat');
      expect(guardedPrompt).toContain('jaga jarak');
      expect(guardedPrompt).toContain('terlalu terbuka');
    }
  });
});
