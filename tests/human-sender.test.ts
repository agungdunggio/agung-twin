import { describe, expect, it } from 'vitest';
import { HumanReplySender } from '../src/core/human-sender.js';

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
});
