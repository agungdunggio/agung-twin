import type { ChannelAdapter } from '../channels/types.js';

export interface ReplyTimingConfig {
  minDelayMs: number;
  maxDelayMs: number;
}

export interface SendHumanReplyParams {
  channel: Pick<ChannelAdapter, 'markAsRead' | 'setTyping' | 'sendText'>;
  chatId: string;
  incomingMessageIds: string[];
  bubbles: string[];
  timing: ReplyTimingConfig;
  isCancelled: () => boolean;
}

export interface SendHumanReplyResult {
  sentBubbles: string[];
  cancelled: boolean;
}

export interface HumanReplySenderDeps {
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Simulates human-like read delay, random total response window (e.g. 10–30s),
 * typing indicator proportional to message length, and multi-bubble delivery.
 */
export class HumanReplySender {
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(deps: HumanReplySenderDeps = {}) {
    this.sleep = deps.sleep ?? defaultSleep;
    this.random = deps.random ?? Math.random;
  }

  async send(params: SendHumanReplyParams): Promise<SendHumanReplyResult> {
    const cleanBubbles = params.bubbles.map((b) => b.trim()).filter(Boolean);
    if (cleanBubbles.length === 0) {
      return { sentBubbles: [], cancelled: false };
    }

    const minMs = Math.max(0, params.timing.minDelayMs);
    const maxMs = Math.max(minMs, params.timing.maxDelayMs);
    const totalDelayMs = Math.round(minMs + this.random() * (maxMs - minMs));

    const readDelayMs = totalDelayMs > 0
      ? Math.min(totalDelayMs, Math.max(1200, Math.min(4500, Math.round(totalDelayMs * 0.2))))
      : 0;

    if (readDelayMs > 0) {
      await this.sleep(readDelayMs);
    }
    if (params.isCancelled()) {
      return { sentBubbles: [], cancelled: true };
    }

    await params.channel.markAsRead(params.chatId, params.incomingMessageIds);

    const remainingMs = Math.max(0, totalDelayMs - readDelayMs);
    const gapCount = Math.max(0, cleanBubbles.length - 1);
    const gapTotalMs = gapCount > 0 ? Math.min(Math.round(remainingMs * 0.2), gapCount * 2000) : 0;
    const perGapMs = gapCount > 0 ? Math.round(gapTotalMs / gapCount) : 0;

    const typingBudgetMs = Math.max(0, remainingMs - gapTotalMs);
    const totalChars = cleanBubbles.reduce((sum, b) => sum + b.length, 0) || 1;

    const sentBubbles: string[] = [];
    let typingActive = false;

    try {
      for (let i = 0; i < cleanBubbles.length; i += 1) {
        if (params.isCancelled()) {
          return { sentBubbles, cancelled: true };
        }

        const bubble = cleanBubbles[i]!;
        const bubbleTypingMs = Math.round((bubble.length / totalChars) * typingBudgetMs);

        if (bubbleTypingMs > 0) {
          await params.channel.setTyping(params.chatId, true);
          typingActive = true;
          await this.sleep(bubbleTypingMs);
          if (params.isCancelled()) {
            return { sentBubbles, cancelled: true };
          }
          await params.channel.setTyping(params.chatId, false);
          typingActive = false;
        }

        if (params.isCancelled()) {
          return { sentBubbles, cancelled: true };
        }

        await params.channel.sendText(params.chatId, bubble);
        sentBubbles.push(bubble);

        if (i < cleanBubbles.length - 1 && perGapMs > 0) {
          await this.sleep(perGapMs);
        }
      }

      return { sentBubbles, cancelled: false };
    } finally {
      if (typingActive) {
        await params.channel.setTyping(params.chatId, false).catch(() => undefined);
      }
    }
  }
}
