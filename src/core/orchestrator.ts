import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Logger } from 'pino';
import type { AIProvider } from '../ai/types.js';
import type {
  CallEvent,
  ChannelAdapter,
  IncomingMessage,
  PresenceEvent,
  SelfMessageEvent,
} from '../channels/types.js';
import type { ContactConfig } from '../config/contacts.js';
import type { Env } from '../config/env.js';
import type { BotRepository } from '../db/repository.js';
import type { StyleSampleData } from '../importers/whatsapp-export.js';
import { ControlService } from './control.js';
import { MessageDebouncer } from './debouncer.js';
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
}

export class BotOrchestrator {
  private readonly configByExternalId = new Map<string, ContactConfig>();
  private readonly generationByChat = new Map<string, number>();

  constructor(private readonly deps: OrchestratorDeps) {
    for (const cfg of deps.contactConfigs) {
      this.configByExternalId.set(cfg.externalId, cfg);
    }
  }

  register(): void {
    this.deps.channel.setHandlers({
      onIncomingMessage: (msg) => this.handleIncoming(msg),
      onPresence: (event) => this.handlePresence(event),
      onSelfMessage: (event) => this.handleSelfMessage(event),
      onCall: (event) => this.handleCall(event),
    });
  }

  private bumpGeneration(chatId: string): number {
    const next = (this.generationByChat.get(chatId) ?? 0) + 1;
    this.generationByChat.set(chatId, next);
    return next;
  }

  private getGeneration(chatId: string): number {
    return this.generationByChat.get(chatId) ?? 0;
  }

  private async handleIncoming(msg: IncomingMessage): Promise<void> {
    if (msg.isGroup) return;

    const cfg = this.configByExternalId.get(msg.chatId);
    if (!cfg || !cfg.enabled) return;

    const contact = await this.deps.repo.getContactByExternalId(msg.chatId);
    if (!contact) return;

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
      this.deps.logger.info({ chatId: msg.chatId }, 'Kontak sedang di-pause, pesan disimpan tanpa auto-reply');
      return;
    }

    const liveMode = await this.deps.control.getLiveResponseMode();
    const timing = resolveResponseTiming({
      liveMode,
      contact: cfg,
      env: this.deps.env,
    });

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

  private async handleSelfMessage(event: SelfMessageEvent): Promise<void> {
    if (event.isNoteToSelf && event.text.trim().startsWith('!')) {
      const reply = await this.deps.control.handleCommand(event.text);
      if (event.text.trim().toLowerCase().startsWith('!pause')) {
        for (const chatId of this.configByExternalId.keys()) {
          this.bumpGeneration(chatId);
          this.deps.debouncer.cancel(chatId);
        }
      }
      await this.deps.channel.sendOwnerAlert(reply);
      return;
    }

    const cfg = this.configByExternalId.get(event.chatId);
    if (!cfg) return;

    const contact = await this.deps.repo.getContactByExternalId(event.chatId);
    if (!contact) return;

    // Pemilik akun membalas manual dari HP: batalkan antrean bot & aktifkan auto-pause
    this.bumpGeneration(event.chatId);
    this.deps.debouncer.cancel(event.chatId);

    await this.deps.repo.appendMessage({
      contactId: contact.id,
      role: 'owner_manual',
      content: event.text,
      externalMessageId: event.messageId,
    });

    const pauseMin = cfg.autoPauseMinutes ?? this.deps.env.AUTO_PAUSE_MINUTES;
    await this.deps.control.triggerManualTakeover(contact, pauseMin);

    this.deps.logger.info(
      { chatId: event.chatId, pauseMin },
      'Balasan manual terdeteksi, auto-reply di-pause sementara'
    );
  }

  private async handleCall(event: CallEvent): Promise<void> {
    const cfg = this.configByExternalId.get(event.chatId);
    if (!cfg) return;

    const callLabel = event.isVideo ? 'video call' : 'telepon suara';
    await this.deps.channel.sendOwnerAlert(
      `📞 *${cfg.displayName}* lagi ${callLabel} kamu di WhatsApp! Segera cek HP ya.`
    );
  }

  async processBatch(chatId: string, batch: IncomingMessage[]): Promise<void> {
    if (batch.length === 0) return;

    const cfg = this.configByExternalId.get(chatId);
    if (!cfg) return;

    const contact = await this.deps.repo.getContactByExternalId(chatId);
    if (!contact) return;

    if (!(await this.deps.control.isContactActive(contact))) {
      return;
    }

    const myGeneration = this.getGeneration(chatId);
    const isCancelled = (): boolean => this.getGeneration(chatId) !== myGeneration;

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
    });

    if (decision.newMemories.length > 0) {
      await this.deps.repo.addMemories(contact.id, decision.newMemories, 'auto');
    }

    if (isCancelled() || !(await this.deps.control.isContactActive(contact))) {
      return;
    }

    if (decision.action === 'escalate') {
      const summary = batch.map((m) => `- ${m.text}`).join('\n');
      await this.deps.channel.sendOwnerAlert(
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

    const replyToMessageIds = decision.replyTo?.map((index) => {
      if (index === null || index < 1 || index > batch.length) {
        return undefined;
      }
      return batch[index - 1]?.messageId;
    });

    const result = await this.deps.humanSender.send({
      channel: this.deps.channel,
      chatId,
      incomingMessageIds: batch.map((m) => m.messageId),
      bubbles: decision.bubbles,
      replyToMessageIds,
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
      await this.deps.channel.sendOwnerAlert(
        `🔔 *Info dari ${contact.displayName}* (bot sudah balas singkat)\nAlasan: ${decision.escalationReason ?? 'Perlu dicek pemilik akun'}\nBalasan bot: ${result.sentBubbles.join(' | ')}`
      );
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
    try {
      const raw = await readFile(join(this.deps.env.STYLE_SAMPLES_DIR, fileName), 'utf-8');
      return JSON.parse(raw) as StyleSampleData;
    } catch {
      return undefined;
    }
  }
}
