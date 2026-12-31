import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import pino from 'pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IncomingMessage, MessageRevokedEvent, SelfMessageEvent } from '../src/channels/types.js';
import { WhatsAppAdapter } from '../src/channels/whatsapp/client.js';
import { resolveCanonicalJid, setBoundedCacheEntry } from '../src/channels/whatsapp/jid.js';
import { extractWhatsAppContent, MAX_MEDIA_BYTES } from '../src/channels/whatsapp/media.js';

const mockDownloadMediaMessage = vi.fn();
const mockSocketSendMessage = vi.fn();
const mockSocketEvHandlers = new Map<string, (payload: unknown) => unknown>();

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
      sendMessage: mockSocketSendMessage,
      readMessages: vi.fn(),
      sendPresenceUpdate: vi.fn(),
      presenceSubscribe: vi.fn(),
      end: vi.fn(),
    })),
  };
});

describe('WhatsApp security hardening', () => {
  beforeEach(() => {
    mockDownloadMediaMessage.mockReset();
    mockSocketSendMessage.mockReset();
    mockSocketEvHandlers.clear();
  });

  it('drops @g.us group media and unallowlisted DM media before downloading or caching', async () => {
    const tmpAuthDir = mkdtempSync(join(tmpdir(), 'agung-twin-wa-sec-'));
    try {
      const adapter = new WhatsAppAdapter({
        authDir: tmpAuthDir,
        watchJids: ['6280000000000:0@s.whatsapp.net'],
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

      const groupMediaMsg = {
        key: { id: 'grp-1', remoteJid: '120363000000000000@g.us', fromMe: false },
        message: {
          imageMessage: { mimetype: 'image/jpeg', caption: 'group pic' },
        },
        messageTimestamp: 1700000001,
      } as unknown as WAMessage;

      const unallowlistedDmMsg = {
        key: { id: 'dm-unwatched-1', remoteJid: '6281111111111@s.whatsapp.net', fromMe: false },
        message: {
          imageMessage: { mimetype: 'image/jpeg', caption: 'stranger pic' },
        },
        messageTimestamp: 1700000002,
      } as unknown as WAMessage;

      await upsert?.({ type: 'notify', messages: [groupMediaMsg, unallowlistedDmMsg] });

      expect(mockDownloadMediaMessage).not.toHaveBeenCalled();
      expect(received).toHaveLength(0);

      const internals = adapter as unknown as {
        preferredRemoteJid: Map<string, string>;
        incomingRawMessages: Map<string, WAMessage>;
      };
      expect(internals.preferredRemoteJid.size).toBe(0);
      expect(internals.incomingRawMessages.size).toBe(0);

      // Allowlisted DM still downloads and emits
      mockDownloadMediaMessage.mockResolvedValueOnce(Readable.from([Buffer.from('ok')]));
      const allowlistedDmMsg = {
        key: { id: 'dm-watched-1', remoteJid: '6280000000000:2@s.whatsapp.net', fromMe: false },
        message: {
          imageMessage: { mimetype: 'image/jpeg', caption: 'friend pic' },
        },
        messageTimestamp: 1700000003,
      } as unknown as WAMessage;

      await upsert?.({ type: 'notify', messages: [allowlistedDmMsg] });

      expect(mockDownloadMediaMessage).toHaveBeenCalledTimes(1);
      expect(received).toHaveLength(1);
      expect(internals.preferredRemoteJid.get('6280000000000@s.whatsapp.net')).toBe(
        '6280000000000@s.whatsapp.net'
      );
      expect(internals.incomingRawMessages.has('dm-watched-1')).toBe(true);
    } finally {
      rmSync(tmpAuthDir, { recursive: true, force: true });
    }
  });

  it('rejects declared fileLength > MAX_MEDIA_BYTES without calling downloadMediaMessage', async () => {
    const logger = pino({ level: 'silent' });
    const fakeSock = {} as WASocket;

    const oversizedMsg = {
      key: { id: 'big-1', remoteJid: '6280000000000@s.whatsapp.net', fromMe: false },
      message: {
        imageMessage: {
          mimetype: 'image/jpeg',
          fileLength: MAX_MEDIA_BYTES + 1,
        },
      },
    } as unknown as WAMessage;

    const extracted = await extractWhatsAppContent(oversizedMsg, fakeSock, logger);
    expect(mockDownloadMediaMessage).not.toHaveBeenCalled();
    expect(extracted.media).toBeUndefined();
    expect(extracted.mediaType).toBe('image');
    expect(extracted.text).toBe('[mengirim image berukuran besar]');
  });

  it('aborts streaming download when cumulative chunks exceed MAX_MEDIA_BYTES', async () => {
    const logger = pino({ level: 'silent' });
    const fakeSock = {} as WASocket;

    const halfPlusOne = Math.floor(MAX_MEDIA_BYTES / 2) + 1;
    const stream = Readable.from([Buffer.alloc(halfPlusOne), Buffer.alloc(halfPlusOne)]);
    const destroySpy = vi.spyOn(stream, 'destroy');
    mockDownloadMediaMessage.mockResolvedValueOnce(stream);

    const streamMsg = {
      key: { id: 'stream-big-1', remoteJid: '6280000000000@s.whatsapp.net', fromMe: false },
      message: {
        audioMessage: {
          mimetype: 'audio/ogg; codecs=opus',
        },
      },
    } as unknown as WAMessage;

    const extracted = await extractWhatsAppContent(streamMsg, fakeSock, logger);
    expect(mockDownloadMediaMessage).toHaveBeenCalledTimes(1);
    expect(destroySpy).toHaveBeenCalledTimes(1);
    expect(extracted.media).toBeUndefined();
    expect(extracted.mediaType).toBe('audio');
    expect(extracted.text).toBe('[mengirim audio berukuran besar]');
  });

  it('bounds lidToPnCache size via setBoundedCacheEntry and resolveCanonicalJid', async () => {
    const map = new Map<string, string>();
    setBoundedCacheEntry(map, 'a', '1', 2);
    setBoundedCacheEntry(map, 'b', '2', 2);
    setBoundedCacheEntry(map, 'a', '1b', 2); // update existing key does not evict
    expect([...map.entries()]).toEqual([
      ['a', '1b'],
      ['b', '2'],
    ]);

    setBoundedCacheEntry(map, 'c', '3', 2); // evicts oldest ('a')
    expect([...map.entries()]).toEqual([
      ['b', '2'],
      ['c', '3'],
    ]);

    setBoundedCacheEntry(map, 'd', '4', 0); // maxSize <= 0 skips
    expect(map.has('d')).toBe(false);

    const lidCache = new Map<string, string>();
    await resolveCanonicalJid({
      rawJid: '100000000000001@lid',
      altJid: '6280000000001@s.whatsapp.net',
      lidToPnCache: lidCache,
      maxCacheSize: 2,
    });
    await resolveCanonicalJid({
      rawJid: '100000000000002@lid',
      altJid: '6280000000002@s.whatsapp.net',
      lidToPnCache: lidCache,
      maxCacheSize: 2,
    });
    await resolveCanonicalJid({
      rawJid: '100000000000003@lid',
      altJid: '6280000000003@s.whatsapp.net',
      lidToPnCache: lidCache,
      maxCacheSize: 2,
    });

    expect(lidCache.size).toBe(2);
    expect(lidCache.has('100000000000001@lid')).toBe(false);
    expect(lidCache.get('100000000000002@lid')).toBe('6280000000002@s.whatsapp.net');
    expect(lidCache.get('100000000000003@lid')).toBe('6280000000003@s.whatsapp.net');

    await resolveCanonicalJid({
      rawJid: '100000000000004@lid',
      altJid: '6280000000004@s.whatsapp.net',
      lidToPnCache: lidCache,
      maxCacheSize: 2,
      allowCacheWrite: false,
    });
    expect(lidCache.has('100000000000004@lid')).toBe(false);
  });

  it('triggers onSelfMessage for media-only fromMe replies without downloading and ignores protocol/reaction/echo stubs', async () => {
    const tmpAuthDir = mkdtempSync(join(tmpdir(), 'agung-twin-wa-self-media-'));
    try {
      const adapter = new WhatsAppAdapter({
        authDir: tmpAuthDir,
        watchJids: ['6280000000000@s.whatsapp.net'],
        logger: pino({ level: 'silent' }),
      });

      const selfEvents: SelfMessageEvent[] = [];
      adapter.setHandlers({
        onSelfMessage: (ev) => {
          selfEvents.push(ev);
        },
      });

      await adapter.start();
      const connUpdate = mockSocketEvHandlers.get('connection.update');
      await connUpdate?.({ connection: 'open' });

      const upsert = mockSocketEvHandlers.get('messages.upsert');
      const targetJid = '6280000000000@s.whatsapp.net';

      // Track a bot-sent message ID to verify echo suppression
      mockSocketSendMessage.mockResolvedValueOnce({ key: { id: 'bot-echo-1' } });
      await adapter.sendText(targetJid, 'halo dari bot');

      const messages: WAMessage[] = [
        // Should be ignored: bot echo
        {
          key: { id: 'bot-echo-1', remoteJid: targetJid, fromMe: true },
          message: { imageMessage: { mimetype: 'image/jpeg' } },
        },
        // Should be ignored: protocol/reaction/system stubs
        {
          key: { id: 'proto-1', remoteJid: targetJid, fromMe: true },
          message: { protocolMessage: { type: 0, key: { id: 'old-1' } } },
        },
        {
          key: { id: 'react-1', remoteJid: targetJid, fromMe: true },
          message: { reactionMessage: { text: '👍', key: { id: 'old-2' } } },
        },
        {
          key: { id: 'skd-1', remoteJid: targetJid, fromMe: true },
          message: { senderKeyDistributionMessage: { groupId: 'abc' } },
        },
        // Should trigger takeover: media-only replies
        {
          key: { id: 'self-sticker', remoteJid: targetJid, fromMe: true },
          message: { stickerMessage: { mimetype: 'image/webp' } },
        },
        {
          key: { id: 'self-photo', remoteJid: targetJid, fromMe: true },
          message: { imageMessage: { mimetype: 'image/jpeg' } },
        },
        {
          key: { id: 'self-vn', remoteJid: targetJid, fromMe: true },
          message: { audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: true } },
        },
        {
          key: { id: 'self-video', remoteJid: targetJid, fromMe: true },
          message: { videoMessage: { mimetype: 'video/mp4' } },
        },
        {
          key: { id: 'self-doc', remoteJid: targetJid, fromMe: true },
          message: { documentMessage: { fileName: 'invoice.pdf', mimetype: 'application/pdf' } },
        },
        {
          key: { id: 'self-view-once', remoteJid: targetJid, fromMe: true },
          message: {
            viewOnceMessageV2: {
              message: { imageMessage: { mimetype: 'image/jpeg', viewOnce: true } },
            },
          },
        },
      ] as unknown as WAMessage[];

      await upsert?.({ type: 'notify', messages });

      expect(mockDownloadMediaMessage).not.toHaveBeenCalled();
      expect(selfEvents).toEqual([
        {
          channel: 'whatsapp',
          chatId: targetJid,
          messageId: 'self-sticker',
          text: '[stiker]',
          mediaType: 'sticker',
          isNoteToSelf: false,
        },
        {
          channel: 'whatsapp',
          chatId: targetJid,
          messageId: 'self-photo',
          text: '[foto]',
          mediaType: 'image',
          isNoteToSelf: false,
        },
        {
          channel: 'whatsapp',
          chatId: targetJid,
          messageId: 'self-vn',
          text: '[voice note]',
          mediaType: 'audio',
          isNoteToSelf: false,
        },
        {
          channel: 'whatsapp',
          chatId: targetJid,
          messageId: 'self-video',
          text: '[video]',
          mediaType: 'video',
          isNoteToSelf: false,
        },
        {
          channel: 'whatsapp',
          chatId: targetJid,
          messageId: 'self-doc',
          text: '[dokumen: invoice.pdf]',
          mediaType: undefined,
          isNoteToSelf: false,
        },
        {
          channel: 'whatsapp',
          chatId: targetJid,
          messageId: 'self-view-once',
          text: '[foto sekali lihat]',
          mediaType: 'image',
          isNoteToSelf: false,
        },
      ]);
    } finally {
      rmSync(tmpAuthDir, { recursive: true, force: true });
    }
  });

  it('emits onMessageRevoked for allowlisted REVOKE and cleans caches while ignoring group/unallowlisted/fromMe REVOKE', async () => {
    const tmpAuthDir = mkdtempSync(join(tmpdir(), 'agung-twin-wa-revoke-'));
    try {
      const adapter = new WhatsAppAdapter({
        authDir: tmpAuthDir,
        watchJids: ['6280000000000@s.whatsapp.net'],
        logger: pino({ level: 'silent' }),
      });

      const revoked: MessageRevokedEvent[] = [];
      const selfEvents: SelfMessageEvent[] = [];
      adapter.setHandlers({
        onMessageRevoked: (ev) => {
          revoked.push(ev);
        },
        onSelfMessage: (ev) => {
          selfEvents.push(ev);
        },
      });

      await adapter.start();
      await mockSocketEvHandlers.get('connection.update')?.({ connection: 'open' });
      const upsert = mockSocketEvHandlers.get('messages.upsert');
      const targetJid = '6280000000000@s.whatsapp.net';

      // Incoming message gets cached
      await upsert?.({
        type: 'notify',
        messages: [
          {
            key: { id: 'msg-to-revoke', remoteJid: targetJid, fromMe: false },
            message: { conversation: 'pesan salah' },
            messageTimestamp: 1700000010,
          },
        ] as unknown as WAMessage[],
      });

      const internals = adapter as unknown as {
        incomingRawMessages: Map<string, WAMessage>;
        incomingJidByMessageId: Map<string, string>;
      };
      expect(internals.incomingRawMessages.has('msg-to-revoke')).toBe(true);
      expect(internals.incomingJidByMessageId.has('msg-to-revoke')).toBe(true);

      // Group, unallowlisted, and fromMe REVOKEs must be ignored
      await upsert?.({
        type: 'notify',
        messages: [
          {
            key: { id: 'rev-grp', remoteJid: '120363000000000000@g.us', fromMe: false },
            message: { protocolMessage: { type: 0, key: { id: 'g-1' } } },
          },
          {
            key: { id: 'rev-unwatched', remoteJid: '6281111111111@s.whatsapp.net', fromMe: false },
            message: { protocolMessage: { type: 0, key: { id: 'u-1' } } },
          },
          {
            key: { id: 'rev-self', remoteJid: targetJid, fromMe: true },
            message: { protocolMessage: { type: 0, key: { id: 's-1' } } },
          },
        ] as unknown as WAMessage[],
      });
      expect(revoked).toHaveLength(0);
      expect(selfEvents).toHaveLength(0);

      // Allowlisted contact REVOKE emits and cleans caches
      await upsert?.({
        type: 'notify',
        messages: [
          {
            key: { id: 'rev-1', remoteJid: targetJid, fromMe: false },
            message: { protocolMessage: { type: 0, key: { id: 'msg-to-revoke' } } },
          },
        ] as unknown as WAMessage[],
      });

      expect(revoked).toEqual([
        {
          channel: 'whatsapp',
          chatId: targetJid,
          revokedMessageId: 'msg-to-revoke',
        },
      ]);
      expect(internals.incomingRawMessages.has('msg-to-revoke')).toBe(false);
      expect(internals.incomingJidByMessageId.has('msg-to-revoke')).toBe(false);
    } finally {
      rmSync(tmpAuthDir, { recursive: true, force: true });
    }
  });
});
