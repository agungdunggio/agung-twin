import type { IncomingMessage, PresenceEvent } from '../channels/types.js';

export const MAX_BATCH_MESSAGES = 20;
export const MAX_BATCH_MEDIA_COUNT = 5;
export const MAX_BATCH_MEDIA_BYTES = 20 * 1024 * 1024;

export interface BatchLimits {
  maxMessages?: number;
  maxMediaCount?: number;
  maxMediaBytes?: number;
}

/**
 * Bounds a message batch to at most `maxMessages` latest messages and keeps `media`
 * on at most `maxMediaCount` newest messages within `maxMediaBytes` cumulative size.
 */
export function boundBatchMessages(
  messages: IncomingMessage[],
  limits?: BatchLimits
): IncomingMessage[] {
  const maxMessages = Math.max(0, limits?.maxMessages ?? MAX_BATCH_MESSAGES);
  const maxMediaCount = Math.max(0, limits?.maxMediaCount ?? MAX_BATCH_MEDIA_COUNT);
  const maxMediaBytes = Math.max(0, limits?.maxMediaBytes ?? MAX_BATCH_MEDIA_BYTES);

  if (maxMessages === 0 || messages.length === 0) {
    return [];
  }

  const sliced = messages.length > maxMessages ? messages.slice(-maxMessages) : messages.slice();
  let remainingMediaCount = maxMediaCount;
  let totalMediaBytes = 0;

  const result = new Array<IncomingMessage>(sliced.length);
  for (let i = sliced.length - 1; i >= 0; i -= 1) {
    const msg = sliced[i]!;
    if (!msg.media) {
      result[i] = msg;
      continue;
    }

    const byteLength = msg.media.data.byteLength;
    if (remainingMediaCount > 0 && totalMediaBytes + byteLength <= maxMediaBytes) {
      remainingMediaCount -= 1;
      totalMediaBytes += byteLength;
      result[i] = msg;
    } else {
      const { media: _stripped, ...rest } = msg;
      result[i] = rest;
    }
  }

  return result;
}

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
  maxMessagesPerBatch?: number;
  maxMediaCountPerBatch?: number;
  maxMediaBytesPerBatch?: number;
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

    const batchLimits: BatchLimits = {
      maxMessages: this.options.maxMessagesPerBatch,
      maxMediaCount: this.options.maxMediaCountPerBatch,
      maxMediaBytes: this.options.maxMediaBytesPerBatch,
    };

    const existing = this.buffers.get(msg.chatId);
    if (existing) {
      existing.messages = boundBatchMessages([...existing.messages, msg], batchLimits);
      existing.timing = timing;
      this.reschedule(msg.chatId, existing);
      return;
    }

    const buffer: ChatBuffer = {
      messages: boundBatchMessages([msg], batchLimits),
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

  /**
   * Removes a revoked message from a chat's pending debounce buffer.
   * Cancels the timer and deletes the buffer when it becomes empty.
   */
  removeMessage(chatId: string, messageId: string): boolean {
    const buffer = this.buffers.get(chatId);
    if (!buffer) return false;

    const nextMessages = buffer.messages.filter((m) => m.messageId !== messageId);
    if (nextMessages.length === buffer.messages.length) {
      return false;
    }

    if (nextMessages.length === 0) {
      this.cancel(chatId);
      return true;
    }

    buffer.messages = nextMessages;
    return true;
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
