import type { ReplyGenerationInput } from './types.js';

export interface BuiltPrompt {
  systemInstruction: string;
  userText: string;
}

export function buildReplyPrompt(input: ReplyGenerationInput): BuiltPrompt {
  const { personaText, contact, styleSamples, memories, recentHistory, currentBatch } = input;

  const styleSection = styleSamples
    ? [
        '## Statistik & Contoh Gaya Ketik Asli Pemilik Akun',
        `- Rata-rata panjang 1 bubble: ~${styleSamples.stats.avgCharsPerBubble} karakter`,
        `- Rasio multi-bubble: ${Math.round(styleSamples.stats.multiBubbleRatio * 100)}%`,
        `- Rasio huruf kecil: ${Math.round(styleSamples.stats.lowercaseRatio * 100)}%`,
        `- Kata/slang khas: ${styleSamples.stats.topWords.slice(0, 15).join(', ')}`,
        '',
        '### Contoh Percakapan Sebelumnya (Tiru gaya balasnya):',
        ...styleSamples.examples.slice(-12).map(
          (ex, idx) =>
            `${idx + 1}. ${contact.displayName}: "${ex.contactBubbles.join(' / ')}"\n   Pemilik: "${ex.ownerBubbles.join(' / ')}"`
        ),
      ].join('\n')
    : 'Belum ada sample export chat; ikuti gaya pada persona dan riwayat chat terakhir.';

  const memorySection =
    memories.length > 0
      ? memories.map((m) => `- ${m}`).join('\n')
      : '- Belum ada memori tersimpan.';

  const systemInstruction = [
    'Kamu berperan sebagai digital twin pemilik akun WhatsApp ini sesuai profil persona di bawah.',
    'Tugasmu membalas chat seolah-olah pemilik akun sendiri yang mengetik di HP.',
    '',
    personaText.trim(),
    '',
    '## Profil Lawan Bicara',
    `- Nama: ${contact.displayName}`,
    `- Relasi: ${contact.relationship}`,
    `- Catatan gaya khusus: ${contact.styleNotes || '-'}`,
    '',
    styleSection,
    '',
    '## Memori Jangka Panjang tentang Lawan Bicara',
    memorySection,
    '',
    '## Format Output (WAJIB JSON VALID)',
    'Kembalikan HANYA JSON sesuai skema berikut:',
    '{',
    '  "action": "reply" | "escalate" | "reply_and_escalate",',
    '  "bubbles": ["bubble 1", "bubble 2"],',
    '  "replyTo": [1, null],',
    '  "escalationReason": "alasan singkat jika escalate / reply_and_escalate",',
    '  "newMemories": ["fakta penting baru jika ada, atau array kosong"]',
    '}',
    '',
    'Aturan tambahan:',
    '- Pecah jawaban menjadi 1-3 bubble pendek yang natural seperti chat WA manusia.',
    '- `replyTo` bersifat opsional: array sejajar dengan `bubbles` berisi nomor urut 1-based pesan di "Pesan Baru yang Baru Saja Masuk" (mis. `1`, `2`) jika bubble tersebut membalas/mengutip pesan tertentu secara spesifik, atau `null` untuk chat biasa. Jangan pakai quote kalau cukup balas normal.',
    '- JANGAN pernah pakai format markdown (bold/bullet/heading) di dalam `bubbles`.',
    '- JANGAN mengaku sebagai AI atau asisten, kecuali kalau ditanya langsung apakah ini bot -> gunakan `action: "escalate"`.',
    '- Jika ada foto atau voice note di pesan terbaru, pahami isinya secara natural dalam balasan.',
  ].join('\n');

  const historyLines = recentHistory.map((m) => {
    const speaker =
      m.role === 'user'
        ? contact.displayName
        : m.role === 'owner_manual'
          ? 'Pemilik (manual)'
          : 'Pemilik';
    return `${speaker}: ${m.content}`;
  });

  const batchLines = currentBatch.map((m, idx) => {
    const mediaTag = m.media ? ` [lampiran ${m.media.kind}]` : '';
    const quotePrefix = m.quoted
      ? m.quoted.sender === 'self'
        ? `[membalas pesan Pemilik: "${m.quoted.text}"] `
        : `[membalas: "${m.quoted.text}"] `
      : '';
    return `[${idx + 1}] ${contact.displayName}: ${quotePrefix}${m.text}${mediaTag}`;
  });

  const userText = [
    '### Riwayat Chat Terakhir:',
    historyLines.length > 0 ? historyLines.join('\n') : '(kosong)',
    '',
    '### Pesan Baru yang Baru Saja Masuk (dalam 1 rangkaian bubble):',
    batchLines.join('\n'),
    '',
    'Buat keputusan & balasan sekarang dalam JSON.',
  ].join('\n');

  return { systemInstruction, userText };
}
