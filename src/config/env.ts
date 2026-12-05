import 'dotenv/config';
import { z } from 'zod';

const baseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  AI_PROVIDER: z.enum(['gemini']).default('gemini'),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().min(1).default('gemini-3-flash-preview'),
  GEMINI_FALLBACK_MODELS: z.string().default('gemini-3.1-flash-lite,gemini-flash-latest'),

  DATABASE_URL: z.string().min(1).default('file:./data/agung-twin.db'),

  WA_AUTH_DIR: z.string().min(1).default('./data/auth'),
  PERSONA_PATH: z.string().min(1).default('./config/persona.md'),
  CONTACTS_PATH: z.string().min(1).default('./config/contacts.json'),
  STYLE_SAMPLES_DIR: z.string().min(1).default('./data/style-samples'),

  DEBOUNCE_MS: z.coerce.number().int().min(500).default(12_000),
  DEBOUNCE_MAX_WAIT_MS: z.coerce.number().int().min(1000).default(60_000),
  REPLY_DELAY_MIN_MS: z.coerce.number().int().min(0).default(10_000),
  REPLY_DELAY_MAX_MS: z.coerce.number().int().min(0).default(30_000),
  AUTO_PAUSE_MINUTES: z.coerce.number().int().min(1).default(30),
  HISTORY_LIMIT: z.coerce.number().int().min(1).max(100).default(25),
});

export type Env = z.infer<typeof baseEnvSchema>;

export interface LoadEnvOptions {
  requireAiKey?: boolean;
}

export function loadEnv(options: LoadEnvOptions = {}): Env {
  const { requireAiKey = true } = options;

  const parsed = baseEnvSchema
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
    })
    .parse(process.env);

  return parsed;
}
