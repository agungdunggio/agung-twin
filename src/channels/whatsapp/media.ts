import { downloadMediaMessage, type WAMessage, type WASocket } from '@whiskeysockets/baileys';
import type { Logger } from 'pino';
import type { MediaAttachment } from '../types.js';

const MAX_MEDIA_BYTES = 10 * 1024 * 1024; // 10 MB

export interface ExtractedWhatsAppContent {
  text: string;
  media?: MediaAttachment;
  mediaType?: 'image' | 'audio' | 'sticker';
}

export function extractTextFromWAMessage(msg: WAMessage): string {
  const m = msg.message;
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

export async function extractWhatsAppContent(
  msg: WAMessage,
  sock: WASocket,
  logger: Logger
): Promise<ExtractedWhatsAppContent> {
  const m = msg.message;
  const text = extractTextFromWAMessage(msg);

  if (!m) {
    return { text };
  }

  if (m.stickerMessage) {
    return {
      text: text || '[mengirim stiker]',
      mediaType: 'sticker',
    };
  }

  const isImage = Boolean(m.imageMessage);
  const isAudio = Boolean(m.audioMessage);
  if (!isImage && !isAudio) {
    return { text };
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
    };
  } catch (err) {
    logger.warn({ err, kind }, 'Failed to download WhatsApp media');
    return {
      text: text || `[mengirim ${kind}, gagal diunduh]`,
      mediaType: kind,
    };
  }
}
