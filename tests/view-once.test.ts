import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AIProvider, ReplyDecision, ReplyGenerationInput } from '../src/ai/types.js';
import type {
  ChannelAdapter,
  ChannelHandlers,
  IncomingMessage,
} from '../src/channels/types.js';
import { WhatsAppAdapter } from '../src/channels/whatsapp/client.js';
import {
  detectViewOnceMedia,
  extractQuotedFromWAMessage,
  extractWhatsAppContent,
} from '../src/channels/whatsapp/media.js';
import { loadEnv } from '../src/config/env.js';
import { ControlService } from '../src/core/control.js';
import { MessageDebouncer } from '../src/core/debouncer.js';
import { HumanReplySender } from '../src/core/human-sender.js';
import { BotOrchestrator } from '../src/core/orchestrator.js';
import { createDatabase, type DatabaseHandle } from '../src/db/index.js';
import { BotRepository } from '../src/db/repository.js';

const mockDownloadMediaMessage = vi.fn();
const mockSocketSendMessage = vi.fn();
const mockSocketEvHandlers = new Map<string, (payload: unknown) => unknown>();
const mockSocketWsHandlers = new Map<string, (payload: unknown) => unknown>();

vi.mock('@whiskeysockets/baileys', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@whiskeysockets/baileys')>();
  return {
    ...actual,
    downloadMediaMessage: (...args: unknown[]) => mockDownloadMediaMessage(...args),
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
      ws: {
        on: (event: string, cb: (payload: unknown) => unknown) => {
          mockSocketWsHandlers.set(event, cb);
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

describe('View Once ("sekali lihat") media detection & escalation', () => {
  beforeEach(() => {
    mockDownloadMediaMessage.mockReset();
    mockSocketSendMessage.mockReset();
    mockSocketEvHandlers.clear();
    mockSocketWsHandlers.clear();
  });

  describe('detectViewOnceMedia & extractWhatsAppContent', () => {
    const logger = pino({ level: 'silent' });
    const fakeSock = {} as WASocket;

    it('detects viewOnceMessage, viewOnceMessageV2, viewOnceMessageV2Extension, ephemeral wrappers, and inner viewOnce flags without downloading', async () => {
      const cases: Array<{
        name: string;
        message: WAMessage['message'];
        expectedKind: 'image' | 'video' | 'audio' | 'unknown';
        expectedMediaType?: 'image' | 'video' | 'audio';
        expectedText: string;
      }> = [
        {
          name: 'viewOnceMessage photo',
          message: {
            viewOnceMessage: {
              message: { imageMessage: { mimetype: 'image/jpeg' } },
            },
          },
          expectedKind: 'image',
          expectedMediaType: 'image',
          expectedText: '[mengirim foto sekali lihat]',
        },
        {
          name: 'viewOnceMessageV2 captioned photo',
          message: {
            viewOnceMessageV2: {
              message: { imageMessage: { mimetype: 'image/jpeg', caption: 'liat cepet' } },
            },
          },
          expectedKind: 'image',
          expectedMediaType: 'image',
          expectedText: '[mengirim foto sekali lihat] liat cepet',
        },
        {
          name: 'viewOnceMessageV2 video',
          message: {
            viewOnceMessageV2: {
              message: { videoMessage: { mimetype: 'video/mp4' } },
            },
          },
          expectedKind: 'video',
          expectedMediaType: 'video',
          expectedText: '[mengirim video sekali lihat]',
        },
        {
          name: 'viewOnceMessageV2Extension audio / voice note',
          message: {
            viewOnceMessageV2Extension: {
              message: { audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: true } },
            },
          },
          expectedKind: 'audio',
          expectedMediaType: 'audio',
          expectedText: '[mengirim voice note sekali lihat]',
        },
        {
          name: 'ephemeralMessage wrapping viewOnceMessageV2',
          message: {
            ephemeralMessage: {
              message: {
                viewOnceMessageV2: {
                  message: { imageMessage: { mimetype: 'image/jpeg' } },
                },
              },
            },
          },
          expectedKind: 'image',
          expectedMediaType: 'image',
          expectedText: '[mengirim foto sekali lihat]',
        },
        {
          name: 'ephemeralMessage wrapping viewOnceMessageV2Extension',
          message: {
            ephemeralMessage: {
              message: {
                viewOnceMessageV2Extension: {
                  message: { audioMessage: { mimetype: 'audio/ogg; codecs=opus' } },
                },
              },
            },
          },
          expectedKind: 'audio',
          expectedMediaType: 'audio',
          expectedText: '[mengirim voice note sekali lihat]',
        },
        {
          name: 'direct imageMessage with viewOnce: true',
          message: {
            imageMessage: { mimetype: 'image/jpeg', viewOnce: true },
          },
          expectedKind: 'image',
          expectedMediaType: 'image',
          expectedText: '[mengirim foto sekali lihat]',
        },
        {
          name: 'direct videoMessage with viewOnce: true',
          message: {
            videoMessage: { mimetype: 'video/mp4', viewOnce: true },
          },
          expectedKind: 'video',
          expectedMediaType: 'video',
          expectedText: '[mengirim video sekali lihat]',
        },
        {
          name: 'direct audioMessage with viewOnce: true',
          message: {
            audioMessage: { mimetype: 'audio/ogg; codecs=opus', viewOnce: true },
          },
          expectedKind: 'audio',
          expectedMediaType: 'audio',
          expectedText: '[mengirim voice note sekali lihat]',
        },
        {
          name: 'empty viewOnceMessageV2 wrapper',
          message: {
            viewOnceMessageV2: {},
          },
          expectedKind: 'unknown',
          expectedMediaType: undefined,
          expectedText: '[mengirim media sekali lihat]',
        },
        {
          name: 'inner ptvMessage.viewOnce flag',
          message: {
            ptvMessage: { mimetype: 'video/mp4', viewOnce: true },
          },
          expectedKind: 'video',
          expectedMediaType: 'video',
          expectedText: '[mengirim video sekali lihat]',
        },
      ];

      for (const tc of cases) {
        expect(detectViewOnceMedia(tc.message), tc.name).toBe(tc.expectedKind);

        const msg = {
          key: { id: `vo-${tc.name}`, remoteJid: '6280000000000@s.whatsapp.net', fromMe: false },
          message: tc.message,
        } as unknown as WAMessage;

        const extracted = await extractWhatsAppContent(msg, fakeSock, logger);
        expect(extracted.viewOnceMedia, tc.name).toBe(tc.expectedKind);
        expect(extracted.mediaType, tc.name).toBe(tc.expectedMediaType);
        expect(extracted.media, tc.name).toBeUndefined();
        expect(extracted.text, tc.name).toBe(tc.expectedText);
      }

      expect(mockDownloadMediaMessage).not.toHaveBeenCalled();
    });

    it('detects Linked Device unavailable view-once via key.isViewOnce even when message is undefined', async () => {
      const msg = {
        key: {
          id: 'vo-key-only',
          remoteJid: '6280000000000@s.whatsapp.net',
          fromMe: false,
          isViewOnce: true,
        },
        message: undefined,
      } as unknown as WAMessage;

      const unknownExtracted = await extractWhatsAppContent(msg, fakeSock, logger);
      expect(unknownExtracted.viewOnceMedia).toBe('unknown');
      expect(unknownExtracted.mediaType).toBeUndefined();
      expect(unknownExtracted.text).toBe('[mengirim media sekali lihat]');

      const hintedExtracted = await extractWhatsAppContent(msg, fakeSock, logger, 'image');
      expect(hintedExtracted.viewOnceMedia).toBe('image');
      expect(hintedExtracted.mediaType).toBe('image');
      expect(hintedExtracted.text).toBe('[mengirim foto sekali lihat]');
      expect(mockDownloadMediaMessage).not.toHaveBeenCalled();
    });

    it('returns undefined viewOnceMedia for normal non-view-once media', () => {
      expect(
        detectViewOnceMedia({
          imageMessage: { mimetype: 'image/jpeg' },
        })
      ).toBeUndefined();
      expect(
        detectViewOnceMedia({
          audioMessage: { mimetype: 'audio/ogg; codecs=opus', viewOnce: false },
        })
      ).toBeUndefined();
      expect(
        detectViewOnceMedia({
          conversation: 'halo',
        })
      ).toBeUndefined();
    });

    it('formats quoted view-once media previews cleanly', () => {
      const quotedPhotoMsg = {
        key: { id: 'q1', remoteJid: '6280000000000@s.whatsapp.net', fromMe: false },
        message: {
          extendedTextMessage: {
            text: 'udah liat?',
            contextInfo: {
              stanzaId: 'orig-1',
              quotedMessage: {
                viewOnceMessageV2: {
                  message: { imageMessage: { mimetype: 'image/jpeg' } },
                },
              },
            },
          },
        },
      } as unknown as WAMessage;

      expect(extractQuotedFromWAMessage(quotedPhotoMsg)?.text).toBe('[foto sekali lihat]');

      const quotedAudioMsg = {
        key: { id: 'q2', remoteJid: '6280000000000@s.whatsapp.net', fromMe: false },
        message: {
          extendedTextMessage: {
            text: 'dengerin dah',
            contextInfo: {
              stanzaId: 'orig-2',
              quotedMessage: {
                viewOnceMessageV2Extension: {
                  message: { audioMessage: { mimetype: 'audio/ogg; codecs=opus' } },
                },
              },
            },
          },
        },
      } as unknown as WAMessage;

      expect(extractQuotedFromWAMessage(quotedAudioMsg)?.text).toBe('[voice note sekali lihat]');
    });
  });

  describe('WhatsAppAdapter integration', () => {
    it('emits IncomingMessage with viewOnceMedia and skips downloadMediaMessage', async () => {
      const tmpAuthDir = mkdtempSync(join(tmpdir(), 'agung-twin-vo-test-'));
      try {
        const adapter = new WhatsAppAdapter({
          authDir: tmpAuthDir,
          watchJids: ['6280000000000@s.whatsapp.net'],
          logger: pino({ level: 'silent' }),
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
        const viewOnceMsg = {
          key: { id: 'vo-wa-1', remoteJid: '6280000000000@s.whatsapp.net', fromMe: false },
          message: {
            viewOnceMessageV2: {
              message: { videoMessage: { mimetype: 'video/mp4' } },
            },
          },
          messageTimestamp: 1700000000,
        } as unknown as WAMessage;

        await upsert?.({ type: 'notify', messages: [viewOnceMsg] });

        expect(mockDownloadMediaMessage).not.toHaveBeenCalled();
        expect(received).toHaveLength(1);
        expect(received[0]).toMatchObject({
          messageId: 'vo-wa-1',
          text: '[mengirim video sekali lihat]',
          mediaType: 'video',
          viewOnceMedia: 'video',
          media: undefined,
        });
      } finally {
        rmSync(tmpAuthDir, { recursive: true, force: true });
      }
    });

    it('emits IncomingMessage when Linked Device receives key.isViewOnce=true with undefined message', async () => {
      const tmpAuthDir = mkdtempSync(join(tmpdir(), 'agung-twin-vo-key-'));
      try {
        const adapter = new WhatsAppAdapter({
          authDir: tmpAuthDir,
          watchJids: ['6280000000000@s.whatsapp.net'],
          logger: pino({ level: 'silent' }),
        });

        const received: IncomingMessage[] = [];
        adapter.setHandlers({
          onIncomingMessage: (msg) => {
            received.push(msg);
          },
        });

        await adapter.start();
        await mockSocketEvHandlers.get('connection.update')?.({ connection: 'open' });

        const upsert = mockSocketEvHandlers.get('messages.upsert');
        await upsert?.({
          type: 'notify',
          messages: [
            {
              key: {
                id: 'vo-unavail-1',
                remoteJid: '6280000000000@s.whatsapp.net',
                fromMe: false,
                isViewOnce: true,
              },
              message: undefined,
              messageTimestamp: 1700000001,
              pushName: 'Teman',
            } as unknown as WAMessage,
          ],
        });

        expect(mockDownloadMediaMessage).not.toHaveBeenCalled();
        expect(received).toHaveLength(1);
        expect(received[0]).toMatchObject({
          messageId: 'vo-unavail-1',
          chatId: '6280000000000@s.whatsapp.net',
          text: '[mengirim media sekali lihat]',
          viewOnceMedia: 'unknown',
          media: undefined,
        });
      } finally {
        rmSync(tmpAuthDir, { recursive: true, force: true });
      }
    });

    it('detects raw CB:message view_once_unavailable_fanout stanzas, filters noise, and deduplicates against messages.upsert', async () => {
      const tmpAuthDir = mkdtempSync(join(tmpdir(), 'agung-twin-vo-raw-'));
      try {
        const adapter = new WhatsAppAdapter({
          authDir: tmpAuthDir,
          watchJids: ['6280000000000@s.whatsapp.net'],
          logger: pino({ level: 'silent' }),
        });

        const received: IncomingMessage[] = [];
        adapter.setHandlers({
          onIncomingMessage: (msg) => {
            received.push(msg);
          },
        });

        await adapter.start();
        await mockSocketEvHandlers.get('connection.update')?.({ connection: 'open' });

        const cbMessage = mockSocketWsHandlers.get('CB:message');
        expect(cbMessage).toBeDefined();

        // Ignored: offline stanza
        cbMessage?.({
          tag: 'message',
          attrs: {
            id: 'vo-offline',
            from: '6280000000000@s.whatsapp.net',
            t: '1700000000',
            offline: '0',
          },
          content: [{ tag: 'unavailable', attrs: { type: 'view_once_unavailable_fanout' } }],
        });

        // Ignored: group stanza
        cbMessage?.({
          tag: 'message',
          attrs: {
            id: 'vo-group',
            from: '120363000000000000@g.us',
            participant: '6280000000000@s.whatsapp.net',
            t: '1700000001',
          },
          content: [{ tag: 'unavailable', attrs: { type: 'view_once_unavailable_fanout' } }],
        });

        // Ignored: unwatched sender
        cbMessage?.({
          tag: 'message',
          attrs: {
            id: 'vo-unwatched',
            from: '6281111111111@s.whatsapp.net',
            t: '1700000002',
          },
          content: [{ tag: 'unavailable', attrs: { type: 'view_once_unavailable_fanout' } }],
        });

        // Ignored: stanza has <enc> (normal encrypted path handles it)
        cbMessage?.({
          tag: 'message',
          attrs: {
            id: 'vo-with-enc',
            from: '6280000000000@s.whatsapp.net',
            t: '1700000003',
          },
          content: [
            { tag: 'unavailable', attrs: { type: 'view_once_unavailable_fanout' } },
            { tag: 'enc', attrs: { type: 'msg', v: '2' }, content: new Uint8Array([1]) },
          ],
        });

        // Accepted: LID fanout with sender_pn matching watched PN + mediatype=image
        cbMessage?.({
          tag: 'message',
          attrs: {
            id: 'vo-fanout-1',
            from: '100000000000001@lid',
            sender_pn: '6280000000000@s.whatsapp.net',
            t: '1700000004',
            mediatype: 'image',
          },
          content: [{ tag: 'unavailable', attrs: { type: 'view_once_unavailable_fanout' } }],
        });

        // Accepted once + deduplicated when messages.upsert also fires for <unavailable type="view_once"/>
        cbMessage?.({
          tag: 'message',
          attrs: {
            id: 'vo-dup-1',
            from: '6280000000000@s.whatsapp.net',
            t: '1700000005',
          },
          content: [{ tag: 'unavailable', attrs: { type: 'view_once' } }],
        });

        await vi.waitFor(() => {
          expect(received).toHaveLength(2);
        });

        const upsert = mockSocketEvHandlers.get('messages.upsert');
        await upsert?.({
          type: 'notify',
          messages: [
            {
              key: {
                id: 'vo-dup-1',
                remoteJid: '6280000000000@s.whatsapp.net',
                fromMe: false,
                isViewOnce: true,
              },
              message: undefined,
              messageTimestamp: 1700000005,
            } as unknown as WAMessage,
          ],
        });

        expect(received).toHaveLength(2);
        expect(received[0]).toMatchObject({
          messageId: 'vo-fanout-1',
          chatId: '6280000000000@s.whatsapp.net',
          text: '[mengirim foto sekali lihat]',
          mediaType: 'image',
          viewOnceMedia: 'image',
        });
        expect(received[1]).toMatchObject({
          messageId: 'vo-dup-1',
          chatId: '6280000000000@s.whatsapp.net',
          text: '[mengirim media sekali lihat]',
          viewOnceMedia: 'unknown',
        });
      } finally {
        rmSync(tmpAuthDir, { recursive: true, force: true });
      }
    });
  });

  describe('BotOrchestrator View Once escalation', () => {
    let dbHandle: DatabaseHandle;
    let repo: BotRepository;

    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      vi.setSystemTime(1_700_000_000_000);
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
      vi.useRealTimers();
    });

    function createOrchestratorHarness(generateReplySpy: ReturnType<typeof vi.fn>) {
      const env = loadEnv({ requireAiKey: false });
      const ownerAlerts: string[] = [];
      const sentTexts: string[] = [];
      const markAsReadCalls: unknown[] = [];
      const setTypingCalls: unknown[] = [];
      let handlers: ChannelHandlers = {};

      const channel: ChannelAdapter = {
        name: 'whatsapp',
        start: async () => undefined,
        stop: async () => undefined,
        markAsRead: async (chatId, ids) => {
          markAsReadCalls.push({ chatId, ids });
        },
        setTyping: async (chatId, isTyping) => {
          setTypingCalls.push({ chatId, isTyping });
        },
        sendText: async (_chatId, text) => {
          sentTexts.push(text);
          return 'out-1';
        },
        sendOwnerAlert: async (text) => {
          ownerAlerts.push(text);
        },
        setHandlers: (h) => {
          handlers = h;
        },
      };

      const ai: AIProvider = {
        generateReply: generateReplySpy as (input: ReplyGenerationInput) => Promise<ReplyDecision>,
      };

      const control = new ControlService(repo, 10, 'normal');
      let orchestrator!: BotOrchestrator;
      const debouncer = new MessageDebouncer({
        defaultTiming: { debounceMs: 1000, maxWaitMs: 5000 },
        onBatchReady: (chatId, batch) => orchestrator.processBatch(chatId, batch),
      });
      const humanSender = new HumanReplySender({
        random: () => 0,
        sleep: async () => undefined,
      });

      orchestrator = new BotOrchestrator({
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
            autoPauseMinutes: 10,
          },
        ],
      });
      orchestrator.register();

      return {
        env,
        orchestrator,
        getHandlers: () => handlers,
        ownerAlerts,
        sentTexts,
        markAsReadCalls,
        setTypingCalls,
      };
    }

    it('escalates standalone view-once photo/video/voice note to owner Note-to-Self without AI or auto-reply', async () => {
      const generateReplySpy = vi.fn();
      const { orchestrator, ownerAlerts, sentTexts, markAsReadCalls, setTypingCalls } =
        createOrchestratorHarness(generateReplySpy);

      try {
        await orchestrator.processBatch('6280000000000@s.whatsapp.net', [
          {
            channel: 'whatsapp',
            chatId: '6280000000000@s.whatsapp.net',
            messageId: 'vo-1',
            text: '[mengirim foto sekali lihat]',
            mediaType: 'image',
            viewOnceMedia: 'image',
            timestamp: 1000,
            isGroup: false,
          },
        ]);

        expect(generateReplySpy).not.toHaveBeenCalled();
        expect(sentTexts).toEqual([]);
        expect(markAsReadCalls).toEqual([]);
        expect(setTypingCalls).toEqual([]);
        expect(ownerAlerts).toHaveLength(1);
        expect(ownerAlerts[0]).toContain('Media Sekali Lihat dari Budi');
        expect(ownerAlerts[0]).toContain('foto sekali lihat');
        expect(ownerAlerts[0]).toContain('Cek langsung di HP');
      } finally {
        orchestrator.shutdown();
      }
    });

    it('escalates mixed batch (text + view-once) without calling AI or replying to the accompanying text', async () => {
      const generateReplySpy = vi.fn();
      const { env, orchestrator, getHandlers, ownerAlerts, sentTexts } =
        createOrchestratorHarness(generateReplySpy);

      try {
        const handlers = getHandlers();
        await handlers.onIncomingMessage?.({
          channel: 'whatsapp',
          chatId: '6280000000000@s.whatsapp.net',
          messageId: 'm-txt',
          text: 'liat bentar',
          timestamp: Date.now(),
          isGroup: false,
        });
        await handlers.onIncomingMessage?.({
          channel: 'whatsapp',
          chatId: '6280000000000@s.whatsapp.net',
          messageId: 'm-vo',
          text: '[mengirim voice note sekali lihat]',
          mediaType: 'audio',
          viewOnceMedia: 'audio',
          timestamp: Date.now() + 1000,
          isGroup: false,
        });

        await vi.advanceTimersByTimeAsync(env.DEBOUNCE_MS + 100);
        await vi.waitFor(() => {
          expect(ownerAlerts).toHaveLength(1);
        });

        expect(generateReplySpy).not.toHaveBeenCalled();
        expect(sentTexts).toEqual([]);
        expect(ownerAlerts[0]).toContain('voice note sekali lihat');
        expect(ownerAlerts[0]).toContain('- liat bentar');
        expect(ownerAlerts[0]).toContain('- [mengirim voice note sekali lihat]');

        const history = await repo.getRecentMessages('target-1', 10);
        expect(history.map((h) => h.content)).toEqual([
          'liat bentar',
          '[mengirim voice note sekali lihat]',
        ]);
      } finally {
        orchestrator.shutdown();
      }
    });

    it('escalates view-once media sent during auto-pause when pause expires without manual owner reply', async () => {
      const generateReplySpy = vi.fn();
      const { orchestrator, getHandlers, ownerAlerts, sentTexts } =
        createOrchestratorHarness(generateReplySpy);

      try {
        const handlers = getHandlers();
        await handlers.onSelfMessage?.({
          channel: 'whatsapp',
          chatId: '6280000000000@s.whatsapp.net',
          messageId: 'self-1',
          text: 'bentar',
          isNoteToSelf: false,
        });

        await handlers.onIncomingMessage?.({
          channel: 'whatsapp',
          chatId: '6280000000000@s.whatsapp.net',
          messageId: 'm-vo-paused',
          text: '[mengirim video sekali lihat]',
          mediaType: 'video',
          viewOnceMedia: 'video',
          timestamp: Date.now(),
          isGroup: false,
        });

        expect(ownerAlerts).toEqual([]);
        await vi.advanceTimersByTimeAsync(10 * 60_000);

        await vi.waitFor(() => {
          expect(ownerAlerts).toHaveLength(1);
        });
        expect(generateReplySpy).not.toHaveBeenCalled();
        expect(sentTexts).toEqual([]);
        expect(ownerAlerts[0]).toContain('video sekali lihat');
      } finally {
        orchestrator.shutdown();
      }
    });
  });
});
