import type { ReplyGenerationInput } from './types.js';

export interface BuiltPrompt {
  systemInstruction: string;
  userText: string;
}

export function buildReplyPrompt(input: ReplyGenerationInput): BuiltPrompt {
  const {
    personaText,
    contact,
    styleSamples,
    memories,
    recentHistory,
    currentBatch,
    isPostPauseCatchup,
  } = input;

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
    '  "action": "reply" | "ignore" | "escalate" | "reply_and_escalate",',
    '  "bubbles": ["balasan singkat 1 bubble"],',
    '  "replyTo": [null],',
    '  "escalationReason": "alasan singkat jika escalate / reply_and_escalate",',
    '  "newMemories": ["fakta penting baru jika ada, atau array kosong"]',
    '}',
    '',
    'Aturan tambahan:',
    '- Secara default balas dengan 1 bubble ringkas untuk jawaban singkat/sederhana. Hanya pecah menjadi 2 (maksimal 3) bubble pendek jika benar-benar menjawab beberapa poin terpisah atau ada tambahan pikiran yang natural.',
    '- `replyTo` bersifat opsional: array sejajar dengan `bubbles` berisi nomor urut 1-based pesan di "Pesan Baru yang Baru Saja Masuk" (mis. `1`, `2`) atau `null` untuk chat biasa. Saat hanya ada 1 pesan masuk, `replyTo` WAJIB `null` (balas langsung tanpa quote). Hanya gunakan nomor `replyTo` saat ada lebih dari 1 pesan masuk untuk membedakan bubble tertentu yang dituju.',
    '- JANGAN pernah pakai format markdown (bold/bullet/heading) di dalam `bubbles`.',
    '- JANGAN mengaku sebagai AI atau asisten, kecuali kalau ditanya langsung apakah ini bot -> gunakan `action: "escalate"`.',
    '- Jika ada foto atau voice note di pesan terbaru, pahami isinya secara natural dalam balasan.',
    '- Gunakan `action: "ignore"` dengan `"bubbles": []` jika pesan hanya berupa penutup obrolan / acknowledgment murni (misal "oke", "ok", "sip", "siap", "makasih", "deoke", "aman", "noted", atau emoji penutup seperti 👍/🙏) dan tidak ada pertanyaan atau permintaan baru yang perlu dibalas.',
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

  const batchHeading = isPostPauseCatchup
    ? '### Pesan yang Masuk Selama Masa Pause (belum dibalas pemilik):'
    : '### Pesan Baru yang Baru Saja Masuk (dalam 1 rangkaian bubble):';

  const postPauseSection = isPostPauseCatchup
    ? [
        '### Konteks Post-Pause Catch-Up:',
        'Pesan di bawah ini masuk saat mode auto-pause aktif setelah pemilik membalas manual. Masa pause sekarang sudah habis dan pemilik belum membalas pesan ini.',
        '- Evaluasi pesan bersama riwayat chat terakhir.',
        '- Jika pesan hanya berupa penutup obrolan atau acknowledgment murni (misal "oke", "sip", "makasih", "deoke", "aman", emoji penutup, dll.) yang tidak membutuhkan balasan, WAJIB kembalikan `action: "ignore"` dengan `"bubbles": []`.',
        '- Jika ada pertanyaan, permintaan, atau topik lanjutan yang belum terjawab, balas secara natural seolah pemilik baru sempat merespons (atau `"escalate"` jika butuh campur tangan pemilik).',
        '',
      ]
    : [];

  const singleMessageReplyToNote =
    currentBatch.length === 1
      ? ['Catatan batch: hanya ada 1 pesan masuk, jadi `replyTo` WAJIB `null` (balas langsung tanpa quote).', '']
      : [];

  const userText = [
    '### Riwayat Chat Terakhir:',
    historyLines.length > 0 ? historyLines.join('\n') : '(kosong)',
    '',
    ...postPauseSection,
    batchHeading,
    batchLines.join('\n'),
    '',
    ...singleMessageReplyToNote,
    'Buat keputusan & balasan sekarang dalam JSON.',
  ].join('\n');

  return { systemInstruction, userText };
}
