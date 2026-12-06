import type { ChannelAdapter } from '../channels/types.js';

export const MIN_TYPING_MS = 700;
export const MAX_TYPING_MS = 6_500;
export const DEFAULT_TYPING_MS_PER_CHAR = 150;

export interface ReplyTimingConfig {
  minDelayMs: number;
  maxDelayMs: number;
  typingMsPerChar?: number;
}

export interface EstimateTypingOptions {
  msPerChar?: number;
  random?: () => number;
}

/**
 * Estimates realistic mobile typing duration (~45-55 WPM) from character & word count,
 * clamped to [700ms, 6500ms] per bubble with +/-12% jitter.
 */
export function estimateTypingDurationMs(text: string, options: EstimateTypingOptions = {}): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;

  const chars = trimmed.length;
  const words = trimmed.split(/\s+/).filter(Boolean).length;
  const msPerChar = options.msPerChar ?? DEFAULT_TYPING_MS_PER_CHAR;
  const rand = options.random ?? Math.random;

  const baseMs = 250 + chars * msPerChar + words * Math.round(msPerChar * 0.75);
  const jitter = 0.88 + rand() * 0.24;
  return Math.max(MIN_TYPING_MS, Math.min(MAX_TYPING_MS, Math.round(baseMs * jitter)));
}

export interface SendHumanReplyParams {
  channel: Pick<ChannelAdapter, 'markAsRead' | 'setTyping' | 'sendText'>;
  chatId: string;
  incomingMessageIds: string[];
  bubbles: string[];
  replyToMessageIds?: Array<string | undefined>;
  resolveQuotedMessageId?: (bubbleIndex: number, initialQuotedMessageId?: string) => string | undefined;
  timing: ReplyTimingConfig;
  isCancelled: () => boolean;
}

export interface SentBubbleRecord {
  text: string;
  quotedMessageId?: string;
  messageId?: string;
}

export interface SendHumanReplyResult {
  sentBubbles: string[];
  sentRecords?: SentBubbleRecord[];
  cancelled: boolean;
}

export interface HumanReplySenderDeps {
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Simulates human-like unread pre-read delay, mark-as-read + short post-read pause,
 * realistic word/char-based typing indicator, and multi-bubble delivery.
 */
export class HumanReplySender {
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(deps: HumanReplySenderDeps = {}) {
    this.sleep = deps.sleep ?? defaultSleep;
    this.random = deps.random ?? Math.random;
  }

  async send(params: SendHumanReplyParams): Promise<SendHumanReplyResult> {
    const items = params.bubbles
      .map((raw, idx) => ({
        text: raw.trim(),
        quotedMessageId: params.replyToMessageIds?.[idx],
      }))
      .filter((item) => Boolean(item.text));

    if (items.length === 0) {
      return { sentBubbles: [], sentRecords: [], cancelled: false };
    }

    const minMs = Math.max(0, params.timing.minDelayMs);
    const maxMs = Math.max(minMs, params.timing.maxDelayMs);
    const totalDelayMs = Math.round(minMs + this.random() * (maxMs - minMs));

    const gapCount = Math.max(0, items.length - 1);
    let preReadDelayMs = 0;
    let postReadPauseMs = 0;
    let perGapMs = 0;
    let bubbleTypingDurations: number[] = items.map(() => 0);

    if (totalDelayMs > 0) {
      const msPerChar = params.timing.typingMsPerChar ?? DEFAULT_TYPING_MS_PER_CHAR;
      bubbleTypingDurations = items.map((item) =>
        estimateTypingDurationMs(item.text, { msPerChar, random: this.random })
      );
      const totalTypingMs = bubbleTypingDurations.reduce((sum, ms) => sum + ms, 0);
      perGapMs = gapCount > 0 ? Math.round(500 + this.random() * 700) : 0;
      const gapTotalMs = gapCount * perGapMs;
      const idealPostReadPauseMs = Math.round(600 + this.random() * 1000);
      const activeMs = idealPostReadPauseMs + totalTypingMs + gapTotalMs;

      if (totalDelayMs >= activeMs) {
        preReadDelayMs = totalDelayMs - activeMs;
        postReadPauseMs = idealPostReadPauseMs;
      } else {
        preReadDelayMs = Math.min(800, Math.round(totalDelayMs * 0.15));
        postReadPauseMs = Math.min(500, Math.round(totalDelayMs * 0.1));
      }
    }

    if (preReadDelayMs > 0) {
      await this.sleep(preReadDelayMs);
    }
    if (params.isCancelled()) {
      return { sentBubbles: [], sentRecords: [], cancelled: true };
    }

    await params.channel.markAsRead(params.chatId, params.incomingMessageIds);
    if (params.isCancelled()) {
      return { sentBubbles: [], sentRecords: [], cancelled: true };
    }

    if (postReadPauseMs > 0) {
      await this.sleep(postReadPauseMs);
    }
    if (params.isCancelled()) {
      return { sentBubbles: [], sentRecords: [], cancelled: true };
    }

    const sentBubbles: string[] = [];
    const sentRecords: SentBubbleRecord[] = [];
    let typingActive = false;

    try {
      for (let i = 0; i < items.length; i += 1) {
        if (params.isCancelled()) {
          return { sentBubbles, sentRecords, cancelled: true };
        }

        const item = items[i]!;
        const bubbleTypingMs = bubbleTypingDurations[i] ?? 0;

        if (bubbleTypingMs > 0) {
          await params.channel.setTyping(params.chatId, true);
          typingActive = true;
          await this.sleep(bubbleTypingMs);
          if (params.isCancelled()) {
            return { sentBubbles, sentRecords, cancelled: true };
          }
          await params.channel.setTyping(params.chatId, false);
          typingActive = false;
        }

        if (params.isCancelled()) {
          return { sentBubbles, sentRecords, cancelled: true };
        }

        const effectiveQuotedMessageId = params.resolveQuotedMessageId
          ? params.resolveQuotedMessageId(i, item.quotedMessageId)
          : item.quotedMessageId;
        const sendOptions = effectiveQuotedMessageId
          ? { quotedMessageId: effectiveQuotedMessageId }
          : undefined;
        const messageId = await params.channel.sendText(params.chatId, item.text, sendOptions);
        sentBubbles.push(item.text);
        sentRecords.push({
          text: item.text,
          quotedMessageId: effectiveQuotedMessageId,
          messageId,
        });

        if (i < items.length - 1 && perGapMs > 0) {
          await this.sleep(perGapMs);
        }
      }

      return { sentBubbles, sentRecords, cancelled: false };
    } finally {
      if (typingActive) {
        await params.channel.setTyping(params.chatId, false).catch(() => undefined);
      }
    }
  }
}
