import pino, { type Logger } from 'pino';

export const LOGGER_REDACT_PATHS = [
  'apiKey',
  '*.apiKey',
  'GEMINI_API_KEY',
  '*.GEMINI_API_KEY',
  'GROQ_API_KEY',
  '*.GROQ_API_KEY',
  'OPENROUTER_API_KEY',
  '*.OPENROUTER_API_KEY',
  'TELEGRAM_BOT_TOKEN',
  '*.TELEGRAM_BOT_TOKEN',
  'botToken',
  '*.botToken',
  'TELEGRAM_CHAT_ID',
  '*.TELEGRAM_CHAT_ID',
  'headers.authorization',
  '*.headers.authorization',
  'text',
  'chatId',
  'ownJids',
] as const;

export function createLogger(level = 'info', isDev = process.env.NODE_ENV === 'development'): Logger {
  return pino({
    level,
    redact: {
      paths: [...LOGGER_REDACT_PATHS],
      censor: '[REDACTED]',
    },
    ...(isDev
      ? {
          transport: {
            target: 'pino-pretty',
            options: {
              colorize: true,
              translateTime: 'SYS:HH:MM:ss',
              ignore: 'pid,hostname',
            },
          },
        }
      : {}),
  });
}
