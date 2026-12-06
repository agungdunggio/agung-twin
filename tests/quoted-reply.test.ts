import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildReplyPrompt } from '../src/ai/prompt-builder.js';
import { replyDecisionSchema, type AIProvider, type ReplyDecision } from '../src/ai/types.js';
import type { ChannelAdapter, ChannelHandlers, IncomingMessage } from '../src/channels/types.js';
import { WhatsAppAdapter } from '../src/channels/whatsapp/client.js';
import { extractQuotedFromWAMessage, extractWhatsAppContent } from '../src/channels/whatsapp/media.js';
import { loadEnv } from '../src/config/env.js';
import { ControlService } from '../src/core/control.js';
import { MessageDebouncer } from '../src/core/debouncer.js';
import { HumanReplySender } from '../src/core/human-sender.js';
import { BotOrchestrator } from '../src/core/orchestrator.js';
import { createDatabase, type DatabaseHandle } from '../src/db/index.js';
import { BotRepository } from '../src/db/repository.js';

const mockSocketSendMessage = vi.fn();
const mockSocketEvHandlers = new Map<string, (payload: unknown) => unknown>();

vi.mock('@whiskeysockets/baileys', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@whiskeysockets/baileys')>();
  return {
    ...actual,
    fetchLatestBaileysVersion: vi.fn(async () => ({ version: [2, 3000, 1] })),
    useMultiFileAuthState: vi.fn(async () => ({
      state: { creds: {}, keys: {} },
      saveCreds: vi.fn(),
    })),
    makeWASocket: vi.fn(() => ({
      user: { id: '6289990000000:1@s.whatsapp.net' },
      ev: {
        on: (event: string, cb: (payload: unknown) => unknown) => {
          mockSocketEvHandlers.set(event, cb);
        },
      },
      sendMessage: mockSocketSendMessage,
      readMessages: vi.fn(),
      sendPresenceUpdate: vi.fn(),
      presenceSubscribe: vi.fn(),
      end: vi.fn(),
    })),
  };
});

describe('Quoted replies (media extraction, PromptBuilder, AI schema, WA client, orchestrator)', () => {
  beforeEach(() => {
    mockSocketSendMessage.mockReset();
    mockSocketEvHandlers.clear();
  });

  it('extracts quoted text, media placeholders, and ephemeral wrappers from WAMessage', async () => {
    const logger = pino({ level: 'silent' });
    const fakeSock = {} as WASocket;

    const textReplyMsg = {
      key: { id: 'm2', remoteJid: '6280000000000@s.whatsapp.net', fromMe: false },
      message: {
        extendedTextMessage: {
          text: 'iya yang itu maksudku',
          contextInfo: {
            stanzaId: 'm1',
            participant: '6289990000000@s.whatsapp.net',
            quotedMessage: {
              conversation: 'yang warna biru ya?',
            },
          },
        },
      },
    } as unknown as WAMessage;

    const extracted = await extractWhatsAppContent(textReplyMsg, fakeSock, logger);
    expect(extracted.text).toBe('iya yang itu maksudku');
    expect(extracted.quoted).toEqual({
      stanzaId: 'm1',
      participant: '6289990000000@s.whatsapp.net',
      text: 'yang warna biru ya?',
    });

    const ephemeralQuotedImage = {
      key: { id: 'm3', remoteJid: '6280000000000@s.whatsapp.net', fromMe: false },
      message: {
        ephemeralMessage: {
          message: {
            extendedTextMessage: {
              text: 'bagus ga?',
              contextInfo: {
                stanzaId: 'm0',
                quotedMessage: {
                  imageMessage: {},
                },
              },
            },
          },
        },
      },
    } as unknown as WAMessage;

    expect(extractQuotedFromWAMessage(ephemeralQuotedImage)).toEqual({
      stanzaId: 'm0',
      participant: undefined,
      text: '[foto]',
    });

    const plainMsg = {
      key: { id: 'm4', remoteJid: '6280000000000@s.whatsapp.net', fromMe: false },
      message: { conversation: 'halo' },
    } as unknown as WAMessage;
    expect(extractQuotedFromWAMessage(plainMsg)).toBeUndefined();
  });

  it('renders 1-based batch numbering and incoming quoted context in PromptBuilder', () => {
    const { systemInstruction, userText } = buildReplyPrompt({
      personaText: 'Persona test',
      contact: {
        id: 'target-1',
        channel: 'whatsapp',
        externalId: '6280000000000@s.whatsapp.net',
        displayName: 'Budi',
        relationship: 'teman',
        styleNotes: '',
        languageStyle: 'auto',
        closeness: 'normal',
        enabled: true,
        pausedUntil: null,
        createdAt: 1,
        updatedAt: 1,
      },
      memories: [],
      recentHistory: [],
      currentBatch: [
        {
          channel: 'whatsapp',
          chatId: '6280000000000@s.whatsapp.net',
          messageId: 'm1',
          text: 'jadi ketemu jam 7?',
          quoted: { messageId: 'prev-1', text: 'nanti malam kosong ga?', sender: 'self' },
          timestamp: 1000,
          isGroup: false,
        },
        {
          channel: 'whatsapp',
          chatId: '6280000000000@s.whatsapp.net',
          messageId: 'm2',
          text: 'sekalian bawa laptop',
          timestamp: 2000,
          isGroup: false,
        },
      ],
    });

    expect(systemInstruction).toContain('"replyTo"');
    expect(userText).toContain('[1] Budi: [membalas pesan Pemilik: "nanti malam kosong ga?"] jadi ketemu jam 7?');
    expect(userText).toContain('[2] Budi: sekalian bawa laptop');
  });

  it('normalizes replyTo indexes and preserves alignment when empty bubbles are filtered', () => {
    const parsed = replyDecisionSchema.parse({
      action: 'reply',
      bubbles: ['  ', 'gas jam 7', 'aku bawa charger juga'],
      replyTo: [1, 2, -5],
      newMemories: [],
    });

    expect(parsed.bubbles).toEqual(['gas jam 7', 'aku bawa charger juga']);
    expect(parsed.replyTo).toEqual([2, null]);

    const omitted = replyDecisionSchema.parse({
      action: 'reply',
      bubbles: ['oke'],
      replyTo: null,
      newMemories: [],
    });
    expect(omitted.replyTo).toBeUndefined();
  });

  it('caches bounded raw WAMessages in WhatsAppAdapter and sends { quoted }', async () => {
    const tmpAuthDir = mkdtempSync(join(tmpdir(), 'agung-twin-wa-test-'));
    try {
      const adapter = new WhatsAppAdapter({
        authDir: tmpAuthDir,
        watchJids: ['6280000000000@s.whatsapp.net'],
        logger: pino({ level: 'silent' }),
        maxRawMessageCache: 2,
      });

      const received: IncomingMessage[] = [];
      adapter.setHandlers({
        onIncomingMessage: (msg) => {
          received.push(msg);
        },
      });

      await adapter.start();
      const connUpdate = mockSocketEvHandlers.get('connection.update');
      await connUpdate?.({ connection: 'open' });

      const upsert = mockSocketEvHandlers.get('messages.upsert');
      const mkMsg = (id: string, text: string, quoteText?: string): WAMessage =>
        ({
          key: { id, remoteJid: '6280000000000@s.whatsapp.net', fromMe: false },
          message: quoteText
            ? {
                extendedTextMessage: {
                  text,
                  contextInfo: {
                    stanzaId: 'prev',
                    participant: '6289990000000@s.whatsapp.net',
                    quotedMessage: { conversation: quoteText },
                  },
                },
              }
            : { conversation: text },
          messageTimestamp: 1700000000,
        }) as unknown as WAMessage;

      const raw1 = mkMsg('id-1', 'satu');
      const raw2 = mkMsg('id-2', 'dua', 'pertanyaan pemilik');
      const raw3 = mkMsg('id-3', 'tiga');

      await upsert?.({ type: 'notify', messages: [raw1, raw2, raw3] });

      expect(received).toHaveLength(3);
      expect(received[1]?.quoted).toEqual({
        messageId: 'prev',
        text: 'pertanyaan pemilik',
        sender: 'self',
      });

      mockSocketSendMessage.mockResolvedValue({ key: { id: 'sent-1' } });
      // id-2 is still in cache (limit=2, holds id-2 and id-3)
      await adapter.sendText('6280000000000@s.whatsapp.net', 'balas dua', {
        quotedMessageId: 'id-2',
      });
      expect(mockSocketSendMessage).toHaveBeenLastCalledWith(
        '6280000000000@s.whatsapp.net',
        { text: 'balas dua' },
        { quoted: raw2 }
      );

      // id-1 was evicted when id-3 arrived, so it falls back to normal send without throwing
      await adapter.sendText('6280000000000@s.whatsapp.net', 'balas satu', {
        quotedMessageId: 'id-1',
      });
      expect(mockSocketSendMessage).toHaveBeenLastCalledWith('6280000000000@s.whatsapp.net', {
        text: 'balas satu',
      });
    } finally {
      rmSync(tmpAuthDir, { recursive: true, force: true });
    }
  });

  describe('BotOrchestrator integration (quoted replies + live !mode)', () => {
    let dbHandle: DatabaseHandle;
    let repo: BotRepository;

    beforeEach(async () => {
      dbHandle = await createDatabase('file::memory:');
      repo = new BotRepository(dbHandle.db);
      await repo.upsertContact({
        id: 'target-1',
        channel: 'whatsapp',
        externalId: '6280000000000@s.whatsapp.net',
        displayName: 'Budi',
        relationship: 'teman',
        styleNotes: '',
        languageStyle: 'auto',
        closeness: 'normal',
        enabled: true,
      });
    });

    afterEach(() => {
      dbHandle.close();
    });

    it('persists incoming & outgoing quote context and forwards replyTo to channel.sendText', async () => {
      const env = loadEnv({ requireAiKey: false });
      const sentCalls: Array<{ text: string; quotedMessageId?: string }> = [];
      let handlers: ChannelHandlers = {};

      const channel: ChannelAdapter = {
        name: 'whatsapp',
        start: async () => undefined,
        stop: async () => undefined,
        markAsRead: async () => undefined,
        setTyping: async () => undefined,
        sendText: async (_chatId, text, options) => {
          sentCalls.push({ text, quotedMessageId: options?.quotedMessageId });
          return `out-${sentCalls.length}`;
        },
        sendOwnerAlert: async () => undefined,
        setHandlers: (h) => {
          handlers = h;
        },
      };

      const ai: AIProvider = {
        generateReply: async (): Promise<ReplyDecision> => ({
          action: 'reply',
          bubbles: ['oke yg ke-2 ya', 'siap'],
          replyTo: [2, null],
          newMemories: [],
        }),
      };

      const control = new ControlService(repo, 30, 'normal');
      const enqueueSpy = vi.fn();
      const debouncer = {
        enqueue: enqueueSpy,
        handlePresence: vi.fn(),
        cancel: vi.fn(),
      } as unknown as MessageDebouncer;

      const humanSender = new HumanReplySender({
        random: () => 0.5,
        sleep: async () => undefined,
      });

      const orchestrator = new BotOrchestrator({
        env,
        logger: pino({ level: 'silent' }),
        repo,
        channel,
        ai,
        control,
        debouncer,
        humanSender,
        contactConfigs: [
          {
            id: 'target-1',
            channel: 'whatsapp',
            externalId: '6280000000000@s.whatsapp.net',
            displayName: 'Budi',
            relationship: 'teman',
            styleNotes: '',
            languageStyle: 'auto',
            closeness: 'normal',
            enabled: true,
          },
        ],
      });
      orchestrator.register();

      // Switch live mode to fast via !mode fast
      await handlers.onSelfMessage?.({
        channel: 'whatsapp',
        chatId: '6289990000000@s.whatsapp.net',
        messageId: 'self-1',
        text: '!mode fast',
        isNoteToSelf: true,
      });

      const msg1: IncomingMessage = {
        channel: 'whatsapp',
        chatId: '6280000000000@s.whatsapp.net',
        messageId: 'in-1',
        text: 'besok jadi kan?',
        quoted: { messageId: 'old-1', text: 'rencana kita', sender: 'self' },
        timestamp: 1000,
        isGroup: false,
      };
      const msg2: IncomingMessage = {
        channel: 'whatsapp',
        chatId: '6280000000000@s.whatsapp.net',
        messageId: 'in-2',
        text: 'jam 7 malam',
        timestamp: 2000,
        isGroup: false,
      };

      await handlers.onIncomingMessage?.(msg1);
      expect(enqueueSpy).toHaveBeenCalledWith(msg1, { debounceMs: 3_500, maxWaitMs: 15_000 });

      await handlers.onIncomingMessage?.(msg2);
      await orchestrator.processBatch('6280000000000@s.whatsapp.net', [msg1, msg2]);

      expect(sentCalls).toEqual([
        { text: 'oke yg ke-2 ya', quotedMessageId: 'in-2' },
        { text: 'siap', quotedMessageId: undefined },
      ]);

      const history = await repo.getRecentMessages('target-1', 10);
      expect(history.map((h) => h.content)).toEqual([
        '[membalas pesan Pemilik: "rencana kita"] besok jadi kan?',
        'jam 7 malam',
        '[membalas: "jam 7 malam"] oke yg ke-2 ya',
        'siap',
      ]);
    });

    it('suppresses quotedMessageId and [membalas: ...] prefix for single-message batches even if AI returns replyTo: [1]', async () => {
      const env = loadEnv({ requireAiKey: false });
      const sentCalls: Array<{ text: string; quotedMessageId?: string }> = [];

      const channel: ChannelAdapter = {
        name: 'whatsapp',
        start: async () => undefined,
        stop: async () => undefined,
        markAsRead: async () => undefined,
        setTyping: async () => undefined,
        sendText: async (_chatId, text, options) => {
          sentCalls.push({ text, quotedMessageId: options?.quotedMessageId });
          return `out-${sentCalls.length}`;
        },
        sendOwnerAlert: async () => undefined,
        setHandlers: () => undefined,
      };

      const ai: AIProvider = {
        generateReply: async (): Promise<ReplyDecision> => ({
          action: 'reply',
          bubbles: ['udah barusan'],
          replyTo: [1],
          newMemories: [],
        }),
      };

      const control = new ControlService(repo, 30, 'normal');
      const debouncer = {
        enqueue: vi.fn(),
        handlePresence: vi.fn(),
        cancel: vi.fn(),
      } as unknown as MessageDebouncer;

      const humanSender = new HumanReplySender({
        random: () => 0.5,
        sleep: async () => undefined,
      });

      const orchestrator = new BotOrchestrator({
        env,
        logger: pino({ level: 'silent' }),
        repo,
        channel,
        ai,
        control,
        debouncer,
        humanSender,
        contactConfigs: [
          {
            id: 'target-1',
            channel: 'whatsapp',
            externalId: '6280000000000@s.whatsapp.net',
            displayName: 'Budi',
            relationship: 'teman',
            styleNotes: '',
            languageStyle: 'auto',
            closeness: 'normal',
            enabled: true,
          },
        ],
      });

      const msg1: IncomingMessage = {
        channel: 'whatsapp',
        chatId: '6280000000000@s.whatsapp.net',
        messageId: 'in-1',
        text: 'udah makan?',
        timestamp: 1000,
        isGroup: false,
      };

      await orchestrator.processBatch('6280000000000@s.whatsapp.net', [msg1]);

      expect(sentCalls).toEqual([{ text: 'udah barusan', quotedMessageId: undefined }]);

      const history = await repo.getRecentMessages('target-1', 10);
      expect(history.map((h) => h.content)).toEqual(['udah barusan']);
    });

    it('auto-quotes a single-message batch if a newer incoming message arrives before sending', async () => {
      const env = loadEnv({ requireAiKey: false });
      const sentCalls: Array<{ text: string; quotedMessageId?: string }> = [];
      let handlers: ChannelHandlers = {};

      const channel: ChannelAdapter = {
        name: 'whatsapp',
        start: async () => undefined,
        stop: async () => undefined,
        markAsRead: async () => undefined,
        setTyping: async () => undefined,
        sendText: async (_chatId, text, options) => {
          sentCalls.push({ text, quotedMessageId: options?.quotedMessageId });
          return `out-${sentCalls.length}`;
        },
        sendOwnerAlert: async () => undefined,
        setHandlers: (h) => {
          handlers = h;
        },
      };

      const ai: AIProvider = {
        generateReply: async (): Promise<ReplyDecision> => {
          await handlers.onIncomingMessage?.({
            channel: 'whatsapp',
            chatId: '6280000000000@s.whatsapp.net',
            messageId: 'in-2',
            text: 'lg dmn?',
            timestamp: 2000,
            isGroup: false,
          });
          return {
            action: 'reply',
            bubbles: ['udah barusan'],
            replyTo: [null],
            newMemories: [],
          };
        },
      };

      const control = new ControlService(repo, 30, 'normal');
      const debouncer = {
        enqueue: vi.fn(),
        handlePresence: vi.fn(),
        cancel: vi.fn(),
      } as unknown as MessageDebouncer;
      const humanSender = new HumanReplySender({
        random: () => 0.5,
        sleep: async () => undefined,
      });

      const orchestrator = new BotOrchestrator({
        env,
        logger: pino({ level: 'silent' }),
        repo,
        channel,
        ai,
        control,
        debouncer,
        humanSender,
        contactConfigs: [
          {
            id: 'target-1',
            channel: 'whatsapp',
            externalId: '6280000000000@s.whatsapp.net',
            displayName: 'Budi',
            relationship: 'teman',
            styleNotes: '',
            languageStyle: 'auto',
            closeness: 'normal',
            enabled: true,
          },
        ],
      });
      orchestrator.register();

      const msg1: IncomingMessage = {
        channel: 'whatsapp',
        chatId: '6280000000000@s.whatsapp.net',
        messageId: 'in-1',
        text: 'udah makan?',
        timestamp: 1000,
        isGroup: false,
      };

      await handlers.onIncomingMessage?.(msg1);
      await orchestrator.processBatch('6280000000000@s.whatsapp.net', [msg1]);

      expect(sentCalls).toEqual([{ text: 'udah barusan', quotedMessageId: 'in-1' }]);
    });

    it('serializes per-chat processBatch calls and coalesces overlapping batches in order', async () => {
      const env = loadEnv({ requireAiKey: false });
      const sentCalls: Array<{ text: string; quotedMessageId?: string }> = [];
      const seenBatches: string[][] = [];

      let releaseFirstAi!: () => void;
      const firstAiGate = new Promise<void>((resolve) => {
        releaseFirstAi = resolve;
      });
      let callCount = 0;

      const channel: ChannelAdapter = {
        name: 'whatsapp',
        start: async () => undefined,
        stop: async () => undefined,
        markAsRead: async () => undefined,
        setTyping: async () => undefined,
        sendText: async (_chatId, text, options) => {
          sentCalls.push({ text, quotedMessageId: options?.quotedMessageId });
          return `out-${sentCalls.length}`;
        },
        sendOwnerAlert: async () => undefined,
        setHandlers: () => undefined,
      };

      const ai: AIProvider = {
        generateReply: async (input): Promise<ReplyDecision> => {
          callCount += 1;
          seenBatches.push(input.currentBatch.map((m) => m.messageId));
          if (callCount === 1) {
            await firstAiGate;
            return { action: 'reply', bubbles: ['balas 1'], replyTo: [null], newMemories: [] };
          }
          return {
            action: 'reply',
            bubbles: ['balas 2', 'balas 3'],
            replyTo: [1, 2],
            newMemories: [],
          };
        },
      };

      const control = new ControlService(repo, 30, 'normal');
      const debouncer = {
        enqueue: vi.fn(),
        handlePresence: vi.fn(),
        cancel: vi.fn(),
      } as unknown as MessageDebouncer;
      const humanSender = new HumanReplySender({
        random: () => 0.5,
        sleep: async () => undefined,
      });

      const orchestrator = new BotOrchestrator({
        env,
        logger: pino({ level: 'silent' }),
        repo,
        channel,
        ai,
        control,
        debouncer,
        humanSender,
        contactConfigs: [
          {
            id: 'target-1',
            channel: 'whatsapp',
            externalId: '6280000000000@s.whatsapp.net',
            displayName: 'Budi',
            relationship: 'teman',
            styleNotes: '',
            languageStyle: 'auto',
            closeness: 'normal',
            enabled: true,
          },
        ],
      });

      const m1: IncomingMessage = {
        channel: 'whatsapp',
        chatId: '6280000000000@s.whatsapp.net',
        messageId: 'm1',
        text: 'satu',
        timestamp: 1000,
        isGroup: false,
      };
      const m2: IncomingMessage = {
        channel: 'whatsapp',
        chatId: '6280000000000@s.whatsapp.net',
        messageId: 'm2',
        text: 'dua',
        timestamp: 2000,
        isGroup: false,
      };
      const m3: IncomingMessage = {
        channel: 'whatsapp',
        chatId: '6280000000000@s.whatsapp.net',
        messageId: 'm3',
        text: 'tiga',
        timestamp: 3000,
        isGroup: false,
      };

      const p1 = orchestrator.processBatch('6280000000000@s.whatsapp.net', [m1]);
      await vi.waitFor(() => expect(callCount).toBe(1));

      // Concurrent batches flushed while p1 is still in flight
      const p2 = orchestrator.processBatch('6280000000000@s.whatsapp.net', [m2]);
      const p3 = orchestrator.processBatch('6280000000000@s.whatsapp.net', [m3]);
      await Promise.all([p2, p3]);
      expect(callCount).toBe(1);

      releaseFirstAi();
      await p1;

      expect(seenBatches).toEqual([['m1'], ['m2', 'm3']]);
      expect(sentCalls).toEqual([
        { text: 'balas 1', quotedMessageId: undefined },
        { text: 'balas 2', quotedMessageId: 'm2' },
        { text: 'balas 3', quotedMessageId: 'm3' },
      ]);
    });

    it('clears queued batches when owner replies manually during active processing', async () => {
      const env = loadEnv({ requireAiKey: false });
      const sentCalls: Array<{ text: string; quotedMessageId?: string }> = [];
      let handlers: ChannelHandlers = {};

      let releaseFirstAi!: () => void;
      const firstAiGate = new Promise<void>((resolve) => {
        releaseFirstAi = resolve;
      });
      let aiCallCount = 0;

      const channel: ChannelAdapter = {
        name: 'whatsapp',
        start: async () => undefined,
        stop: async () => undefined,
        markAsRead: async () => undefined,
        setTyping: async () => undefined,
        sendText: async (_chatId, text, options) => {
          sentCalls.push({ text, quotedMessageId: options?.quotedMessageId });
          return `out-${sentCalls.length}`;
        },
        sendOwnerAlert: async () => undefined,
        setHandlers: (h) => {
          handlers = h;
        },
      };

      const ai: AIProvider = {
        generateReply: async (): Promise<ReplyDecision> => {
          aiCallCount += 1;
          await firstAiGate;
          return { action: 'reply', bubbles: ['should be cancelled'], newMemories: [] };
        },
      };

      const control = new ControlService(repo, 30, 'normal');
      const debouncer = {
        enqueue: vi.fn(),
        handlePresence: vi.fn(),
        cancel: vi.fn(),
      } as unknown as MessageDebouncer;
      const humanSender = new HumanReplySender({
        random: () => 0.5,
        sleep: async () => undefined,
      });

      const orchestrator = new BotOrchestrator({
        env,
        logger: pino({ level: 'silent' }),
        repo,
        channel,
        ai,
        control,
        debouncer,
        humanSender,
        contactConfigs: [
          {
            id: 'target-1',
            channel: 'whatsapp',
            externalId: '6280000000000@s.whatsapp.net',
            displayName: 'Budi',
            relationship: 'teman',
            styleNotes: '',
            languageStyle: 'auto',
            closeness: 'normal',
            enabled: true,
          },
        ],
      });
      orchestrator.register();

      const p1 = orchestrator.processBatch('6280000000000@s.whatsapp.net', [
        {
          channel: 'whatsapp',
          chatId: '6280000000000@s.whatsapp.net',
          messageId: 'm1',
          text: 'satu',
          timestamp: 1000,
          isGroup: false,
        },
      ]);
      await vi.waitFor(() => expect(aiCallCount).toBe(1));

      await orchestrator.processBatch('6280000000000@s.whatsapp.net', [
        {
          channel: 'whatsapp',
          chatId: '6280000000000@s.whatsapp.net',
          messageId: 'm2',
          text: 'dua',
          timestamp: 2000,
          isGroup: false,
        },
      ]);

      await handlers.onSelfMessage?.({
        channel: 'whatsapp',
        chatId: '6280000000000@s.whatsapp.net',
        messageId: 'self-manual',
        text: 'oke bentar',
        isNoteToSelf: false,
      });

      releaseFirstAi();
      await p1;

      expect(aiCallCount).toBe(1);
      expect(sentCalls).toEqual([]);
    });

    it('repairs a single unambiguous null replyTo gap on 3+ message batches', async () => {
      const env = loadEnv({ requireAiKey: false });
      const sentCalls: Array<{ text: string; quotedMessageId?: string }> = [];

      const channel: ChannelAdapter = {
        name: 'whatsapp',
        start: async () => undefined,
        stop: async () => undefined,
        markAsRead: async () => undefined,
        setTyping: async () => undefined,
        sendText: async (_chatId, text, options) => {
          sentCalls.push({ text, quotedMessageId: options?.quotedMessageId });
          return `out-${sentCalls.length}`;
        },
        sendOwnerAlert: async () => undefined,
        setHandlers: () => undefined,
      };

      const ai: AIProvider = {
        generateReply: async (): Promise<ReplyDecision> => ({
          action: 'reply',
          bubbles: ['jawab 1', 'jawab 3', 'jawab 2'],
          replyTo: [null, 3, 2],
          newMemories: [],
        }),
      };

      const control = new ControlService(repo, 30, 'normal');
      const debouncer = {
        enqueue: vi.fn(),
        handlePresence: vi.fn(),
        cancel: vi.fn(),
      } as unknown as MessageDebouncer;
      const humanSender = new HumanReplySender({
        random: () => 0.5,
        sleep: async () => undefined,
      });

      const orchestrator = new BotOrchestrator({
        env,
        logger: pino({ level: 'silent' }),
        repo,
        channel,
        ai,
        control,
        debouncer,
        humanSender,
        contactConfigs: [
          {
            id: 'target-1',
            channel: 'whatsapp',
            externalId: '6280000000000@s.whatsapp.net',
            displayName: 'Budi',
            relationship: 'teman',
            styleNotes: '',
            languageStyle: 'auto',
            closeness: 'normal',
            enabled: true,
          },
        ],
      });

      await orchestrator.processBatch('6280000000000@s.whatsapp.net', [
        {
          channel: 'whatsapp',
          chatId: '6280000000000@s.whatsapp.net',
          messageId: 'in-1',
          text: 'topik 1',
          timestamp: 1000,
          isGroup: false,
        },
        {
          channel: 'whatsapp',
          chatId: '6280000000000@s.whatsapp.net',
          messageId: 'in-2',
          text: 'topik 2',
          timestamp: 2000,
          isGroup: false,
        },
        {
          channel: 'whatsapp',
          chatId: '6280000000000@s.whatsapp.net',
          messageId: 'in-3',
          text: 'topik 3',
          timestamp: 3000,
          isGroup: false,
        },
      ]);

      expect(sentCalls).toEqual([
        { text: 'jawab 1', quotedMessageId: 'in-1' },
        { text: 'jawab 3', quotedMessageId: 'in-3' },
        { text: 'jawab 2', quotedMessageId: 'in-2' },
      ]);
    });
  });
});
