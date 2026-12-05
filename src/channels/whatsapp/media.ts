import { downloadMediaMessage, type WAMessage, type WASocket } from '@whiskeysockets/baileys';
import type { Logger } from 'pino';
import type { MediaAttachment } from '../types.js';

const MAX_MEDIA_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_QUOTED_PREVIEW_CHARS = 240;

export interface ExtractedQuotedMessage {
  stanzaId?: string;
  participant?: string;
  text: string;
}

export interface ExtractedWhatsAppContent {
  text: string;
  media?: MediaAttachment;
  mediaType?: 'image' | 'audio' | 'sticker';
  quoted?: ExtractedQuotedMessage;
}

type RawMessageContent = NonNullable<WAMessage['message']>;

function unwrapMessageContent(raw?: WAMessage['message'] | null): RawMessageContent | undefined {
  let current = raw ?? undefined;
  for (let depth = 0; depth < 3 && current; depth += 1) {
    const next =
      current.ephemeralMessage?.message ??
      current.viewOnceMessage?.message ??
      current.viewOnceMessageV2?.message ??
      undefined;
    if (!next) break;
    current = next;
  }
  return current;
}

function extractReadableText(content?: RawMessageContent | null): string {
  const m = unwrapMessageContent(content);
  if (!m) return '';

  const text = (
    m.conversation ??
    m.extendedTextMessage?.text ??
    m.imageMessage?.caption ??
    m.videoMessage?.caption ??
    m.documentMessage?.caption ??
    ''
  ).trim();
  if (text) return text;

  if (m.imageMessage) return '[foto]';
  if (m.videoMessage) return '[video]';
  if (m.audioMessage) return '[voice note]';
  if (m.stickerMessage) return '[stiker]';
  if (m.documentMessage) {
    const fileName = m.documentMessage.fileName?.trim();
    return fileName ? `[dokumen: ${fileName}]` : '[dokumen]';
  }
  return '';
}

function formatQuotedPreview(rawText: string): string {
  const collapsed = rawText.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '[pesan sebelumnya]';
  if (collapsed.length <= MAX_QUOTED_PREVIEW_CHARS) return collapsed;
  return `${collapsed.slice(0, MAX_QUOTED_PREVIEW_CHARS - 3).trimEnd()}...`;
}

export function extractTextFromWAMessage(msg: WAMessage): string {
  const m = unwrapMessageContent(msg.message);
  if (!m) return '';

  return (
    m.conversation ??
    m.extendedTextMessage?.text ??
    m.imageMessage?.caption ??
    m.videoMessage?.caption ??
    m.documentMessage?.caption ??
    ''
  ).trim();
}

export function extractQuotedFromWAMessage(msg: WAMessage): ExtractedQuotedMessage | undefined {
  const m = unwrapMessageContent(msg.message);
  if (!m) return undefined;

  const contextInfo =
    m.extendedTextMessage?.contextInfo ??
    m.imageMessage?.contextInfo ??
    m.videoMessage?.contextInfo ??
    m.audioMessage?.contextInfo ??
    m.stickerMessage?.contextInfo ??
    m.documentMessage?.contextInfo;

  if (!contextInfo?.quotedMessage && !contextInfo?.stanzaId) {
    return undefined;
  }

  const quotedText = extractReadableText(contextInfo.quotedMessage);
  return {
    stanzaId: contextInfo.stanzaId ?? undefined,
    participant: contextInfo.participant ?? undefined,
    text: formatQuotedPreview(quotedText),
  };
}

export async function extractWhatsAppContent(
  msg: WAMessage,
  sock: WASocket,
  logger: Logger
): Promise<ExtractedWhatsAppContent> {
  const m = unwrapMessageContent(msg.message);
  const text = extractTextFromWAMessage(msg);
  const quoted = extractQuotedFromWAMessage(msg);

  if (!m) {
    return { text, quoted };
  }

  if (m.stickerMessage) {
    return {
      text: text || '[mengirim stiker]',
      mediaType: 'sticker',
      quoted,
    };
  }

  const isImage = Boolean(m.imageMessage);
  const isAudio = Boolean(m.audioMessage);
  if (!isImage && !isAudio) {
    return { text, quoted };
  }

  const kind = isImage ? 'image' : 'audio';
  const mimeType =
    (isImage ? m.imageMessage?.mimetype : m.audioMessage?.mimetype) ??
    (isImage ? 'image/jpeg' : 'audio/ogg; codecs=opus');

  try {
    const buffer = await downloadMediaMessage(
      msg,
      'buffer',
      {},
      {
        logger: logger as never,
        reuploadRequest: sock.updateMediaMessage,
      }
    );

    if (buffer.byteLength > MAX_MEDIA_BYTES) {
      logger.warn({ bytes: buffer.byteLength, kind }, 'Media exceeds 10MB limit, skipping download');
      return {
        text: text || `[mengirim ${kind} berukuran besar]`,
        mediaType: kind,
        quoted,
      };
    }

    return {
      text: text || (kind === 'image' ? '[mengirim foto]' : '[mengirim voice note]'),
      mediaType: kind,
      media: {
        kind,
        mimeType,
        data: buffer,
        caption: text || undefined,
      },
      quoted,
    };
  } catch (err) {
    logger.warn({ err, kind }, 'Failed to download WhatsApp media');
    return {
      text: text || `[mengirim ${kind}, gagal diunduh]`,
      mediaType: kind,
      quoted,
    };
  }
}
