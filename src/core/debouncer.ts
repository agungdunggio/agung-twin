import type { IncomingMessage, PresenceEvent } from '../channels/types.js';

export interface DebounceTiming {
  debounceMs: number;
  maxWaitMs: number;
}

interface ChatBuffer {
  messages: IncomingMessage[];
  firstMessageAt: number;
  timer: NodeJS.Timeout | null;
  timing: DebounceTiming;
}

export interface MessageDebouncerOptions {
  defaultTiming: DebounceTiming;
  onBatchReady: (chatId: string, messages: IncomingMessage[]) => Promise<void> | void;
  onError?: (err: unknown, chatId: string) => void;
  now?: () => number;
}

/**
 * Buffers consecutive bubbles from a contact until they pause typing/sending,
 * capped by `maxWaitMs` so continuous typing cannot starve a reply forever.
 */
export class MessageDebouncer {
  private readonly buffers = new Map<string, ChatBuffer>();
  private readonly now: () => number;

  constructor(private readonly options: MessageDebouncerOptions) {
    this.now = options.now ?? (() => Date.now());
  }

  enqueue(msg: IncomingMessage, timingOverride?: Partial<DebounceTiming>): void {
    const timing: DebounceTiming = {
      debounceMs: timingOverride?.debounceMs ?? this.options.defaultTiming.debounceMs,
      maxWaitMs: timingOverride?.maxWaitMs ?? this.options.defaultTiming.maxWaitMs,
    };

    const existing = this.buffers.get(msg.chatId);
    if (existing) {
      existing.messages.push(msg);
      existing.timing = timing;
      this.reschedule(msg.chatId, existing);
      return;
    }

    const buffer: ChatBuffer = {
      messages: [msg],
      firstMessageAt: this.now(),
      timer: null,
      timing,
    };
    this.buffers.set(msg.chatId, buffer);
    this.reschedule(msg.chatId, buffer);
  }

  handlePresence(event: PresenceEvent): void {
    if (event.state !== 'composing' && event.state !== 'recording') {
      return;
    }

    const buffer = this.buffers.get(event.chatId);
    if (!buffer || buffer.messages.length === 0) {
      return;
    }

    this.reschedule(event.chatId, buffer);
  }

  cancel(chatId: string): void {
    const buffer = this.buffers.get(chatId);
    if (!buffer) return;
    if (buffer.timer) clearTimeout(buffer.timer);
    this.buffers.delete(chatId);
  }

  hasPending(chatId: string): boolean {
    return this.buffers.has(chatId);
  }

  clearAll(): void {
    for (const chatId of [...this.buffers.keys()]) {
      this.cancel(chatId);
    }
  }

  private reschedule(chatId: string, buffer: ChatBuffer): void {
    if (buffer.timer) {
      clearTimeout(buffer.timer);
    }

    const elapsed = this.now() - buffer.firstMessageAt;
    const remainingMax = Math.max(0, buffer.timing.maxWaitMs - elapsed);
    const delay = Math.min(buffer.timing.debounceMs, remainingMax);

    buffer.timer = setTimeout(() => {
      void this.flush(chatId);
    }, delay);
  }

  private async flush(chatId: string): Promise<void> {
    const buffer = this.buffers.get(chatId);
    if (!buffer) return;
    this.buffers.delete(chatId);

    try {
      await this.options.onBatchReady(chatId, buffer.messages);
    } catch (err) {
      this.options.onError?.(err, chatId);
    }
  }
}
