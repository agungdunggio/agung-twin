import { z } from 'zod';

export const RESPONSE_MODES = ['fast', 'normal', 'slow'] as const;

export const responseModeSchema = z.enum(RESPONSE_MODES);

export type ResponseMode = z.infer<typeof responseModeSchema>;

export interface ResponseModePreset {
  mode: ResponseMode;
  label: string;
  debounceMs: number;
  debounceMaxWaitMs: number;
  replyDelayMinMs: number;
  replyDelayMaxMs: number;
  typingMsPerChar: number;
}

export const RESPONSE_MODE_PRESETS: Record<ResponseMode, ResponseModePreset> = {
  fast: {
    mode: 'fast',
    label: 'Fast',
    debounceMs: 3_500,
    debounceMaxWaitMs: 15_000,
    replyDelayMinMs: 2_000,
    replyDelayMaxMs: 6_000,
    typingMsPerChar: 120,
  },
  normal: {
    mode: 'normal',
    label: 'Normal',
    debounceMs: 12_000,
    debounceMaxWaitMs: 60_000,
    replyDelayMinMs: 10_000,
    replyDelayMaxMs: 30_000,
    typingMsPerChar: 150,
  },
  slow: {
    mode: 'slow',
    label: 'Slow',
    debounceMs: 20_000,
    debounceMaxWaitMs: 90_000,
    replyDelayMinMs: 35_000,
    replyDelayMaxMs: 90_000,
    typingMsPerChar: 185,
  },
};

export function parseResponseMode(value?: string | null): ResponseMode | undefined {
  if (!value) return undefined;
  const parsed = responseModeSchema.safeParse(value.trim().toLowerCase());
  return parsed.success ? parsed.data : undefined;
}

export function getResponseModePreset(mode: ResponseMode): ResponseModePreset {
  return RESPONSE_MODE_PRESETS[mode];
}

export interface EffectiveResponseTiming {
  mode: ResponseMode;
  debounceMs: number;
  debounceMaxWaitMs: number;
  replyDelayMinMs: number;
  replyDelayMaxMs: number;
  typingMsPerChar: number;
}

export interface ResolveResponseTimingParams {
  liveMode?: ResponseMode;
  contact?: {
    responseMode?: ResponseMode;
    debounceMs?: number;
    replyDelayMinMs?: number;
    replyDelayMaxMs?: number;
  };
  env: {
    RESPONSE_MODE: ResponseMode;
    DEBOUNCE_MS: number;
    DEBOUNCE_MAX_WAIT_MS: number;
    REPLY_DELAY_MIN_MS: number;
    REPLY_DELAY_MAX_MS: number;
  };
}

/**
 * Resolves effective timing with precedence:
 * 1. Live `!mode` override stored in `bot_state`
 * 2. Per-contact `responseMode` (plus optional per-contact overrides)
 * 3. `.env` `RESPONSE_MODE` + `.env` / per-contact timing overrides
 */
export function resolveResponseTiming(params: ResolveResponseTimingParams): EffectiveResponseTiming {
  if (params.liveMode) {
    const preset = RESPONSE_MODE_PRESETS[params.liveMode];
    return {
      mode: preset.mode,
      debounceMs: preset.debounceMs,
      debounceMaxWaitMs: preset.debounceMaxWaitMs,
      replyDelayMinMs: preset.replyDelayMinMs,
      replyDelayMaxMs: preset.replyDelayMaxMs,
      typingMsPerChar: preset.typingMsPerChar,
    };
  }

  if (params.contact?.responseMode) {
    const preset = RESPONSE_MODE_PRESETS[params.contact.responseMode];
    const replyDelayMinMs = params.contact.replyDelayMinMs ?? preset.replyDelayMinMs;
    const replyDelayMaxMs = Math.max(
      replyDelayMinMs,
      params.contact.replyDelayMaxMs ?? preset.replyDelayMaxMs
    );
    return {
      mode: preset.mode,
      debounceMs: params.contact.debounceMs ?? preset.debounceMs,
      debounceMaxWaitMs: preset.debounceMaxWaitMs,
      replyDelayMinMs,
      replyDelayMaxMs,
      typingMsPerChar: preset.typingMsPerChar,
    };
  }

  const preset = RESPONSE_MODE_PRESETS[params.env.RESPONSE_MODE];
  const replyDelayMinMs = params.contact?.replyDelayMinMs ?? params.env.REPLY_DELAY_MIN_MS;
  const replyDelayMaxMs = Math.max(
    replyDelayMinMs,
    params.contact?.replyDelayMaxMs ?? params.env.REPLY_DELAY_MAX_MS
  );

  return {
    mode: preset.mode,
    debounceMs: params.contact?.debounceMs ?? params.env.DEBOUNCE_MS,
    debounceMaxWaitMs: params.env.DEBOUNCE_MAX_WAIT_MS,
    replyDelayMinMs,
    replyDelayMaxMs,
    typingMsPerChar: preset.typingMsPerChar,
  };
}
