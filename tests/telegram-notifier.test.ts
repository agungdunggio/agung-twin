import { PassThrough } from 'node:stream';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadEnv } from '../src/config/env.js';
import { LOGGER_REDACT_PATHS } from '../src/config/logger.js';
import {
  CompositeOwnerAlertNotifier,
  TelegramAlertNotifier,
  sanitizeBotToken,
  truncateTelegramText,
} from '../src/notifications/telegram.js';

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

describe('Telegram env & logger redaction', () => {
  const originalToken = process.env.TELEGRAM_BOT_TOKEN;
  const originalChatId = process.env.TELEGRAM_CHAT_ID;

  afterEach(() => {
    if (originalToken === undefined) {
      delete process.env.TELEGRAM_BOT_TOKEN;
    } else {
      process.env.TELEGRAM_BOT_TOKEN = originalToken;
    }
    if (originalChatId === undefined) {
      delete process.env.TELEGRAM_CHAT_ID;
    } else {
      process.env.TELEGRAM_CHAT_ID = originalChatId;
    }
  });

  it('validates paired TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in loadEnv', () => {
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_CHAT_ID;
    const unsetEnv = loadEnv({ requireAiKey: false });
    expect(unsetEnv.TELEGRAM_BOT_TOKEN).toBeUndefined();
    expect(unsetEnv.TELEGRAM_CHAT_ID).toBeUndefined();

    process.env.TELEGRAM_BOT_TOKEN = '   ';
    process.env.TELEGRAM_CHAT_ID = '';
    const emptyEnv = loadEnv({ requireAiKey: false });
    expect(emptyEnv.TELEGRAM_BOT_TOKEN).toBeUndefined();
    expect(emptyEnv.TELEGRAM_CHAT_ID).toBeUndefined();

    process.env.TELEGRAM_BOT_TOKEN = ' 123456:secret-token ';
    process.env.TELEGRAM_CHAT_ID = ' 987654321 ';
    const pairedEnv = loadEnv({ requireAiKey: false });
    expect(pairedEnv.TELEGRAM_BOT_TOKEN).toBe('123456:secret-token');
    expect(pairedEnv.TELEGRAM_CHAT_ID).toBe('987654321');

    process.env.TELEGRAM_BOT_TOKEN = '123456:secret-token';
    delete process.env.TELEGRAM_CHAT_ID;
    expect(() => loadEnv({ requireAiKey: false })).toThrow(/TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID/);

    delete process.env.TELEGRAM_BOT_TOKEN;
    process.env.TELEGRAM_CHAT_ID = '987654321';
    expect(() => loadEnv({ requireAiKey: false })).toThrow(/TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID/);
  });

  it('redacts TELEGRAM_BOT_TOKEN, botToken, and TELEGRAM_CHAT_ID in Pino logs', () => {
    const { logger, getLogs } = createCapturedLogger();
    logger.info(
      {
        TELEGRAM_BOT_TOKEN: '123456:secret-token',
        TELEGRAM_CHAT_ID: '987654321',
        nested: {
          botToken: '123456:nested-secret',
        },
        safeField: 'visible',
      },
      'telegram config check'
    );

    const logs = getLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]?.TELEGRAM_BOT_TOKEN).toBe('[REDACTED]');
    expect(logs[0]?.TELEGRAM_CHAT_ID).toBe('[REDACTED]');
    expect((logs[0]?.nested as Record<string, unknown>)?.botToken).toBe('[REDACTED]');
    expect(logs[0]?.safeField).toBe('visible');
  });
});

describe('TelegramAlertNotifier & CompositeOwnerAlertNotifier', () => {
  it('posts plain-text sendMessage payload and truncates messages over 4096 chars', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const notifier = new TelegramAlertNotifier({
      botToken: '111:secret-bot-token',
      chatId: '999888777',
      logger: pino({ level: 'silent' }),
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    await notifier.notify('Halo _owner_ *test*');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.telegram.org/bot111:secret-bot-token/sendMessage');
    expect(init.method).toBe('POST');
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toEqual({
      chat_id: '999888777',
      text: 'Halo _owner_ *test*',
      disable_web_page_preview: true,
    });
    expect(body).not.toHaveProperty('parse_mode');

    const longText = 'x'.repeat(4200);
    expect(truncateTelegramText(longText)).toHaveLength(4096);
    expect(truncateTelegramText(longText).endsWith('...')).toBe(true);
    await notifier.notify(longText);
    const secondBody = JSON.parse(
      String((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body)
    ) as { text: string };
    expect(secondBody.text).toHaveLength(4096);
    expect(secondBody.text.endsWith('...')).toBe(true);
  });

  it('handles non-OK HTTP responses, network errors with token in message, and timeouts without throwing', async () => {
    const { logger, getLogs } = createCapturedLogger();
    const secretToken = '123456:ULTRA_SECRET_TOKEN';
    expect(sanitizeBotToken(`https://api.telegram.org/bot${secretToken}/sendMessage`, secretToken)).toBe(
      'https://api.telegram.org/bot[REDACTED]/sendMessage'
    );

    const httpErrNotifier = new TelegramAlertNotifier({
      botToken: secretToken,
      chatId: '12345',
      logger,
      fetchFn: (async () =>
        new Response(`Unauthorized bot${secretToken}`, { status: 401 })) as unknown as typeof fetch,
    });
    await expect(httpErrNotifier.notify('alert 1')).resolves.toBeUndefined();

    const networkErrNotifier = new TelegramAlertNotifier({
      botToken: secretToken,
      chatId: '12345',
      logger,
      fetchFn: (async () => {
        throw new Error(`request to https://api.telegram.org/bot${secretToken}/sendMessage failed`);
      }) as unknown as typeof fetch,
    });
    await expect(networkErrNotifier.notify('alert 2')).resolves.toBeUndefined();

    const timeoutNotifier = new TelegramAlertNotifier({
      botToken: secretToken,
      chatId: '12345',
      logger,
      timeoutMs: 10,
      fetchFn: ((_url: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }));
          });
        })) as unknown as typeof fetch,
    });
    await expect(timeoutNotifier.notify('alert 3')).resolves.toBeUndefined();

    const logs = getLogs();
    expect(logs).toHaveLength(3);
    const serialized = JSON.stringify(logs);
    expect(serialized).not.toContain(secretToken);
    expect(logs[2]?.timedOut).toBe(true);
  });

  it('CompositeOwnerAlertNotifier fans out to all sinks and isolates sink failures', async () => {
    const delivered: string[] = [];
    const { logger, getLogs } = createCapturedLogger();

    const composite = new CompositeOwnerAlertNotifier(
      [
        {
          name: 'failing-sink',
          notifier: {
            notify: async () => {
              throw new Error('sink down');
            },
          },
        },
        {
          name: 'healthy-sink',
          notifier: {
            notify: async (msg) => {
              delivered.push(msg);
            },
          },
        },
      ],
      logger
    );

    await expect(composite.notify('🚨 Alert penting')).resolves.toBeUndefined();
    expect(delivered).toEqual(['🚨 Alert penting']);
    const logs = getLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]?.sink).toBe('failing-sink');
  });
});
