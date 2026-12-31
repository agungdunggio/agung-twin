import { downloadMediaMessage, proto, type WAMessage, type WASocket } from '@whiskeysockets/baileys';
import type { Logger } from 'pino';
import type { MediaAttachment, ViewOnceMediaKind } from '../types.js';

export const MAX_MEDIA_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_QUOTED_PREVIEW_CHARS = 240;

export interface ExtractedQuotedMessage {
  stanzaId?: string;
  participant?: string;
  text: string;
}

export interface ExtractedWhatsAppContent {
  text: string;
  media?: MediaAttachment;
  mediaType?: 'image' | 'audio' | 'sticker' | 'video';
  viewOnceMedia?: ViewOnceMediaKind;
  quoted?: ExtractedQuotedMessage;
}

type RawMessageContent = NonNullable<WAMessage['message']>;

interface UnwrappedMessageMeta {
  content?: RawMessageContent;
  isViewOnceWrapper: boolean;
}

function unwrapMessageWithMeta(raw?: WAMessage['message'] | null): UnwrappedMessageMeta {
  let current = raw ?? undefined;
  let isViewOnceWrapper = false;

  for (let depth = 0; depth < 5 && current; depth += 1) {
    if (
      current.viewOnceMessage ||
      current.viewOnceMessageV2 ||
      current.viewOnceMessageV2Extension
    ) {
      isViewOnceWrapper = true;
    }

    const next =
      current.ephemeralMessage?.message ??
      current.viewOnceMessage?.message ??
      current.viewOnceMessageV2?.message ??
      current.viewOnceMessageV2Extension?.message ??
      current.documentWithCaptionMessage?.message ??
      current.deviceSentMessage?.message ??
      undefined;
    if (!next) break;
    current = next;
  }

  return { content: current, isViewOnceWrapper };
}

function unwrapMessageContent(raw?: WAMessage['message'] | null): RawMessageContent | undefined {
  return unwrapMessageWithMeta(raw).content;
}

/**
 * Formats a human-readable Indonesian label for a detected View Once media kind.
 */
export function formatViewOnceLabel(kind: ViewOnceMediaKind): string {
  switch (kind) {
    case 'image':
      return 'foto sekali lihat';
    case 'video':
      return 'video sekali lihat';
    case 'audio':
      return 'voice note sekali lihat';
    case 'unknown':
      return 'media sekali lihat';
  }
}

/**
 * Maps WhatsApp stanza `mediatype` hints on unavailable View Once messages into `ViewOnceMediaKind`.
 */
export function parseViewOnceMediaHint(mediaType?: string | null): ViewOnceMediaKind | undefined {
  const normalized = mediaType?.trim().toLowerCase();
  if (!normalized) return undefined;
  if (normalized === 'image') return 'image';
  if (normalized === 'video' || normalized === 'gif' || normalized === 'ptv') return 'video';
  if (normalized === 'audio' || normalized === 'ptt') return 'audio';
  return undefined;
}

/**
 * Detects whether a WhatsApp message (or wrapped/quoted message) is View Once ("sekali lihat") media.
 */
export function detectViewOnceMedia(raw?: WAMessage['message'] | null): ViewOnceMediaKind | undefined {
  const { content, isViewOnceWrapper } = unwrapMessageWithMeta(raw);
  if (!content) return undefined;

  if (content.imageMessage && (isViewOnceWrapper || Boolean(content.imageMessage.viewOnce))) {
    return 'image';
  }
  if (content.videoMessage && (isViewOnceWrapper || Boolean(content.videoMessage.viewOnce))) {
    return 'video';
  }
  if (content.ptvMessage && (isViewOnceWrapper || Boolean(content.ptvMessage.viewOnce))) {
    return 'video';
  }
  if (content.audioMessage && (isViewOnceWrapper || Boolean(content.audioMessage.viewOnce))) {
    return 'audio';
  }
  if (isViewOnceWrapper) {
    return 'unknown';
  }
  return undefined;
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

  const viewOnceKind = detectViewOnceMedia(content);
  if (viewOnceKind) {
    const label = `[${formatViewOnceLabel(viewOnceKind)}]`;
    return text ? `${label} ${text}` : label;
  }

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

export interface ExtractedSelfMessage {
  text: string;
  mediaType?: 'image' | 'audio' | 'sticker' | 'video';
}

/**
 * Extracts text or a lightweight media placeholder from an owner's own (`fromMe = true`)
 * WhatsApp message without downloading media bytes. Returns `undefined` for non-reply
 * protocol/system stubs (revoke, reaction, sender key distribution, poll updates, etc.).
 */
export function extractSelfMessageContent(msg: WAMessage): ExtractedSelfMessage | undefined {
  const { content } = unwrapMessageWithMeta(msg.message);
  if (!content) {
    if ((msg.key as { isViewOnce?: boolean } | undefined)?.isViewOnce) {
      return { text: '[mengirim media sekali lihat]' };
    }
    return undefined;
  }

  if (
    content.protocolMessage ||
    content.senderKeyDistributionMessage ||
    content.reactionMessage ||
    content.pollUpdateMessage ||
    content.keepInChatMessage ||
    content.pinInChatMessage
  ) {
    return undefined;
  }

  const text = extractTextFromWAMessage(msg);

  const viewOnceKind = detectViewOnceMedia(msg.message);
  if (viewOnceKind) {
    const label = `[${formatViewOnceLabel(viewOnceKind)}]`;
    return {
      text: text ? `${label} ${text}` : label,
      mediaType: viewOnceKind === 'unknown' ? undefined : viewOnceKind,
    };
  }

  if (content.stickerMessage) {
    return { text: text || '[stiker]', mediaType: 'sticker' };
  }
  if (content.imageMessage) {
    return { text: text || '[foto]', mediaType: 'image' };
  }
  if (content.videoMessage || content.ptvMessage) {
    return { text: text || '[video]', mediaType: 'video' };
  }
  if (content.audioMessage) {
    return { text: text || '[voice note]', mediaType: 'audio' };
  }
  if (content.documentMessage) {
    const fileName = content.documentMessage.fileName?.trim();
    return {
      text: text || (fileName ? `[dokumen: ${fileName}]` : '[dokumen]'),
    };
  }
  if (content.locationMessage || content.liveLocationMessage) {
    return { text: text || '[lokasi]' };
  }
  if (content.contactMessage || content.contactsArrayMessage) {
    return { text: text || '[kontak]' };
  }

  return text ? { text } : undefined;
}

/**
 * Extracts the target message ID when a WhatsApp message is a `protocolMessage` of type `REVOKE`
 * ("Delete for everyone"). Returns `undefined` for all other message types.
 */
export function extractRevokedMessageId(msg: WAMessage): string | undefined {
  const { content } = unwrapMessageWithMeta(msg.message);
  const protocolMsg = content?.protocolMessage;
  if (!protocolMsg) return undefined;

  if (protocolMsg.type !== proto.Message.ProtocolMessage.Type.REVOKE) {
    return undefined;
  }

  const revokedId = protocolMsg.key?.id?.trim();
  return revokedId || undefined;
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
  logger: Logger,
  viewOnceHint?: ViewOnceMediaKind
): Promise<ExtractedWhatsAppContent> {
  const m = unwrapMessageContent(msg.message);
  const text = extractTextFromWAMessage(msg);
  const quoted = extractQuotedFromWAMessage(msg);

  const isKeyViewOnce = Boolean((msg.key as { isViewOnce?: boolean } | undefined)?.isViewOnce);
  const viewOnceMedia =
    detectViewOnceMedia(msg.message) ?? viewOnceHint ?? (isKeyViewOnce ? 'unknown' : undefined);
  if (viewOnceMedia) {
    const label = formatViewOnceLabel(viewOnceMedia);
    return {
      text: text ? `[mengirim ${label}] ${text}` : `[mengirim ${label}]`,
      mediaType: viewOnceMedia === 'unknown' ? undefined : viewOnceMedia,
      viewOnceMedia,
      quoted,
    };
  }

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

  const rawLen = isImage ? m.imageMessage?.fileLength : m.audioMessage?.fileLength;
  const declaredSize = Number(rawLen ?? 0);
  if (Number.isFinite(declaredSize) && declaredSize > MAX_MEDIA_BYTES) {
    logger.warn({ bytes: declaredSize, kind }, 'Declared media size exceeds 10MB limit, skipping download');
    return {
      text: text || `[mengirim ${kind} berukuran besar]`,
      mediaType: kind,
      quoted,
    };
  }

  try {
    const stream = await downloadMediaMessage(
      msg,
      'stream',
      {},
      {
        logger: logger as never,
        reuploadRequest: sock.updateMediaMessage,
      }
    );

    const chunks: Buffer[] = [];
    let totalBytes = 0;

    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      totalBytes += buf.byteLength;
      if (totalBytes > MAX_MEDIA_BYTES) {
        if (typeof (stream as { destroy?: () => void }).destroy === 'function') {
          (stream as { destroy: () => void }).destroy();
        }
        logger.warn({ bytes: totalBytes, kind }, 'Streamed media exceeds 10MB limit, aborting download');
        return {
          text: text || `[mengirim ${kind} berukuran besar]`,
          mediaType: kind,
          quoted,
        };
      }
      chunks.push(buf);
    }

    const buffer = Buffer.concat(chunks);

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
