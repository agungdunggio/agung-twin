import type { Logger } from 'pino';

export interface OwnerAlertNotifier {
  notify(message: string): Promise<void>;
}

export interface TelegramNotifierOptions {
  botToken: string;
  chatId: string;
  logger: Logger;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  apiBaseUrl?: string;
}

const DEFAULT_TELEGRAM_API_BASE_URL = 'https://api.telegram.org';
const DEFAULT_TELEGRAM_TIMEOUT_MS = 10_000;
const TELEGRAM_MAX_TEXT_LENGTH = 4096;

/**
 * Strips any occurrence of the bot token from diagnostic strings before logging.
 */
export function sanitizeBotToken(value: string, token: string): string {
  if (!token) return value;
  return value.split(token).join('[REDACTED]');
}

/**
 * Truncates alert messages to Telegram Bot API's 4096-character limit.
 */
export function truncateTelegramText(text: string): string {
  if (text.length <= TELEGRAM_MAX_TEXT_LENGTH) return text;
  return `${text.slice(0, TELEGRAM_MAX_TEXT_LENGTH - 3)}...`;
}

/**
 * Sends owner escalation alerts to a Telegram chat via Bot API sendMessage using built-in fetch().
 * Never throws so Telegram network/API errors cannot interrupt WhatsApp message processing.
 */
export class TelegramAlertNotifier implements OwnerAlertNotifier {
  private readonly botToken: string;
  private readonly chatId: string;
  private readonly logger: Logger;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly endpointUrl: string;

  constructor(options: TelegramNotifierOptions) {
    this.botToken = options.botToken;
    this.chatId = options.chatId;
    this.logger = options.logger;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TELEGRAM_TIMEOUT_MS;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    const baseUrl = (options.apiBaseUrl ?? DEFAULT_TELEGRAM_API_BASE_URL).replace(/\/+$/, '');
    this.endpointUrl = `${baseUrl}/bot${this.botToken}/sendMessage`;
  }

  async notify(message: string): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, this.timeoutMs);

    try {
      const response = await this.fetchFn(this.endpointUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          chat_id: this.chatId,
          text: truncateTelegramText(message),
          disable_web_page_preview: true,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        let detail = '';
        try {
          detail = sanitizeBotToken((await response.text()).slice(0, 300), this.botToken);
        } catch {
          detail = '';
        }
        this.logger.warn(
          { status: response.status, detail },
          'Telegram alert delivery failed'
        );
      }
    } catch (err) {
      const errName = err instanceof Error ? err.name : 'Error';
      const rawMessage = err instanceof Error ? err.message : String(err ?? '');
      const errMessage = sanitizeBotToken(rawMessage, this.botToken);
      const timedOut = controller.signal.aborted;
      this.logger.warn(
        { errName, errMessage, timedOut },
        'Telegram alert request failed'
      );
    } finally {
      clearTimeout(timer);
    }
  }
}

export interface AlertSink {
  name: string;
  notifier: OwnerAlertNotifier;
}

/**
 * Fans out owner escalation alerts across all configured sinks (e.g. Note-to-Self + Telegram)
 * without letting a single sink failure block the others.
 */
export class CompositeOwnerAlertNotifier implements OwnerAlertNotifier {
  constructor(
    private readonly sinks: AlertSink[],
    private readonly logger: Logger
  ) {}

  async notify(message: string): Promise<void> {
    const results = await Promise.allSettled(
      this.sinks.map((sink) => sink.notifier.notify(message))
    );

    results.forEach((result, idx) => {
      if (result.status === 'rejected') {
        const sinkName = this.sinks[idx]?.name ?? 'unknown';
        this.logger.warn(
          { sink: sinkName, err: result.reason },
          'Owner alert sink failed'
        );
      }
    });
  }
}
