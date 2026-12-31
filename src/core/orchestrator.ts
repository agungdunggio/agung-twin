import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import type { Logger } from 'pino';
import type { AIProvider, ReplyDecision } from '../ai/types.js';
import type {
  CallEvent,
  ChannelAdapter,
  IncomingMessage,
  MessageRevokedEvent,
  PresenceEvent,
  SelfMessageEvent,
  ViewOnceMediaKind,
} from '../channels/types.js';
import type { ContactConfig } from '../config/contacts.js';
import type { Env } from '../config/env.js';
import type { BotRepository } from '../db/repository.js';
import { styleSampleDataSchema, type StyleSampleData } from '../importers/whatsapp-export.js';
import type { OwnerAlertNotifier } from '../notifications/telegram.js';
import { ControlService } from './control.js';
import { boundBatchMessages, MessageDebouncer } from './debouncer.js';
import { HumanReplySender } from './human-sender.js';
import { resolveResponseTiming } from './response-mode.js';

export function formatIncomingContentForHistory(msg: IncomingMessage): string {
  if (!msg.quoted) return msg.text;
  const label = msg.quoted.sender === 'self' ? 'membalas pesan Pemilik' : 'membalas';
  return `[${label}: "${msg.quoted.text}"] ${msg.text}`;
}

export function formatOutgoingContentForHistory(text: string, quotedText?: string): string {
  if (!quotedText) return text;
  return `[membalas: "${quotedText}"] ${text}`;
}

function formatViewOnceMediaLabel(kind: ViewOnceMediaKind): string {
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
 * Resolves AI-returned 1-based `replyTo` indices into incoming message IDs for multi-message batches.
 * When a 3+ message batch has a 1:1 bubble count with exactly one `null` slot and all other distinct
 * messages already quoted, fills that single unambiguous gap with the missing message.
 */
export function resolveBatchReplyToMessageIds(
  batch: IncomingMessage[],
  decision: ReplyDecision
): Array<string | undefined> | undefined {
  if (batch.length <= 1 || !decision.replyTo) {
    return undefined;
  }

  const normalized: Array<number | null> = decision.replyTo.map((index) => {
    if (index === null || index < 1 || index > batch.length) {
      return null;
    }
    return index;
  });

  if (batch.length >= 3 && normalized.length === batch.length) {
    let nullIdx = -1;
    let nullCount = 0;
    const usedIndices = new Set<number>();

    for (let i = 0; i < normalized.length; i += 1) {
      const idx = normalized[i] ?? null;
      if (idx === null) {
        nullIdx = i;
        nullCount += 1;
      } else {
        usedIndices.add(idx);
      }
    }

    if (nullCount === 1 && usedIndices.size === batch.length - 1 && nullIdx >= 0) {
      for (let candidate = 1; candidate <= batch.length; candidate += 1) {
        if (!usedIndices.has(candidate)) {
          normalized[nullIdx] = candidate;
          break;
        }
      }
    }
  }

  return normalized.map((index) => (index === null ? undefined : batch[index - 1]?.messageId));
}

export const DEFAULT_AI_FAILURE_ALERT_COOLDOWN_MS = 60 * 60 * 1000;

export interface ProcessBatchOptions {
  isPostPauseCatchup?: boolean;
}

export interface OrchestratorDeps {
  env: Env;
  logger: Logger;
  repo: BotRepository;
  channel: ChannelAdapter;
  ai: AIProvider;
  control: ControlService;
  debouncer: MessageDebouncer;
  humanSender: HumanReplySender;
  contactConfigs: ContactConfig[];
  alertNotifier?: OwnerAlertNotifier;
  aiFailureAlertCooldownMs?: number;
  now?: () => number;
}

export class BotOrchestrator {
  private readonly configByExternalId = new Map<string, ContactConfig>();
  private readonly generationByChat = new Map<string, number>();
  private readonly activeAbortByChat = new Map<string, AbortController>();
  private readonly pausedMessagesByChat = new Map<string, IncomingMessage[]>();
  private readonly pauseTimersByChat = new Map<string, NodeJS.Timeout>();
  private readonly activeProcessingChats = new Set<string>();
  private readonly queuedBatchesByChat = new Map<
    string,
    { messages: IncomingMessage[]; isPostPauseCatchup?: boolean }
  >();
  private readonly latestIncomingMessageIdByChat = new Map<string, string>();
  private readonly now: () => number;
  private lastAiFailureAlertAt: number | undefined;

  constructor(private readonly deps: OrchestratorDeps) {
    this.now = deps.now ?? (() => Date.now());
    for (const cfg of deps.contactConfigs) {
      this.configByExternalId.set(cfg.externalId, cfg);
    }
  }

  register(): void {
    this.deps.channel.setHandlers({
      onIncomingMessage: (msg) => this.handleIncoming(msg),
      onPresence: (event) => this.handlePresence(event),
      onSelfMessage: (event) => this.handleSelfMessage(event),
      onMessageRevoked: (event) => this.handleMessageRevoked(event),
      onCall: (event) => this.handleCall(event),
    });
  }

  private bumpGeneration(chatId: string): number {
    const activeController = this.activeAbortByChat.get(chatId);
    if (activeController) {
      activeController.abort();
      this.activeAbortByChat.delete(chatId);
    }
    const next = (this.generationByChat.get(chatId) ?? 0) + 1;
    this.generationByChat.set(chatId, next);
    return next;
  }

  private getGeneration(chatId: string): number {
    return this.generationByChat.get(chatId) ?? 0;
  }

  private clearPauseTimer(chatId: string): void {
    const timer = this.pauseTimersByChat.get(chatId);
    if (!timer) return;
    clearTimeout(timer);
    this.pauseTimersByChat.delete(chatId);
  }

  private clearPauseState(chatId: string): void {
    this.clearPauseTimer(chatId);
    this.pausedMessagesByChat.delete(chatId);
  }

  private drainPausedMessages(chatId: string): IncomingMessage[] {
    this.clearPauseTimer(chatId);
    const pending = this.pausedMessagesByChat.get(chatId);
    if (!pending) return [];
    this.pausedMessagesByChat.delete(chatId);
    return pending;
  }

  private schedulePauseExpiry(chatId: string, pausedUntil: number): void {
    this.clearPauseTimer(chatId);
    const delayMs = Math.max(0, pausedUntil - this.now());
    const timer = setTimeout(() => {
      this.pauseTimersByChat.delete(chatId);
      void this.handlePauseExpiry(chatId).catch((err) => {
        this.deps.logger.error({ err, chatId }, 'Error handling post-pause catch-up');
      });
    }, delayMs);
    this.pauseTimersByChat.set(chatId, timer);
  }

  clearTimers(): void {
    for (const timer of this.pauseTimersByChat.values()) {
      clearTimeout(timer);
    }
    this.pauseTimersByChat.clear();
    this.pausedMessagesByChat.clear();
  }

  shutdown(): void {
    for (const chatId of this.configByExternalId.keys()) {
      this.bumpGeneration(chatId);
    }
    this.clearTimers();
    this.queuedBatchesByChat.clear();
    this.latestIncomingMessageIdByChat.clear();
    this.deps.debouncer.clearAll();
  }

  private async sendEscalationAlert(text: string): Promise<void> {
    try {
      if (this.deps.alertNotifier) {
        await this.deps.alertNotifier.notify(text);
        return;
      }
      await this.deps.channel.sendOwnerAlert(text);
    } catch (err) {
      this.deps.logger.warn({ err }, 'Failed to deliver owner escalation alert');
    }
  }

  private async handleIncoming(msg: IncomingMessage): Promise<void> {
    if (msg.isGroup) return;

    const cfg = this.configByExternalId.get(msg.chatId);
    if (!cfg || !cfg.enabled) return;

    const contact = await this.deps.repo.getContactByExternalId(msg.chatId);
    if (!contact) return;

    this.latestIncomingMessageIdByChat.set(msg.chatId, msg.messageId);

    await this.deps.repo.appendMessage({
      contactId: contact.id,
      role: 'user',
      content: formatIncomingContentForHistory(msg),
      mediaType: msg.mediaType ?? null,
      externalMessageId: msg.messageId,
      createdAt: msg.timestamp,
    });

    const active = await this.deps.control.isContactActive(contact);
    if (!active) {
      const globalPaused = await this.deps.control.isGlobalPaused();
      if (!globalPaused && contact.enabled && contact.pausedUntil && contact.pausedUntil > this.now()) {
        const queued = this.pausedMessagesByChat.get(msg.chatId) ?? [];
        const bounded = boundBatchMessages([...queued, msg]);
        this.pausedMessagesByChat.set(msg.chatId, bounded);

        if (!this.pauseTimersByChat.has(msg.chatId)) {
          this.schedulePauseExpiry(msg.chatId, contact.pausedUntil);
        }

        this.deps.logger.info(
          { chatId: msg.chatId, queuedCount: bounded.length, pausedUntil: contact.pausedUntil },
          'Kontak sedang di-pause, pesan disimpan untuk evaluasi catch-up setelah pause berakhir'
        );
      } else {
        this.deps.logger.info(
          { chatId: msg.chatId },
          'Kontak sedang di-pause, pesan disimpan tanpa auto-reply'
        );
      }
      return;
    }

    const liveMode = await this.deps.control.getLiveResponseMode();
    const timing = resolveResponseTiming({
      liveMode,
      contact: cfg,
      env: this.deps.env,
    });

    const undrainedPaused = this.drainPausedMessages(msg.chatId);
    for (const pausedMsg of undrainedPaused) {
      this.deps.debouncer.enqueue(pausedMsg, {
        debounceMs: timing.debounceMs,
        maxWaitMs: timing.debounceMaxWaitMs,
      });
    }

    this.deps.logger.info(
      { chatId: msg.chatId, name: contact.displayName, mode: timing.mode, text: msg.text.slice(0, 80) },
      'Pesan masuk di-buffer (menunggu selesai mengetik)'
    );

    this.deps.debouncer.enqueue(msg, {
      debounceMs: timing.debounceMs,
      maxWaitMs: timing.debounceMaxWaitMs,
    });
  }

  private handlePresence(event: PresenceEvent): void {
    if (!this.configByExternalId.has(event.chatId)) return;
    this.deps.debouncer.handlePresence(event);
  }

  private async handleMessageRevoked(event: MessageRevokedEvent): Promise<void> {
    const cfg = this.configByExternalId.get(event.chatId);
    if (!cfg || !cfg.enabled) return;

    const removedFromDebouncer = this.deps.debouncer.removeMessage(
      event.chatId,
      event.revokedMessageId
    );

    let removedFromPaused = false;
    const paused = this.pausedMessagesByChat.get(event.chatId);
    if (paused) {
      const nextPaused = paused.filter((m) => m.messageId !== event.revokedMessageId);
      if (nextPaused.length !== paused.length) {
        removedFromPaused = true;
        if (nextPaused.length === 0) {
          this.clearPauseState(event.chatId);
        } else {
          this.pausedMessagesByChat.set(event.chatId, nextPaused);
        }
      }
    }

    let removedFromQueued = false;
    const queued = this.queuedBatchesByChat.get(event.chatId);
    if (queued) {
      const nextQueued = queued.messages.filter((m) => m.messageId !== event.revokedMessageId);
      if (nextQueued.length !== queued.messages.length) {
        removedFromQueued = true;
        if (nextQueued.length === 0) {
          this.queuedBatchesByChat.delete(event.chatId);
        } else {
          queued.messages = nextQueued;
        }
      }
    }

    if (this.latestIncomingMessageIdByChat.get(event.chatId) === event.revokedMessageId) {
      this.latestIncomingMessageIdByChat.delete(event.chatId);
    }

    let removedFromDb = false;
    const contact = await this.deps.repo.getContactByExternalId(event.chatId);
    if (contact) {
      removedFromDb = await this.deps.repo.deleteMessageByExternalId(
        contact.id,
        event.revokedMessageId
      );
    }

    this.deps.logger.info(
      {
        chatId: event.chatId,
        removedFromDebouncer,
        removedFromPaused,
        removedFromQueued,
        removedFromDb,
      },
      'Pesan kontak ditarik (REVOKE), dibersihkan dari buffer dan riwayat'
    );
  }

  async executeOwnerCommand(rawText: string): Promise<string> {
    const parts = rawText.trim().split(/\s+/);
    const cmd = (parts[0] ?? '').toLowerCase();
    const reply = await this.deps.control.handleCommand(rawText);

    if (cmd === '!pause') {
      for (const chatId of this.configByExternalId.keys()) {
        this.bumpGeneration(chatId);
        this.deps.debouncer.cancel(chatId);
        this.queuedBatchesByChat.delete(chatId);
      }
      if (await this.deps.control.isGlobalPaused()) {
        this.clearTimers();
      } else {
        const allContacts = await this.deps.repo.listContacts();
        for (const c of allContacts) {
          if (
            c.enabled &&
            c.pausedUntil &&
            c.pausedUntil > this.now() &&
            this.configByExternalId.has(c.externalId)
          ) {
            this.schedulePauseExpiry(c.externalId, c.pausedUntil);
          }
        }
      }
    } else if (cmd === '!resume') {
      if (!parts[1] || parts[1].toLowerCase() === 'all') {
        this.clearTimers();
      } else {
        const allContacts = await this.deps.repo.listContacts();
        for (const c of allContacts) {
          if (!c.pausedUntil || c.pausedUntil <= this.now()) {
            this.clearPauseState(c.externalId);
          }
        }
      }
    } else if (cmd === '!profile') {
      const allContacts = await this.deps.repo.listContacts();
      for (const c of allContacts) {
        const existingCfg = this.configByExternalId.get(c.externalId);
        if (existingCfg) {
          this.configByExternalId.set(c.externalId, {
            ...existingCfg,
            languageStyle: c.languageStyle,
            closeness: c.closeness,
          });
        }
      }
    }

    return reply;
  }

  private async handleSelfMessage(event: SelfMessageEvent): Promise<void> {
    if (event.isNoteToSelf && event.text.trim().startsWith('!')) {
      const reply = await this.executeOwnerCommand(event.text);
      await this.deps.channel.sendOwnerAlert(reply);
      return;
    }

    const cfg = this.configByExternalId.get(event.chatId);
    if (!cfg) return;

    const contact = await this.deps.repo.getContactByExternalId(event.chatId);
    if (!contact) return;

    // Pemilik akun membalas manual dari HP: batalkan antrean bot, bersihkan catch-up lama & aktifkan auto-pause
    this.bumpGeneration(event.chatId);
    this.deps.debouncer.cancel(event.chatId);
    this.clearPauseState(event.chatId);
    this.queuedBatchesByChat.delete(event.chatId);

    await this.deps.repo.appendMessage({
      contactId: contact.id,
      role: 'owner_manual',
      content: event.text,
      mediaType: event.mediaType ?? null,
      externalMessageId: event.messageId,
    });

    const pauseMin = cfg.autoPauseMinutes ?? this.deps.env.AUTO_PAUSE_MINUTES;
    const pausedUntil = await this.deps.control.triggerManualTakeover(contact, pauseMin);
    if (!(await this.deps.control.isGlobalPaused())) {
      this.schedulePauseExpiry(event.chatId, pausedUntil);
    }

    this.deps.logger.info(
      { chatId: event.chatId, pauseMin, pausedUntil },
      'Balasan manual terdeteksi, auto-reply di-pause sementara'
    );
  }

  private async handleCall(event: CallEvent): Promise<void> {
    const cfg = this.configByExternalId.get(event.chatId);
    if (!cfg) return;

    const callLabel = event.isVideo ? 'video call' : 'telepon suara';
    await this.sendEscalationAlert(
      `📞 *${cfg.displayName}* lagi ${callLabel} kamu di WhatsApp! Segera cek HP ya.`
    );
  }

  private async handlePauseExpiry(chatId: string): Promise<void> {
    const cfg = this.configByExternalId.get(chatId);
    if (!cfg || !cfg.enabled) {
      this.clearPauseState(chatId);
      return;
    }

    if ((this.pausedMessagesByChat.get(chatId)?.length ?? 0) === 0) {
      this.pausedMessagesByChat.delete(chatId);
      return;
    }

    const contact = await this.deps.repo.getContactByExternalId(chatId);
    if (!contact || !contact.enabled) {
      this.clearPauseState(chatId);
      return;
    }

    if (await this.deps.control.isGlobalPaused()) {
      this.clearPauseState(chatId);
      return;
    }

    if (contact.pausedUntil && contact.pausedUntil > this.now()) {
      this.schedulePauseExpiry(chatId, contact.pausedUntil);
      return;
    }

    if (!(await this.deps.control.isContactActive(contact))) {
      return;
    }

    if (this.deps.debouncer.hasPending(chatId)) {
      this.pausedMessagesByChat.delete(chatId);
      this.deps.logger.info(
        { chatId },
        'Batch debouncer aktif saat pause berakhir, skip catch-up terpisah'
      );
      return;
    }

    const recent = await this.deps.repo.getRecentMessages(contact.id, 1);
    const latest = recent[recent.length - 1];
    if (!latest || latest.role !== 'user') {
      this.pausedMessagesByChat.delete(chatId);
      this.deps.logger.info(
        { chatId, latestRole: latest?.role },
        'Pesan terakhir bukan dari kontak, skip post-pause catch-up'
      );
      return;
    }

    if (this.deps.debouncer.hasPending(chatId)) {
      this.pausedMessagesByChat.delete(chatId);
      return;
    }

    const pendingMessages = this.pausedMessagesByChat.get(chatId) ?? [];
    this.pausedMessagesByChat.delete(chatId);
    if (pendingMessages.length === 0) return;

    this.deps.logger.info(
      { chatId, name: contact.displayName, messageCount: pendingMessages.length },
      'Masa pause berakhir tanpa balasan manual, menjalankan evaluasi catch-up'
    );

    await this.processBatch(chatId, pendingMessages, { isPostPauseCatchup: true });
  }

  async processBatch(
    chatId: string,
    batch: IncomingMessage[],
    options: ProcessBatchOptions = {}
  ): Promise<void> {
    if (batch.length === 0) return;

    if (this.activeProcessingChats.has(chatId)) {
      const existing = this.queuedBatchesByChat.get(chatId);
      if (existing) {
        existing.messages = boundBatchMessages([...existing.messages, ...batch]);
        existing.isPostPauseCatchup =
          existing.isPostPauseCatchup && options.isPostPauseCatchup ? true : undefined;
      } else {
        this.queuedBatchesByChat.set(chatId, {
          messages: boundBatchMessages([...batch]),
          isPostPauseCatchup: options.isPostPauseCatchup,
        });
      }
      return;
    }

    this.activeProcessingChats.add(chatId);
    try {
      let currentBatch = batch;
      let currentOptions = options;

      while (currentBatch.length > 0) {
        await this.executeBatch(chatId, currentBatch, currentOptions);
        const next = this.queuedBatchesByChat.get(chatId);
        if (!next || next.messages.length === 0) {
          break;
        }
        this.queuedBatchesByChat.delete(chatId);
        currentBatch = next.messages;
        currentOptions = next.isPostPauseCatchup ? { isPostPauseCatchup: true } : {};
      }
    } finally {
      this.activeProcessingChats.delete(chatId);
    }
  }

  private async executeBatch(
    chatId: string,
    batch: IncomingMessage[],
    options: ProcessBatchOptions = {}
  ): Promise<void> {
    if (batch.length === 0) return;

    const cfg = this.configByExternalId.get(chatId);
    if (!cfg) return;

    const contact = await this.deps.repo.getContactByExternalId(chatId);
    if (!contact) return;

    if (!(await this.deps.control.isContactActive(contact))) {
      return;
    }

    const viewOnceMessages = batch.filter((m) => m.viewOnceMedia !== undefined);
    if (viewOnceMessages.length > 0) {
      const labels = [
        ...new Set(viewOnceMessages.map((m) => formatViewOnceMediaLabel(m.viewOnceMedia!))),
      ].join(', ');
      const summary = batch.map((m) => `- ${m.text}`).join('\n');
      this.deps.logger.info(
        {
          chatId,
          contactId: contact.id,
          viewOnceKinds: viewOnceMessages.map((m) => m.viewOnceMedia),
          messageCount: batch.length,
        },
        'Media sekali lihat terdeteksi, eskalasi ke pemilik tanpa auto-reply'
      );
      await this.sendEscalationAlert(
        `👁️ *Media Sekali Lihat dari ${contact.displayName}*\n${contact.displayName} mengirim ${labels}. Cek langsung di HP ya (tidak bisa dibuka dari linked device).\n\nPesan terakhir:\n${summary}`
      );
      return;
    }

    const myGeneration = this.getGeneration(chatId);
    const isCancelled = (): boolean => this.getGeneration(chatId) !== myGeneration;
    const abortController = new AbortController();
    this.activeAbortByChat.set(chatId, abortController);

    try {
      const [personaText, styleSamples, memories, recentHistory] = await Promise.all([
        this.loadPersonaText(),
        this.loadStyleSamples(cfg.styleSampleFile),
        this.deps.repo.getMemories(contact.id),
        this.deps.repo.getRecentMessages(contact.id, this.deps.env.HISTORY_LIMIT),
      ]);

      if (isCancelled() || !(await this.deps.control.isContactActive(contact))) {
        return;
      }

      const decision = await this.deps.ai.generateReply({
        personaText,
        contact,
        styleSamples,
        memories: memories.map((m) => m.fact),
        recentHistory,
        currentBatch: batch,
        isPostPauseCatchup: options.isPostPauseCatchup,
        signal: abortController.signal,
      });

      if (isCancelled() || !(await this.deps.control.isContactActive(contact))) {
        return;
      }

      if (decision.newMemories.length > 0) {
        await this.deps.repo.addMemories(contact.id, decision.newMemories, 'auto');
      }

      if (decision.providerFailure) {
        const nowMs = this.now();
        const cooldownMs =
          this.deps.aiFailureAlertCooldownMs ?? DEFAULT_AI_FAILURE_ALERT_COOLDOWN_MS;
        if (
          this.lastAiFailureAlertAt !== undefined &&
          nowMs - this.lastAiFailureAlertAt < cooldownMs
        ) {
          this.deps.logger.warn(
            {
              chatId,
              failureKind: decision.providerFailure.kind,
              cooldownMs,
            },
            'AI quota/outage owner alert suppressed by cooldown'
          );
          return;
        }

        this.lastAiFailureAlertAt = nowMs;
        const title =
          decision.providerFailure.kind === 'quota_exhausted'
            ? '🚨 *AI Quota Habis (Gemini)*'
            : '🚨 *AI Gangguan / Semua Model Gagal*';
        const statusLine =
          decision.providerFailure.statusCode !== undefined
            ? `\nStatus: ${decision.providerFailure.statusCode}`
            : '';
        await this.sendEscalationAlert(
          `${title}\n${decision.providerFailure.summary}${statusLine}\nKontak terdampak: ${contact.displayName}\n\nAlert berikutnya ditahan selama 60 menit agar tidak spam.`
        );
        return;
      }

      if (decision.action === 'ignore') {
        this.deps.logger.info(
          {
            chatId,
            contactId: contact.id,
            isPostPauseCatchup: Boolean(options.isPostPauseCatchup),
            messageCount: batch.length,
          },
          'AI memutuskan tidak perlu membalas pesan (action: ignore)'
        );
        return;
      }

      if (decision.action === 'escalate') {
        const summary = batch.map((m) => `- ${m.text}`).join('\n');
        await this.sendEscalationAlert(
          `⚠️ *Eskalasi dari ${contact.displayName}*\nAlasan: ${decision.escalationReason ?? 'Butuh perhatian pemilik akun'}\n\nPesan terakhir:\n${summary}`
        );
        return;
      }

      const liveMode = await this.deps.control.getLiveResponseMode();
      const timing = resolveResponseTiming({
        liveMode,
        contact: cfg,
        env: this.deps.env,
      });

      const replyToMessageIds = resolveBatchReplyToMessageIds(batch, decision);

      const result = await this.deps.humanSender.send({
        channel: this.deps.channel,
        chatId,
        incomingMessageIds: batch.map((m) => m.messageId),
        bubbles: decision.bubbles,
        replyToMessageIds,
        resolveQuotedMessageId: (bubbleIndex, initialQuotedMessageId) => {
          if (initialQuotedMessageId) {
            return initialQuotedMessageId;
          }
          const latestId = this.latestIncomingMessageIdByChat.get(chatId);
          if (!latestId) {
            return undefined;
          }
          if (batch.length === 1) {
            return bubbleIndex === 0 && latestId !== batch[0]!.messageId
              ? batch[0]!.messageId
              : undefined;
          }
          return bubbleIndex === 0 && latestId !== batch[batch.length - 1]!.messageId
            ? batch[batch.length - 1]!.messageId
            : undefined;
        },
        timing: {
          minDelayMs: timing.replyDelayMinMs,
          maxDelayMs: timing.replyDelayMaxMs,
          typingMsPerChar: timing.typingMsPerChar,
        },
        isCancelled,
      });

      const batchTextById = new Map(batch.map((m) => [m.messageId, m.text]));
      const sentRecords =
        result.sentRecords ?? result.sentBubbles.map((text) => ({ text, quotedMessageId: undefined, messageId: undefined }));

      for (const record of sentRecords) {
        const quotedText = record.quotedMessageId ? batchTextById.get(record.quotedMessageId) : undefined;
        await this.deps.repo.appendMessage({
          contactId: contact.id,
          role: 'assistant',
          content: formatOutgoingContentForHistory(record.text, quotedText),
          externalMessageId: record.messageId ?? null,
        });
      }

      if (!result.cancelled && decision.action === 'reply_and_escalate') {
        await this.sendEscalationAlert(
          `🔔 *Info dari ${contact.displayName}* (bot sudah balas singkat)\nAlasan: ${decision.escalationReason ?? 'Perlu dicek pemilik akun'}\nBalasan bot: ${result.sentBubbles.join(' | ')}`
        );
      }
    } finally {
      if (this.activeAbortByChat.get(chatId) === abortController) {
        this.activeAbortByChat.delete(chatId);
      }
    }
  }

  private async loadPersonaText(): Promise<string> {
    try {
      return await readFile(this.deps.env.PERSONA_PATH, 'utf-8');
    } catch {
      return 'Kamu adalah pemilik akun WhatsApp ini. Balas dengan bahasa Indonesia santai, singkat, dan natural.';
    }
  }

  private async loadStyleSamples(fileName?: string): Promise<StyleSampleData | undefined> {
    if (!fileName) return undefined;
    if (fileName.includes('/') || fileName.includes('\\') || fileName.includes('..')) {
      return undefined;
    }

    const baseDir = resolve(this.deps.env.STYLE_SAMPLES_DIR);
    const targetPath = resolve(baseDir, fileName);
    if (!targetPath.startsWith(baseDir + sep)) {
      return undefined;
    }

    try {
      const raw = await readFile(targetPath, 'utf-8');
      const parsed = styleSampleDataSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        return undefined;
      }
      return parsed.data;
    } catch {
      return undefined;
    }
  }
}
