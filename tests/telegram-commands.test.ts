import { PassThrough } from 'node:stream';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadEnv } from '../src/config/env.js';
import { LOGGER_REDACT_PATHS } from '../src/config/logger.js';
import {
  normalizeTelegramCommand,
  TelegramCommandPoller,
} from '../src/notifications/telegram-commands.js';

function createCapturedLogger(): {
  logger: pino.Logger;
  getLogs: () => Array<Record<string, unknown>>;
} {
  const chunks: string[] = [];
  const stream = new PassThrough();
  stream.on('data', (chunk) => {
    chunks.push(chunk.toString('utf-8'));
  });
  const logger = pino(
    {
      level: 'info',
      redact: {
        paths: [...LOGGER_REDACT_PATHS],
        censor: '[REDACTED]',
      },
    },
    stream
  );
  return {
    logger,
    getLogs: () =>
      chunks
        .join('')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

describe('normalizeTelegramCommand', () => {
  it('normalizes ! commands, /start, and /cmd[@bot] aliases while ignoring plain text', () => {
    expect(normalizeTelegramCommand('!status')).toBe('!status');
    expect(normalizeTelegramCommand('  !pause target-1 15 ')).toBe('!pause target-1 15');
    expect(normalizeTelegramCommand('/start')).toBe('!help');
    expect(normalizeTelegramCommand('/status@AgungTwinBot')).toBe('!status');
    expect(normalizeTelegramCommand('/profile@AgungTwinBot target-1 closeness close')).toBe(
      '!profile target-1 closeness close'
    );
    expect(normalizeTelegramCommand('halo apa kabar')).toBeUndefined();
    expect(normalizeTelegramCommand('   ')).toBeUndefined();
  });
});

describe('TELEGRAM_COMMANDS_ENABLED env parsing', () => {
  const original = process.env.TELEGRAM_COMMANDS_ENABLED;

  afterEach(() => {
    if (original === undefined) {
      delete process.env.TELEGRAM_COMMANDS_ENABLED;
    } else {
      process.env.TELEGRAM_COMMANDS_ENABLED = original;
    }
  });

  it('defaults to true and accepts true/false strings', () => {
    delete process.env.TELEGRAM_COMMANDS_ENABLED;
    expect(loadEnv({ requireAiKey: false }).TELEGRAM_COMMANDS_ENABLED).toBe(true);

    process.env.TELEGRAM_COMMANDS_ENABLED = 'false';
    expect(loadEnv({ requireAiKey: false }).TELEGRAM_COMMANDS_ENABLED).toBe(false);

    process.env.TELEGRAM_COMMANDS_ENABLED = 'TRUE';
    expect(loadEnv({ requireAiKey: false }).TELEGRAM_COMMANDS_ENABLED).toBe(true);

    process.env.TELEGRAM_COMMANDS_ENABLED = '';
    expect(loadEnv({ requireAiKey: false }).TELEGRAM_COMMANDS_ENABLED).toBe(true);
  });
});

describe('TelegramCommandPoller', () => {
  it('executes authorized commands, strictly rejects unauthorized chats with zero PII/token leaks, ignores bots and stale messages', async () => {
    const secretToken = '999999:SUPER_SECRET_BOT_TOKEN';
    const allowedChatId = '123456789';
    const unauthorizedChatId = '987654321';
    const nowMs = 1_700_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);

    const { logger, getLogs } = createCapturedLogger();
    const commands: string[] = [];
    const replies: string[] = [];

    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ok: true,
          result: [
            // Unauthorized chat -> dropped without logging chatId/text/token
            {
              update_id: 1,
              message: {
                date: nowSec,
                text: '!pause',
                chat: { id: Number(unauthorizedChatId) },
                from: { id: Number(unauthorizedChatId), is_bot: false },
              },
            },
            // Authorized chat but from a bot -> ignored
            {
              update_id: 2,
              message: {
                date: nowSec,
                text: '/pause',
                chat: { id: Number(allowedChatId) },
                from: { id: 42, is_bot: true },
              },
            },
            // Authorized chat with missing sender (anonymous admin / channel) -> ignored
            {
              update_id: 20,
              message: {
                date: nowSec,
                text: '/pause',
                chat: { id: Number(allowedChatId) },
              },
            },
            // Authorized chat but stale pre-startup message -> skipped
            {
              update_id: 3,
              message: {
                date: nowSec - 60,
                text: '!pause',
                chat: { id: Number(allowedChatId) },
                from: { id: Number(allowedChatId), is_bot: false },
              },
            },
            // Authorized fresh message -> executed
            {
              update_id: 4,
              message: {
                date: nowSec,
                text: '/status@AgungTwinBot',
                chat: { id: Number(allowedChatId) },
                from: { id: Number(allowedChatId), is_bot: false },
              },
            },
          ],
        }),
        { status: 200 }
      )
    );

    const poller = new TelegramCommandPoller({
      botToken: secretToken,
      allowedChatId,
      logger,
      onCommand: async (cmd) => {
        commands.push(cmd);
        return `ACK:${cmd}`;
      },
      sendReply: async (reply) => {
        replies.push(reply);
      },
      fetchFn: fetchMock as unknown as typeof fetch,
      now: () => nowMs,
    });

    // Simulate startedAtSec set by start()
    (poller as unknown as { startedAtSec: number }).startedAtSec = nowSec;
    const ok = await poller.pollOnce();
    expect(ok).toBe(true);
    expect(commands).toEqual(['!status']);
    expect(replies).toEqual(['ACK:!status']);

    // Verify offset advanced past all updates (4 + 1 = 5)
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true, result: [] }), { status: 200 })
    );
    await poller.pollOnce();
    const secondBody = JSON.parse(
      String((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body)
    ) as { offset: number };
    expect(secondBody.offset).toBe(21);

    const logs = getLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]?.authorized).toBe(false);
    const serialized = JSON.stringify(logs);
    expect(serialized).not.toContain(secretToken);
    expect(serialized).not.toContain(allowedChatId);
    expect(serialized).not.toContain(unauthorizedChatId);
    expect(serialized).not.toContain('!pause');
  });

  it('redacts bot token on HTTP/network errors and aborts cleanly on stop()', async () => {
    const secretToken = '777777:ANOTHER_SECRET_TOKEN';
    const { logger, getLogs } = createCapturedLogger();

    const errorPoller = new TelegramCommandPoller({
      botToken: secretToken,
      allowedChatId: '123',
      logger,
      onCommand: async () => '',
      sendReply: async () => {},
      fetchFn: (async () => {
        throw new Error(`GET https://api.telegram.org/bot${secretToken}/getUpdates failed`);
      }) as unknown as typeof fetch,
    });
    (errorPoller as unknown as { stopped: boolean }).stopped = false;
    const ok = await errorPoller.pollOnce();
    expect(ok).toBe(false);

    const serialized = JSON.stringify(getLogs());
    expect(serialized).not.toContain(secretToken);
    expect(serialized).toContain('[REDACTED]');

    // Verify stop() aborts an in-flight long poll promptly
    let aborted = false;
    const hangPoller = new TelegramCommandPoller({
      botToken: secretToken,
      allowedChatId: '123',
      logger: pino({ level: 'silent' }),
      onCommand: async () => '',
      sendReply: async () => {},
      fetchFn: ((_url: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          });
        })) as unknown as typeof fetch,
    });
    hangPoller.start();
    await new Promise((r) => setTimeout(r, 10));
    await hangPoller.stop();
    expect(aborted).toBe(true);
  });
});
