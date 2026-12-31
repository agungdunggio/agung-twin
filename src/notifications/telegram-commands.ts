import type { Logger } from 'pino';
import { sanitizeBotToken } from './telegram.js';

const DEFAULT_TELEGRAM_API_BASE_URL = 'https://api.telegram.org';
const DEFAULT_POLL_TIMEOUT_SEC = 25;
const STALE_MESSAGE_GRACE_SEC = 5;
const MIN_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;

interface TelegramMessage {
  message_id?: number;
  date?: number;
  text?: string;
  chat?: { id?: number | string };
  from?: { id?: number | string; is_bot?: boolean };
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
}

interface TelegramGetUpdatesResponse {
  ok: boolean;
  result?: TelegramUpdate[];
  description?: string;
}

export interface TelegramCommandPollerOptions {
  botToken: string;
  allowedChatId: string;
  logger: Logger;
  onCommand: (commandText: string) => Promise<string>;
  sendReply: (replyText: string) => Promise<void>;
  pollTimeoutSec?: number;
  fetchFn?: typeof fetch;
  apiBaseUrl?: string;
  now?: () => number;
}

/**
 * Normalizes Telegram remote command messages:
 * - `!cmd ...` passes through as-is
 * - `/start` maps to `!help`
 * - `/cmd[@botname] ...` maps to `!cmd ...`
 * - Non-command plain text returns `undefined`
 */
export function normalizeTelegramCommand(rawText: string): string | undefined {
  const trimmed = rawText.trim();
  if (!trimmed) return undefined;

  if (trimmed.startsWith('!')) {
    return trimmed;
  }

  if (trimmed.startsWith('/')) {
    const match = /^\/([a-zA-Z0-9_]+)(?:@[a-zA-Z0-9_]+)?(?:\s+([\s\S]*))?$/.exec(trimmed);
    if (!match) return undefined;
    const cmd = match[1]!.toLowerCase();
    const rest = match[2]?.trim() ?? '';
    if (cmd === 'start') {
      return '!help';
    }
    return rest ? `!${cmd} ${rest}` : `!${cmd}`;
  }

  return undefined;
}

/**
 * Long-polls Telegram Bot API `getUpdates` for remote owner commands restricted strictly
 * to `allowedChatId`. Never logs bot tokens, chat IDs, or message contents.
 */
export class TelegramCommandPoller {
  private readonly botToken: string;
  private readonly allowedChatId: string;
  private readonly logger: Logger;
  private readonly onCommand: (commandText: string) => Promise<string>;
  private readonly sendReply: (replyText: string) => Promise<void>;
  private readonly pollTimeoutSec: number;
  private readonly fetchFn: typeof fetch;
  private readonly endpointUrl: string;
  private readonly now: () => number;

  private stopped = true;
  private offset = 0;
  private startedAtSec = 0;
  private activeController: AbortController | null = null;
  private backoffTimer: NodeJS.Timeout | null = null;
  private backoffResolve: (() => void) | null = null;
  private loopPromise: Promise<void> | null = null;

  constructor(options: TelegramCommandPollerOptions) {
    this.botToken = options.botToken;
    this.allowedChatId = options.allowedChatId;
    this.logger = options.logger;
    this.onCommand = options.onCommand;
    this.sendReply = options.sendReply;
    this.pollTimeoutSec = options.pollTimeoutSec ?? DEFAULT_POLL_TIMEOUT_SEC;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.now = options.now ?? (() => Date.now());

    const baseUrl = (options.apiBaseUrl ?? DEFAULT_TELEGRAM_API_BASE_URL).replace(/\/+$/, '');
    this.endpointUrl = `${baseUrl}/bot${this.botToken}/getUpdates`;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.startedAtSec = Math.floor(this.now() / 1000);
    this.loopPromise = this.runLoop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.activeController) {
      this.activeController.abort();
      this.activeController = null;
    }
    if (this.backoffTimer) {
      clearTimeout(this.backoffTimer);
      this.backoffTimer = null;
    }
    if (this.backoffResolve) {
      const resolve = this.backoffResolve;
      this.backoffResolve = null;
      resolve();
    }
    if (this.loopPromise) {
      await this.loopPromise;
      this.loopPromise = null;
    }
  }

  async pollOnce(): Promise<boolean> {
    const controller = new AbortController();
    this.activeController = controller;
    const timeoutMs = (this.pollTimeoutSec + 10) * 1000;
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);

    try {
      const response = await this.fetchFn(this.endpointUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          offset: this.offset,
          timeout: this.pollTimeoutSec,
          allowed_updates: ['message'],
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        let detail = '';
        try {
          detail = sanitizeBotToken(await response.text(), this.botToken).slice(0, 300);
        } catch {
          detail = '';
        }
        this.logger.warn(
          { status: response.status, detail },
          'Telegram getUpdates polling failed'
        );
        return false;
      }

      const payload = (await response.json()) as TelegramGetUpdatesResponse;
      if (!payload.ok || !Array.isArray(payload.result)) {
        this.logger.warn('Telegram getUpdates returned unexpected payload');
        return false;
      }

      for (const update of payload.result) {
        if (controller.signal.aborted) break;
        if (typeof update.update_id === 'number' && update.update_id >= this.offset) {
          this.offset = update.update_id + 1;
        }
        await this.handleUpdate(update);
      }

      return true;
    } catch (err) {
      if (this.stopped) {
        return true;
      }
      const errName = err instanceof Error ? err.name : 'Error';
      const rawMessage = err instanceof Error ? err.message : String(err ?? '');
      const errMessage = sanitizeBotToken(rawMessage, this.botToken);
      this.logger.warn(
        { errName, errMessage },
        'Telegram getUpdates request error'
      );
      return false;
    } finally {
      clearTimeout(timer);
      if (this.activeController === controller) {
        this.activeController = null;
      }
    }
  }

  private async handleUpdate(update: TelegramUpdate): Promise<void> {
    const msg = update.message;
    if (!msg) return;

    const senderChatId = msg.chat?.id !== undefined ? String(msg.chat.id) : '';
    if (senderChatId !== this.allowedChatId) {
      this.logger.warn({ authorized: false }, 'Ignored unauthorized Telegram command update');
      return;
    }

    if (!msg.from || msg.from.is_bot !== false) {
      return;
    }

    if (
      typeof msg.date === 'number' &&
      this.startedAtSec > 0 &&
      msg.date < this.startedAtSec - STALE_MESSAGE_GRACE_SEC
    ) {
      return;
    }

    if (typeof msg.text !== 'string') {
      return;
    }

    const commandText = normalizeTelegramCommand(msg.text);
    if (!commandText) {
      return;
    }

    try {
      const reply = await this.onCommand(commandText);
      await this.sendReply(reply);
    } catch (err) {
      const errName = err instanceof Error ? err.name : 'Error';
      const errMessage = sanitizeBotToken(
        err instanceof Error ? err.message : String(err ?? ''),
        this.botToken
      );
      this.logger.warn({ errName, errMessage }, 'Failed handling authorized Telegram command');
    }
  }

  private async runLoop(): Promise<void> {
    let backoffMs = MIN_BACKOFF_MS;

    while (!this.stopped) {
      const ok = await this.pollOnce();
      if (this.stopped) break;

      if (ok) {
        backoffMs = MIN_BACKOFF_MS;
        continue;
      }

      await this.sleepWithCancel(backoffMs);
      backoffMs = Math.min(MAX_BACKOFF_MS, backoffMs * 2);
    }
  }

  private sleepWithCancel(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.backoffResolve = resolve;
      this.backoffTimer = setTimeout(() => {
        this.backoffTimer = null;
        this.backoffResolve = null;
        resolve();
      }, ms);
    });
  }
}
