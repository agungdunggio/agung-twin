import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IncomingMessage } from '../src/channels/types.js';
import { MessageDebouncer } from '../src/core/debouncer.js';

function makeMsg(id: string, text: string, chatId = '628111@s.whatsapp.net'): IncomingMessage {
  return {
    channel: 'whatsapp',
    chatId,
    messageId: id,
    text,
    timestamp: Date.now(),
    isGroup: false,
  };
}

describe('MessageDebouncer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('aggregates multiple rapid bubbles into a single batch after debounceMs', async () => {
    const batches: IncomingMessage[][] = [];
    const debouncer = new MessageDebouncer({
      defaultTiming: { debounceMs: 10_000, maxWaitMs: 60_000 },
      onBatchReady: (_chatId, msgs) => {
        batches.push(msgs);
      },
    });

    debouncer.enqueue(makeMsg('m1', 'halo'));
    await vi.advanceTimersByTimeAsync(4_000);
    debouncer.enqueue(makeMsg('m2', 'lg sibuk ga?'));
    await vi.advanceTimersByTimeAsync(9_000);

    expect(batches).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(batches).toHaveLength(1);
    expect(batches[0]?.map((m) => m.text)).toEqual(['halo', 'lg sibuk ga?']);
  });

  it('extends timer when composing presence arrives while buffered', async () => {
    const batches: IncomingMessage[][] = [];
    const debouncer = new MessageDebouncer({
      defaultTiming: { debounceMs: 10_000, maxWaitMs: 60_000 },
      onBatchReady: (_chatId, msgs) => {
        batches.push(msgs);
      },
    });

    debouncer.enqueue(makeMsg('m1', 'bentar ya'));
    await vi.advanceTimersByTimeAsync(8_000);

    debouncer.handlePresence({
      channel: 'whatsapp',
      chatId: '628111@s.whatsapp.net',
      state: 'composing',
    });

    await vi.advanceTimersByTimeAsync(5_000);
    expect(batches).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(batches).toHaveLength(1);
  });

  it('respects maxWaitMs cap when typing continues indefinitely', async () => {
    const batches: IncomingMessage[][] = [];
    const debouncer = new MessageDebouncer({
      defaultTiming: { debounceMs: 10_000, maxWaitMs: 25_000 },
      onBatchReady: (_chatId, msgs) => {
        batches.push(msgs);
      },
    });

    debouncer.enqueue(makeMsg('m1', 'mulai'));
    for (let i = 0; i < 4; i += 1) {
      await vi.advanceTimersByTimeAsync(6_000);
      debouncer.handlePresence({
        channel: 'whatsapp',
        chatId: '628111@s.whatsapp.net',
        state: 'composing',
      });
    }

    await vi.advanceTimersByTimeAsync(2_000);
    expect(batches).toHaveLength(1);
  });

  it('cancels pending batch cleanly', async () => {
    const batches: IncomingMessage[][] = [];
    const debouncer = new MessageDebouncer({
      defaultTiming: { debounceMs: 10_000, maxWaitMs: 60_000 },
      onBatchReady: (_chatId, msgs) => {
        batches.push(msgs);
      },
    });

    debouncer.enqueue(makeMsg('m1', 'test'));
    expect(debouncer.hasPending('628111@s.whatsapp.net')).toBe(true);

    debouncer.cancel('628111@s.whatsapp.net');
    expect(debouncer.hasPending('628111@s.whatsapp.net')).toBe(false);

    await vi.advanceTimersByTimeAsync(15_000);
    expect(batches).toHaveLength(0);
  });

  it('removes a single buffered message and cancels timer when buffer becomes empty', async () => {
    const batches: IncomingMessage[][] = [];
    const debouncer = new MessageDebouncer({
      defaultTiming: { debounceMs: 10_000, maxWaitMs: 60_000 },
      onBatchReady: (_chatId, msgs) => {
        batches.push(msgs);
      },
    });

    debouncer.enqueue(makeMsg('m1', 'salah kirim'));
    expect(debouncer.removeMessage('628111@s.whatsapp.net', 'unknown')).toBe(false);
    expect(debouncer.removeMessage('628111@s.whatsapp.net', 'm1')).toBe(true);
    expect(debouncer.hasPending('628111@s.whatsapp.net')).toBe(false);

    await vi.advanceTimersByTimeAsync(15_000);
    expect(batches).toHaveLength(0);
  });

  it('removes only the revoked message while flushing remaining buffered messages', async () => {
    const batches: IncomingMessage[][] = [];
    const debouncer = new MessageDebouncer({
      defaultTiming: { debounceMs: 10_000, maxWaitMs: 60_000 },
      onBatchReady: (_chatId, msgs) => {
        batches.push(msgs);
      },
    });

    debouncer.enqueue(makeMsg('m1', 'typo'));
    debouncer.enqueue(makeMsg('m2', 'maksudnya halo'));
    expect(debouncer.removeMessage('628111@s.whatsapp.net', 'm1')).toBe(true);
    expect(debouncer.hasPending('628111@s.whatsapp.net')).toBe(true);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(batches).toHaveLength(1);
    expect(batches[0]?.map((m) => m.messageId)).toEqual(['m2']);
  });
});
