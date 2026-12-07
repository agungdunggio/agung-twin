import { z } from 'zod';

export interface ParsedChatLine {
  timestamp: string;
  sender: string;
  text: string;
}

export const chatExchangeExampleSchema = z.object({
  contactBubbles: z.array(z.string()),
  ownerBubbles: z.array(z.string()),
});

export const styleStatsSchema = z.object({
  totalOwnerMessages: z.number(),
  avgCharsPerBubble: z.number(),
  multiBubbleRatio: z.number(),
  lowercaseRatio: z.number(),
  topWords: z.array(z.string()),
});

export const styleSampleDataSchema = z.object({
  ownerName: z.string(),
  contactName: z.string(),
  importedAt: z.string(),
  stats: styleStatsSchema,
  examples: z.array(chatExchangeExampleSchema),
});

export interface ChatExchangeExample {
  contactBubbles: string[];
  ownerBubbles: string[];
}

export interface StyleStats {
  totalOwnerMessages: number;
  avgCharsPerBubble: number;
  multiBubbleRatio: number;
  lowercaseRatio: number;
  topWords: string[];
}

export interface StyleSampleData {
  ownerName: string;
  contactName: string;
  importedAt: string;
  stats: StyleStats;
  examples: ChatExchangeExample[];
}

// Supports Android ("12/04/26, 21.30 - Name: msg" or "12/04/2026, 21:30 - Name: msg")
// and iOS ("[12/04/26, 21.30.15] Name: msg" or "[12/04/2026, 21:30:15] Name: msg")
const ANDROID_LINE_RE =
  /^(\d{1,2}\/\d{1,2}\/\d{2,4},\s+\d{1,2}[.:]\d{2}(?:[.:]\d{2})?(?:\s?[APap][Mm])?)\s+-\s+([^:]+):\s*(.*)$/;
const IOS_LINE_RE =
  /^\[(\d{1,2}\/\d{1,2}\/\d{2,4},\s+\d{1,2}[.:]\d{2}(?:[.:]\d{2})?(?:\s?[APap][Mm])?)\]\s+([^:]+):\s*(.*)$/;

const IGNORED_TEXTS = new Set([
  '<media omitted>',
  'media tidak disertakan',
  'pesan ini telah dihapus',
  'this message was deleted',
  'you deleted this message',
  'anda menghapus pesan ini',
]);

const IOS_OMITTED_RE =
  /\b(media|image|video|audio|sticker|gif|document|contact card)\s+omitted\b/i;
const CALL_LOG_RE = /^(missed\s+)?(voice|video)\s+call\b|^panggilan\s+(suara|video)/i;

function isIgnoredContent(text: string): boolean {
  const normalized = text.trim().toLowerCase();
  if (!normalized) return true;
  const withoutDot = normalized.replace(/\.+$/, '');
  if (IGNORED_TEXTS.has(normalized) || IGNORED_TEXTS.has(withoutDot)) return true;
  if (normalized.endsWith('omitted>') || normalized.includes('tidak disertakan')) return true;
  if (IOS_OMITTED_RE.test(normalized)) return true;
  if (
    normalized.includes('end-to-end encrypted') ||
    normalized.includes('terenkripsi secara end-to-end')
  ) {
    return true;
  }
  if (CALL_LOG_RE.test(normalized)) return true;
  return false;
}

export function parseWhatsAppExportText(rawText: string): ParsedChatLine[] {
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  const parsed: ParsedChatLine[] = [];

  for (const rawLine of lines) {
    const cleanLine = rawLine.replace(/^\uFEFF/, '').replace(/[\u200E\u200F\u202A-\u202E]/g, '');
    const match = ANDROID_LINE_RE.exec(cleanLine) ?? IOS_LINE_RE.exec(cleanLine);

    if (match) {
      const [, timestamp = '', sender = '', text = ''] = match;
      parsed.push({
        timestamp: timestamp.trim(),
        sender: sender.trim(),
        text: text.trim(),
      });
      continue;
    }

    // Continuation of multi-line message
    if (parsed.length > 0 && cleanLine.trim() !== '') {
      const last = parsed[parsed.length - 1]!;
      last.text = `${last.text}\n${cleanLine.trim()}`;
    }
  }

  return parsed.filter((entry) => !isIgnoredContent(entry.text));
}

export function buildStyleSample(
  lines: ParsedChatLine[],
  ownerName: string,
  maxExamples = 20
): StyleSampleData {
  const ownerLower = ownerName.trim().toLowerCase();

  const grouped: Array<{ isOwner: boolean; sender: string; bubbles: string[] }> = [];
  for (const line of lines) {
    const isOwner = line.sender.toLowerCase() === ownerLower;
    const prev = grouped[grouped.length - 1];
    if (prev && prev.isOwner === isOwner) {
      prev.bubbles.push(line.text);
    } else {
      grouped.push({ isOwner, sender: line.sender, bubbles: [line.text] });
    }
  }

  const examples: ChatExchangeExample[] = [];
  let contactName = 'Kontak';

  for (let i = 0; i < grouped.length - 1; i += 1) {
    const curr = grouped[i]!;
    const next = grouped[i + 1]!;
    if (!curr.isOwner && next.isOwner) {
      contactName = curr.sender;
      examples.push({
        contactBubbles: curr.bubbles.slice(-5),
        ownerBubbles: next.bubbles.slice(0, 5),
      });
    }
  }

  const ownerTurns = grouped.filter((g) => g.isOwner);
  const ownerMessages = ownerTurns.flatMap((g) => g.bubbles);
  const totalOwnerMessages = ownerMessages.length;

  const avgCharsPerBubble =
    totalOwnerMessages > 0
      ? Math.round(ownerMessages.reduce((sum, m) => sum + m.length, 0) / totalOwnerMessages)
      : 0;

  const multiBubbleTurns = ownerTurns.filter((g) => g.bubbles.length > 1).length;
  const multiBubbleRatio = ownerTurns.length > 0 ? multiBubbleTurns / ownerTurns.length : 0;

  const lowercaseMessages = ownerMessages.filter((m) => m === m.toLowerCase()).length;
  const lowercaseRatio = totalOwnerMessages > 0 ? lowercaseMessages / totalOwnerMessages : 0;

  const wordCounts = new Map<string, number>();
  for (const msg of ownerMessages) {
    const words = msg.toLowerCase().match(/[a-z0-9']+/g) ?? [];
    for (const w of words) {
      if (w.length < 2) continue;
      wordCounts.set(w, (wordCounts.get(w) ?? 0) + 1);
    }
  }

  const topWords = [...wordCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 25)
    .map(([word]) => word);

  return {
    ownerName,
    contactName,
    importedAt: new Date().toISOString(),
    stats: {
      totalOwnerMessages,
      avgCharsPerBubble,
      multiBubbleRatio: Number(multiBubbleRatio.toFixed(2)),
      lowercaseRatio: Number(lowercaseRatio.toFixed(2)),
      topWords,
    },
    examples: examples.slice(-maxExamples),
  };
}
