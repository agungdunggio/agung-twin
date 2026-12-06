import { describe, expect, it } from 'vitest';
import {
  estimateTypingDurationMs,
  HumanReplySender,
  MAX_TYPING_MS,
  MIN_TYPING_MS,
} from '../src/core/human-sender.js';

describe('HumanReplySender', () => {
  it('stays within [minDelayMs, maxDelayMs], marks read, toggles typing, and sends bubbles in order', async () => {
    const events: string[] = [];
    let sleptTotal = 0;

    const sender = new HumanReplySender({
      random: () => 0.5, // midpoint -> 20_000ms
      sleep: async (ms) => {
        sleptTotal += ms;
      },
    });

    const result = await sender.send({
      channel: {
        markAsRead: async (_chatId, ids) => {
          events.push(`read:${ids.join(',')}`);
        },
        setTyping: async (_chatId, isTyping) => {
          events.push(`typing:${isTyping}`);
        },
        sendText: async (_chatId, text) => {
          events.push(`send:${text}`);
          return `id-${text}`;
        },
      },
      chatId: '628111@s.whatsapp.net',
      incomingMessageIds: ['m1', 'm2'],
      bubbles: ['iya bentar', 'lg di jalan nih'],
      timing: { minDelayMs: 10_000, maxDelayMs: 30_000 },
      isCancelled: () => false,
    });

    expect(result.cancelled).toBe(false);
    expect(result.sentBubbles).toEqual(['iya bentar', 'lg di jalan nih']);
    expect(sleptTotal).toBeGreaterThanOrEqual(19_990);
    expect(sleptTotal).toBeLessThanOrEqual(20_010);
    expect(events).toEqual([
      'read:m1,m2',
      'typing:true',
      'typing:false',
      'send:iya bentar',
      'typing:true',
      'typing:false',
      'send:lg di jalan nih',
    ]);
  });

  it('aborts mid-sequence and resets typing to false when cancelled', async () => {
    const events: string[] = [];
    let cancelled = false;

    const sender = new HumanReplySender({
      random: () => 0,
      sleep: async () => {
        if (events.includes('typing:true')) {
          cancelled = true;
        }
      },
    });

    const result = await sender.send({
      channel: {
        markAsRead: async () => {
          events.push('read');
        },
        setTyping: async (_chatId, isTyping) => {
          events.push(`typing:${isTyping}`);
        },
        sendText: async (_chatId, text) => {
          events.push(`send:${text}`);
          return 'id';
        },
      },
      chatId: '628111@s.whatsapp.net',
      incomingMessageIds: ['m1'],
      bubbles: ['bubble 1', 'bubble 2'],
      timing: { minDelayMs: 10_000, maxDelayMs: 30_000 },
      isCancelled: () => cancelled,
    });

    expect(result.cancelled).toBe(true);
    expect(result.sentBubbles).toEqual([]);
    expect(events).toEqual(['read', 'typing:true', 'typing:false']);
  });

  it('scales typing duration with word/char length and clamps to [700ms, 6500ms]', () => {
    const oneWord = estimateTypingDurationMs('iya', { random: () => 0.5 });
    const medium = estimateTypingDurationMs('bentar ya lagi di jalan nih', { random: () => 0.5 });
    const veryLong = estimateTypingDurationMs('a '.repeat(80), { random: () => 0.5 });

    expect(oneWord).toBeGreaterThanOrEqual(MIN_TYPING_MS);
    expect(oneWord).toBeLessThanOrEqual(1_100);
    expect(medium).toBeGreaterThan(oneWord);
    expect(medium).toBeLessThan(MAX_TYPING_MS);
    expect(veryLong).toBe(MAX_TYPING_MS);

    const fast = estimateTypingDurationMs('oke siap nanti kabarin ya', {
      msPerChar: 120,
      random: () => 0.5,
    });
    const slow = estimateTypingDurationMs('oke siap nanti kabarin ya', {
      msPerChar: 185,
      random: () => 0.5,
    });
    expect(fast).toBeLessThan(slow);
  });

  it('keeps 1-word typing brief (~0.8s) and puts remaining wait into pre-read delay', async () => {
    const timeline: Array<{ phase: string; ms?: number }> = [];
    let readDone = false;
    let typingStarted = false;
    let typingMs = 0;
    let preReadMs = 0;

    const sender = new HumanReplySender({
      random: () => 0.5,
      sleep: async (ms) => {
        timeline.push({ phase: 'sleep', ms });
        if (!readDone) {
          preReadMs += ms;
        } else if (typingStarted) {
          typingMs += ms;
        }
      },
    });

    const result = await sender.send({
      channel: {
        markAsRead: async () => {
          readDone = true;
          timeline.push({ phase: 'read' });
        },
        setTyping: async (_chatId, isTyping) => {
          typingStarted = isTyping;
          timeline.push({ phase: `typing:${isTyping}` });
        },
        sendText: async (_chatId, text) => {
          timeline.push({ phase: `send:${text}` });
          return 'out-1';
        },
      },
      chatId: '628111@s.whatsapp.net',
      incomingMessageIds: ['m1'],
      bubbles: ['iya'],
      timing: { minDelayMs: 10_000, maxDelayMs: 30_000, typingMsPerChar: 150 },
      isCancelled: () => false,
    });

    expect(result.cancelled).toBe(false);
    expect(typingMs).toBeGreaterThanOrEqual(700);
    expect(typingMs).toBeLessThanOrEqual(1_100);
    expect(preReadMs).toBeGreaterThan(15_000);
    expect(timeline.findIndex((e) => e.phase === 'read')).toBeGreaterThan(0);
  });

  it('forwards replyToMessageIds aligned with non-empty bubbles and aborts on post-read cancel', async () => {
    const sentCalls: Array<{ text: string; quotedMessageId?: string }> = [];

    const sender = new HumanReplySender({
      random: () => 0.5,
      sleep: async () => undefined,
    });

    const result = await sender.send({
      channel: {
        markAsRead: async () => undefined,
        setTyping: async () => undefined,
        sendText: async (_chatId, text, options) => {
          sentCalls.push({ text, quotedMessageId: options?.quotedMessageId });
          return `out-${sentCalls.length}`;
        },
      },
      chatId: '628111@s.whatsapp.net',
      incomingMessageIds: ['m1', 'm2'],
      bubbles: ['   ', 'iya betul', 'nanti aja'],
      replyToMessageIds: ['m1', 'm2', undefined],
      timing: { minDelayMs: 2_000, maxDelayMs: 6_000, typingMsPerChar: 120 },
      isCancelled: () => false,
    });

    expect(sentCalls).toEqual([
      { text: 'iya betul', quotedMessageId: 'm2' },
      { text: 'nanti aja', quotedMessageId: undefined },
    ]);
    expect(result.sentRecords).toEqual([
      { text: 'iya betul', quotedMessageId: 'm2', messageId: 'out-1' },
      { text: 'nanti aja', quotedMessageId: undefined, messageId: 'out-2' },
    ]);

    const events: string[] = [];
    let cancelled = false;
    const cancelSender = new HumanReplySender({
      random: () => 0.5,
      sleep: async () => {
        if (events.includes('read')) {
          cancelled = true;
        }
      },
    });

    const cancelResult = await cancelSender.send({
      channel: {
        markAsRead: async () => {
          events.push('read');
        },
        setTyping: async (_chatId, isTyping) => {
          events.push(`typing:${isTyping}`);
        },
        sendText: async () => {
          events.push('send');
          return 'id';
        },
      },
      chatId: '628111@s.whatsapp.net',
      incomingMessageIds: ['m1'],
      bubbles: ['halo'],
      timing: { minDelayMs: 10_000, maxDelayMs: 10_000 },
      isCancelled: () => cancelled,
    });

    expect(cancelResult.cancelled).toBe(true);
    expect(events).toEqual(['read']);
  });

  it('uses resolveQuotedMessageId dynamically right before sendText and records it in sentRecords', async () => {
    const sentCalls: Array<{ text: string; quotedMessageId?: string }> = [];
    let newerMessageArrived = false;

    const sender = new HumanReplySender({
      random: () => 0.5,
      sleep: async () => {
        newerMessageArrived = true;
      },
    });

    const result = await sender.send({
      channel: {
        markAsRead: async () => undefined,
        setTyping: async () => undefined,
        sendText: async (_chatId, text, options) => {
          sentCalls.push({ text, quotedMessageId: options?.quotedMessageId });
          return `out-${sentCalls.length}`;
        },
      },
      chatId: '628111@s.whatsapp.net',
      incomingMessageIds: ['m1'],
      bubbles: ['lgi d rmh'],
      resolveQuotedMessageId: (bubbleIndex, initialQuotedMessageId) => {
        if (initialQuotedMessageId) return initialQuotedMessageId;
        return bubbleIndex === 0 && newerMessageArrived ? 'm1' : undefined;
      },
      timing: { minDelayMs: 2_000, maxDelayMs: 2_000, typingMsPerChar: 120 },
      isCancelled: () => false,
    });

    expect(sentCalls).toEqual([{ text: 'lgi d rmh', quotedMessageId: 'm1' }]);
    expect(result.sentRecords).toEqual([{ text: 'lgi d rmh', quotedMessageId: 'm1', messageId: 'out-1' }]);
  });
});
