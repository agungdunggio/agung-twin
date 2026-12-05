import { afterEach, describe, expect, it } from 'vitest';
import { loadEnv } from '../src/config/env.js';
import {
  parseResponseMode,
  resolveResponseTiming,
  RESPONSE_MODE_PRESETS,
} from '../src/core/response-mode.js';

describe('response-mode presets & resolution', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('defines exact presets for fast, normal, and slow modes', () => {
    expect(RESPONSE_MODE_PRESETS.fast).toMatchObject({
      debounceMs: 3_500,
      debounceMaxWaitMs: 15_000,
      replyDelayMinMs: 2_000,
      replyDelayMaxMs: 6_000,
      typingMsPerChar: 120,
    });
    expect(RESPONSE_MODE_PRESETS.normal).toMatchObject({
      debounceMs: 12_000,
      debounceMaxWaitMs: 60_000,
      replyDelayMinMs: 10_000,
      replyDelayMaxMs: 30_000,
      typingMsPerChar: 150,
    });
    expect(RESPONSE_MODE_PRESETS.slow).toMatchObject({
      debounceMs: 20_000,
      debounceMaxWaitMs: 90_000,
      replyDelayMinMs: 35_000,
      replyDelayMaxMs: 90_000,
      typingMsPerChar: 185,
    });
  });

  it('parses response modes case-insensitively and rejects invalid strings', () => {
    expect(parseResponseMode(' FAST ')).toBe('fast');
    expect(parseResponseMode('Normal')).toBe('normal');
    expect(parseResponseMode('slow')).toBe('slow');
    expect(parseResponseMode('turbo')).toBeUndefined();
    expect(parseResponseMode(undefined)).toBeUndefined();
  });

  it('applies precedence: liveMode > contact.responseMode > env', () => {
    const env = {
      RESPONSE_MODE: 'normal' as const,
      DEBOUNCE_MS: 12_000,
      DEBOUNCE_MAX_WAIT_MS: 60_000,
      REPLY_DELAY_MIN_MS: 10_000,
      REPLY_DELAY_MAX_MS: 30_000,
    };

    // Live mode overrides both contact.responseMode and env
    const live = resolveResponseTiming({
      liveMode: 'fast',
      contact: { responseMode: 'slow', debounceMs: 25_000 },
      env,
    });
    expect(live).toEqual({
      mode: 'fast',
      debounceMs: 3_500,
      debounceMaxWaitMs: 15_000,
      replyDelayMinMs: 2_000,
      replyDelayMaxMs: 6_000,
      typingMsPerChar: 120,
    });

    // Contact responseMode overrides env when liveMode is unset
    const perContact = resolveResponseTiming({
      contact: { responseMode: 'slow', replyDelayMinMs: 40_000 },
      env,
    });
    expect(perContact).toEqual({
      mode: 'slow',
      debounceMs: 20_000,
      debounceMaxWaitMs: 90_000,
      replyDelayMinMs: 40_000,
      replyDelayMaxMs: 90_000,
      typingMsPerChar: 185,
    });

    // Falls back to env when neither liveMode nor contact.responseMode is set
    const fromEnv = resolveResponseTiming({
      contact: { debounceMs: 8_000 },
      env,
    });
    expect(fromEnv).toEqual({
      mode: 'normal',
      debounceMs: 8_000,
      debounceMaxWaitMs: 60_000,
      replyDelayMinMs: 10_000,
      replyDelayMaxMs: 30_000,
      typingMsPerChar: 150,
    });
  });

  it('loads RESPONSE_MODE defaults via loadEnv and allows partial overrides', () => {
    delete process.env.DEBOUNCE_MS;
    delete process.env.DEBOUNCE_MAX_WAIT_MS;
    delete process.env.REPLY_DELAY_MIN_MS;
    delete process.env.REPLY_DELAY_MAX_MS;

    process.env.RESPONSE_MODE = 'fast';
    const fastEnv = loadEnv({ requireAiKey: false });
    expect(fastEnv.RESPONSE_MODE).toBe('fast');
    expect(fastEnv.DEBOUNCE_MS).toBe(3_500);
    expect(fastEnv.DEBOUNCE_MAX_WAIT_MS).toBe(15_000);
    expect(fastEnv.REPLY_DELAY_MIN_MS).toBe(2_000);
    expect(fastEnv.REPLY_DELAY_MAX_MS).toBe(6_000);

    process.env.RESPONSE_MODE = 'slow';
    process.env.DEBOUNCE_MS = '25000';
    const slowEnv = loadEnv({ requireAiKey: false });
    expect(slowEnv.RESPONSE_MODE).toBe('slow');
    expect(slowEnv.DEBOUNCE_MS).toBe(25_000);
    expect(slowEnv.REPLY_DELAY_MIN_MS).toBe(35_000);
    expect(slowEnv.REPLY_DELAY_MAX_MS).toBe(90_000);
  });
});
