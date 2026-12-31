import { mkdirSync } from 'node:fs';
import {
  decodeMessageNode,
  DisconnectReason,
  fetchLatestBaileysVersion,
  getBinaryNodeChild,
  makeWASocket,
  useMultiFileAuthState,
  type BinaryNode,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import type { Logger } from 'pino';
import qrcode from 'qrcode-terminal';
import type {
  ChannelAdapter,
  ChannelHandlers,
  QuotedMessageContext,
  SendTextOptions,
  ViewOnceMediaKind,
} from '../types.js';
import { isLidJid, resolveCanonicalJid, setBoundedCacheEntry, stripDeviceSuffix } from './jid.js';
import {
  extractRevokedMessageId,
  extractSelfMessageContent,
  extractWhatsAppContent,
  parseViewOnceMediaHint,
} from './media.js';

export interface WhatsAppAdapterOptions {
  authDir: string;
  watchJids: string[];
  logger: Logger;
  maxRawMessageCache?: number;
}

const MAX_TRACKED_SENT_IDS = 500;
const MAX_CACHED_RAW_MESSAGES = 500;
const MAX_CACHED_JIDS = 500;

export class WhatsAppAdapter implements ChannelAdapter {
  readonly name = 'whatsapp';

  private sock: WASocket | null = null;
  private handlers: ChannelHandlers = {};
  private stopped = false;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private readonly botSentIds = new Set<string>();
  private readonly botSentQueue: string[] = [];
  private ownJids = new Set<string>();
  private readonly lidToPn = new Map<string, string>();
  private readonly preferredRemoteJid = new Map<string, string>();
  private readonly incomingJidByMessageId = new Map<string, string>();
  private readonly incomingJidQueue: string[] = [];
  private readonly incomingRawMessages = new Map<string, WAMessage>();
  private readonly incomingRawMessageQueue: string[] = [];
  private readonly handledViewOnceIds = new Set<string>();
  private readonly handledViewOnceQueue: string[] = [];
  private readonly watchJidSet: Set<string>;

  constructor(private readonly options: WhatsAppAdapterOptions) {
    this.watchJidSet = new Set(options.watchJids.map(stripDeviceSuffix));
  }

  setHandlers(handlers: ChannelHandlers): void {
    this.handlers = handlers;
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.connect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.sock) {
      this.sock.end(undefined);
      this.sock = null;
    }
  }

  async markAsRead(chatId: string, messageIds: string[]): Promise<void> {
    if (!this.sock || messageIds.length === 0) return;
    await this.sock.readMessages(
      messageIds.map((id) => ({
        remoteJid: this.incomingJidByMessageId.get(id) ?? this.preferredRemoteJid.get(chatId) ?? chatId,
        id,
        fromMe: false,
      }))
    );
  }

  async setTyping(chatId: string, isTyping: boolean): Promise<void> {
    if (!this.sock) return;
    const targetJid = this.preferredRemoteJid.get(chatId) ?? chatId;
    await this.sock.sendPresenceUpdate(isTyping ? 'composing' : 'paused', targetJid);
  }

  async sendText(
    chatId: string,
    text: string,
    options?: SendTextOptions
  ): Promise<string | undefined> {
    if (!this.sock) {
      throw new Error('WhatsApp socket is not connected');
    }
    const targetJid = this.preferredRemoteJid.get(chatId) ?? chatId;
    const quoted = options?.quotedMessageId
      ? this.incomingRawMessages.get(options.quotedMessageId)
      : undefined;
    const sent = quoted
      ? await this.sock.sendMessage(targetJid, { text }, { quoted })
      : await this.sock.sendMessage(targetJid, { text });
    const id = sent?.key?.id ?? undefined;
    if (id) {
      this.trackBotSentId(id);
    }
    return id;
  }

  async sendOwnerAlert(text: string): Promise<void> {
    const ownerJid = this.getPrimaryOwnerJid();
    if (!ownerJid) {
      this.options.logger.warn({ text }, 'Owner JID unavailable, cannot send Note-to-Self alert');
      return;
    }
    await this.sendText(ownerJid, text);
  }

  private getPrimaryOwnerJid(): string | undefined {
    for (const jid of this.ownJids) {
      if (jid.endsWith('@s.whatsapp.net')) return jid;
    }
    return this.ownJids.values().next().value;
  }

  private trackBotSentId(id: string): void {
    if (this.botSentIds.has(id)) return;
    this.botSentIds.add(id);
    this.botSentQueue.push(id);
    while (this.botSentQueue.length > MAX_TRACKED_SENT_IDS) {
      const oldest = this.botSentQueue.shift();
      if (oldest) this.botSentIds.delete(oldest);
    }
  }

  private trackHandledViewOnceId(id: string): void {
    if (this.handledViewOnceIds.has(id)) return;
    this.handledViewOnceIds.add(id);
    this.handledViewOnceQueue.push(id);
    while (this.handledViewOnceQueue.length > MAX_TRACKED_SENT_IDS) {
      const oldest = this.handledViewOnceQueue.shift();
      if (oldest) this.handledViewOnceIds.delete(oldest);
    }
  }

  private trackIncomingJid(messageId: string, remoteJid: string): void {
    if (this.incomingJidByMessageId.has(messageId)) return;
    this.incomingJidByMessageId.set(messageId, remoteJid);
    this.incomingJidQueue.push(messageId);
    while (this.incomingJidQueue.length > MAX_TRACKED_SENT_IDS) {
      const oldest = this.incomingJidQueue.shift();
      if (oldest) this.incomingJidByMessageId.delete(oldest);
    }
  }

  private trackIncomingRawMessage(messageId: string, msg: WAMessage): void {
    const limit = Math.max(1, this.options.maxRawMessageCache ?? MAX_CACHED_RAW_MESSAGES);
    if (this.incomingRawMessages.has(messageId)) {
      this.incomingRawMessages.set(messageId, msg);
      return;
    }
    this.incomingRawMessages.set(messageId, msg);
    this.incomingRawMessageQueue.push(messageId);
    while (this.incomingRawMessageQueue.length > limit) {
      const oldest = this.incomingRawMessageQueue.shift();
      if (oldest) this.incomingRawMessages.delete(oldest);
    }
  }

  private async resolveQuotedSender(
    sock: WASocket,
    participant: string | undefined,
    chatId: string,
    cleanRawJid: string
  ): Promise<QuotedMessageContext['sender']> {
    if (!participant) return 'unknown';
    const cleanParticipant = stripDeviceSuffix(participant);
    const resolvedParticipant = await this.resolveChatId(sock, cleanParticipant);
    if (this.ownJids.has(cleanParticipant) || this.ownJids.has(resolvedParticipant)) {
      return 'self';
    }
    if (resolvedParticipant === chatId || cleanParticipant === cleanRawJid) {
      return 'contact';
    }
    return 'unknown';
  }

  private isWatchedJid(chatId: string, cleanRawJid: string): boolean {
    return this.watchJidSet.has(chatId) || this.watchJidSet.has(cleanRawJid);
  }

  private setPreferredRemoteJid(chatId: string, remoteJid: string): void {
    setBoundedCacheEntry(this.preferredRemoteJid, chatId, remoteJid, MAX_CACHED_JIDS);
  }

  private async resolveChatId(
    sock: WASocket,
    rawJid: string,
    altJid?: string | null,
    allowCacheWrite = true
  ): Promise<string> {
    return resolveCanonicalJid({
      rawJid,
      altJid,
      lidToPnCache: this.lidToPn,
      lidLookup: sock.signalRepository?.lidMapping,
      maxCacheSize: MAX_CACHED_JIDS,
      allowCacheWrite,
    });
  }

  private async connect(): Promise<void> {
    mkdirSync(this.options.authDir, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(this.options.authDir);
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
      version,
      auth: state,
      logger: this.options.logger.child({ module: 'baileys', level: 'warn' }) as never,
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });

    this.sock = sock;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        this.options.logger.info('Scan QR code di bawah ini lewat WhatsApp (Linked Devices):');
        qrcode.generate(qr, { small: true });
      }

      if (connection === 'open') {
        this.reconnectAttempts = 0;
        this.ownJids = new Set<string>();
        if (sock.user?.id) {
          this.ownJids.add(stripDeviceSuffix(sock.user.id));
        }
        if (sock.user?.lid) {
          this.ownJids.add(stripDeviceSuffix(sock.user.lid));
        }

        this.options.logger.info(
          { ownJids: [...this.ownJids] },
          'WhatsApp terhubung! agung-twin aktif.'
        );

        for (const jid of this.options.watchJids) {
          try {
            await sock.presenceSubscribe(jid);
          } catch (err) {
            this.options.logger.debug({ err, jid }, 'presenceSubscribe failed');
          }

          try {
            const lid = await sock.signalRepository?.lidMapping?.getLIDForPN(jid);
            if (lid) {
              const cleanLid = stripDeviceSuffix(lid);
              if (isLidJid(cleanLid)) {
                setBoundedCacheEntry(this.lidToPn, cleanLid, stripDeviceSuffix(jid), MAX_CACHED_JIDS);
                await sock.presenceSubscribe(cleanLid);
              }
            }
          } catch (err) {
            this.options.logger.debug({ err, jid }, 'LID lookup/subscribe failed');
          }
        }
      }

      if (connection === 'close') {
        const statusCode = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)
          ?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;

        if (this.stopped || loggedOut) {
          this.options.logger.warn(
            { loggedOut, statusCode },
            loggedOut
              ? 'WhatsApp logged out. Hapus folder data/auth dan scan QR ulang.'
              : 'WhatsApp stopped.'
          );
          return;
        }

        const delayMs = Math.min(30_000, 1000 * 2 ** this.reconnectAttempts);
        this.reconnectAttempts += 1;
        this.options.logger.warn({ statusCode, delayMs }, 'Koneksi WA terputus, mencoba reconnect...');
        this.reconnectTimer = setTimeout(() => {
          void this.connect();
        }, delayMs);
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;

      for (const msg of messages) {
        await this.handleUpsertMessage(sock, msg);
      }
    });

    sock.ws?.on?.('CB:message', (node: BinaryNode) => {
      void this.handleRawMessageNode(sock, node).catch((err) => {
        this.options.logger.debug({ err }, 'Error inspecting raw WhatsApp message node for view-once');
      });
    });

    sock.ev.on('presence.update', async ({ id, presences }) => {
      if (!presences || !id || id.endsWith('@g.us')) return;
      const chatId = await this.resolveChatId(sock, id);
      for (const presence of Object.values(presences)) {
        const lastKnown = presence.lastKnownPresence;
        if (
          lastKnown === 'composing' ||
          lastKnown === 'recording' ||
          lastKnown === 'paused' ||
          lastKnown === 'available'
        ) {
          await this.handlers.onPresence?.({
            channel: this.name,
            chatId,
            state: lastKnown,
          });
        }
      }
    });

    sock.ev.on('call', async (calls) => {
      for (const call of calls) {
        if (call.status !== 'offer' || !call.from || call.from.endsWith('@g.us')) continue;
        const chatId = await this.resolveChatId(sock, call.from);
        await this.handlers.onCall?.({
          channel: this.name,
          chatId,
          callId: call.id,
          isVideo: Boolean(call.isVideo),
        });
      }
    });
  }

  private async handleRawMessageNode(sock: WASocket, node: BinaryNode): Promise<void> {
    if (!node?.attrs || node.attrs.offline) return;

    const from = node.attrs.from;
    if (
      !from ||
      from === 'status@broadcast' ||
      from.endsWith('@g.us') ||
      from.endsWith('@newsletter')
    ) {
      return;
    }

    const unavailableNode = getBinaryNodeChild(node, 'unavailable');
    const unavailableType = unavailableNode?.attrs?.type;
    if (typeof unavailableType !== 'string' || !unavailableType.includes('view_once')) {
      return;
    }

    if (getBinaryNodeChild(node, 'enc') || getBinaryNodeChild(node, 'plaintext')) {
      return;
    }

    const { fullMessage } = decodeMessageNode(
      node,
      sock.user?.id ?? sock.authState?.creds?.me?.id ?? '',
      sock.user?.lid ?? sock.authState?.creds?.me?.lid ?? ''
    );
    (fullMessage.key as { isViewOnce?: boolean }).isViewOnce = true;

    const viewOnceHint = parseViewOnceMediaHint(
      node.attrs.mediatype ?? unavailableNode?.attrs?.mediatype
    );
    await this.handleUpsertMessage(sock, fullMessage, viewOnceHint);
  }

  private async handleUpsertMessage(
    sock: WASocket,
    msg: WAMessage,
    viewOnceHint?: ViewOnceMediaKind
  ): Promise<void> {
    const rawJid = msg.key.remoteJid;
    const messageId = msg.key.id;
    if (!rawJid || !messageId || rawJid === 'status@broadcast' || rawJid.endsWith('@g.us')) return;

    const cleanRawJid = stripDeviceSuffix(rawJid);
    const chatId = await this.resolveChatId(sock, rawJid, msg.key.remoteJidAlt);
    const isFromMe = Boolean(msg.key.fromMe);

    if (isFromMe) {
      if (this.botSentIds.has(messageId)) {
        return; // Echo dari pesan yang dikirim oleh bot sendiri
      }
      const selfContent = extractSelfMessageContent(msg);
      if (!selfContent) return;

      const isNoteToSelf = this.ownJids.has(chatId) || this.ownJids.has(cleanRawJid);
      await this.handlers.onSelfMessage?.({
        channel: this.name,
        chatId,
        messageId,
        text: selfContent.text,
        mediaType: selfContent.mediaType,
        isNoteToSelf,
      });
      return;
    }

    if (this.watchJidSet.size > 0 && !this.isWatchedJid(chatId, cleanRawJid)) return;

    const revokedMessageId = extractRevokedMessageId(msg);
    if (revokedMessageId) {
      this.incomingRawMessages.delete(revokedMessageId);
      this.incomingJidByMessageId.delete(revokedMessageId);
      await this.handlers.onMessageRevoked?.({
        channel: this.name,
        chatId,
        revokedMessageId,
      });
      return;
    }

    const isKeyViewOnce =
      Boolean((msg.key as { isViewOnce?: boolean }).isViewOnce) || Boolean(viewOnceHint);
    if (!msg.message && !isKeyViewOnce) return;

    const extracted = await extractWhatsAppContent(msg, sock, this.options.logger, viewOnceHint);
    if (!extracted.text && !extracted.media && !extracted.viewOnceMedia) return;

    if (extracted.viewOnceMedia) {
      if (this.handledViewOnceIds.has(messageId)) {
        return;
      }
      this.trackHandledViewOnceId(messageId);
    }

    this.setPreferredRemoteJid(chatId, cleanRawJid);
    this.trackIncomingJid(messageId, cleanRawJid);
    this.trackIncomingRawMessage(messageId, msg);

    let quoted: QuotedMessageContext | undefined;
    if (extracted.quoted) {
      const sender = await this.resolveQuotedSender(
        sock,
        extracted.quoted.participant,
        chatId,
        cleanRawJid
      );
      quoted = {
        messageId: extracted.quoted.stanzaId,
        text: extracted.quoted.text,
        sender,
      };
    }

    const tsRaw = msg.messageTimestamp;
    const tsSec = typeof tsRaw === 'number' ? tsRaw : Number(tsRaw ?? 0);
    const timestamp = tsSec > 0 ? tsSec * 1000 : Date.now();

    await this.handlers.onIncomingMessage?.({
      channel: this.name,
      chatId,
      messageId,
      senderName: msg.pushName ?? undefined,
      text: extracted.text,
      media: extracted.media,
      mediaType: extracted.mediaType,
      viewOnceMedia: extracted.viewOnceMedia,
      quoted,
      timestamp,
      isGroup: rawJid.endsWith('@g.us'),
    });
  }
}
