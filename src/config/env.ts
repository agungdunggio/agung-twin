import 'dotenv/config';
import { z } from 'zod';
import {
  RESPONSE_MODE_PRESETS,
  responseModeSchema,
  type ResponseMode,
} from '../core/response-mode.js';

export const geminiSafetyThresholdSchema = z.enum([
  'OFF',
  'BLOCK_NONE',
  'BLOCK_ONLY_HIGH',
  'BLOCK_MEDIUM_AND_ABOVE',
  'BLOCK_LOW_AND_ABOVE',
]);

export type GeminiSafetyThreshold = z.infer<typeof geminiSafetyThresholdSchema>;

const optionalInt = (min: number) =>
  z.preprocess(
    (v) => (v === '' || v === undefined ? undefined : v),
    z.coerce.number().int().min(min).optional()
  );

const optionalNonEmptyString = z.preprocess(
  (v) => {
    if (typeof v !== 'string') return v;
    const trimmed = v.trim();
    return trimmed === '' ? undefined : trimmed;
  },
  z.string().min(1).optional()
);

const optionalDefaultString = (defaultValue: string) =>
  z.preprocess(
    (v) => {
      if (v === undefined) return undefined;
      if (typeof v !== 'string') return v;
      const trimmed = v.trim();
      return trimmed === '' ? undefined : trimmed;
    },
    z.string().min(1).default(defaultValue)
  );

const baseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  AI_PROVIDER: z.enum(['gemini']).default('gemini'),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().min(1).default('gemini-3-flash-preview'),
  GEMINI_FALLBACK_MODELS: z.string().default('gemini-3.1-flash-lite,gemini-flash-latest'),
  GEMINI_SAFETY_THRESHOLD: z.preprocess(
    (v) => (v === '' || v === undefined ? undefined : v),
    geminiSafetyThresholdSchema.default('OFF')
  ),

  GROQ_API_KEY: optionalNonEmptyString,
  GROQ_MODEL: optionalDefaultString('llama-3.3-70b-versatile'),
  GROQ_FALLBACK_MODELS: z.string().default('llama-3.1-8b-instant'),

  OPENROUTER_API_KEY: optionalNonEmptyString,
  OPENROUTER_MODEL: optionalDefaultString('openrouter/free'),
  OPENROUTER_FALLBACK_MODELS: z.string().default(''),

  DATABASE_URL: z.string().min(1).default('file:./data/agung-twin.db'),

  WA_AUTH_DIR: z.string().min(1).default('./data/auth'),
  PERSONA_PATH: z.string().min(1).default('./config/persona.md'),
  CONTACTS_PATH: z.string().min(1).default('./config/contacts.json'),
  STYLE_SAMPLES_DIR: z.string().min(1).default('./data/style-samples'),

  RESPONSE_MODE: responseModeSchema.default('normal'),
  DEBOUNCE_MS: optionalInt(500),
  DEBOUNCE_MAX_WAIT_MS: optionalInt(1000),
  REPLY_DELAY_MIN_MS: optionalInt(0),
  REPLY_DELAY_MAX_MS: optionalInt(0),
  AUTO_PAUSE_MINUTES: z.coerce.number().int().min(1).default(30),
  HISTORY_LIMIT: z.coerce.number().int().min(1).max(100).default(25),

  TELEGRAM_BOT_TOKEN: optionalNonEmptyString,
  TELEGRAM_CHAT_ID: optionalNonEmptyString,
  TELEGRAM_COMMANDS_ENABLED: z.preprocess(
    (v) => {
      if (v === '' || v === undefined) return true;
      if (typeof v === 'boolean') return v;
      if (typeof v === 'string') {
        const lower = v.trim().toLowerCase();
        if (lower === 'true') return true;
        if (lower === 'false') return false;
      }
      return v;
    },
    z.boolean().default(true)
  ),
});

type RawEnv = z.infer<typeof baseEnvSchema>;

export type Env = Omit<
  RawEnv,
  'RESPONSE_MODE' | 'DEBOUNCE_MS' | 'DEBOUNCE_MAX_WAIT_MS' | 'REPLY_DELAY_MIN_MS' | 'REPLY_DELAY_MAX_MS'
> & {
  RESPONSE_MODE: ResponseMode;
  DEBOUNCE_MS: number;
  DEBOUNCE_MAX_WAIT_MS: number;
  REPLY_DELAY_MIN_MS: number;
  REPLY_DELAY_MAX_MS: number;
};

export interface LoadEnvOptions {
  requireAiKey?: boolean;
}

export function loadEnv(options: LoadEnvOptions = {}): Env {
  const { requireAiKey = true } = options;

  const parsed = baseEnvSchema
    .transform((val): Env => {
      const preset = RESPONSE_MODE_PRESETS[val.RESPONSE_MODE];
      return {
        ...val,
        DEBOUNCE_MS: val.DEBOUNCE_MS ?? preset.debounceMs,
        DEBOUNCE_MAX_WAIT_MS: val.DEBOUNCE_MAX_WAIT_MS ?? preset.debounceMaxWaitMs,
        REPLY_DELAY_MIN_MS: val.REPLY_DELAY_MIN_MS ?? preset.replyDelayMinMs,
        REPLY_DELAY_MAX_MS: val.REPLY_DELAY_MAX_MS ?? preset.replyDelayMaxMs,
      };
    })
    .superRefine((val, ctx) => {
      if (val.REPLY_DELAY_MIN_MS > val.REPLY_DELAY_MAX_MS) {
        ctx.addIssue({
          code: 'custom',
          path: ['REPLY_DELAY_MIN_MS'],
          message: 'REPLY_DELAY_MIN_MS must be <= REPLY_DELAY_MAX_MS',
        });
      }
      if (requireAiKey && val.AI_PROVIDER === 'gemini' && !val.GEMINI_API_KEY?.trim()) {
        ctx.addIssue({
          code: 'custom',
          path: ['GEMINI_API_KEY'],
          message: 'GEMINI_API_KEY is required when AI_PROVIDER=gemini',
        });
      }
      const hasTgToken = Boolean(val.TELEGRAM_BOT_TOKEN);
      const hasTgChatId = Boolean(val.TELEGRAM_CHAT_ID);
      if (hasTgToken !== hasTgChatId) {
        ctx.addIssue({
          code: 'custom',
          path: [hasTgToken ? 'TELEGRAM_CHAT_ID' : 'TELEGRAM_BOT_TOKEN'],
          message:
            'TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID must both be set together to enable Telegram alerts',
        });
      }
    })
    .parse(process.env);

  return parsed;
}
