import pino, { type Logger } from 'pino';

export function createLogger(level = 'info', isDev = process.env.NODE_ENV === 'development'): Logger {
  return pino({
    level,
    redact: {
      paths: [
        'apiKey',
        '*.apiKey',
        'GEMINI_API_KEY',
        '*.GEMINI_API_KEY',
        'headers.authorization',
        '*.headers.authorization',
        'text',
        'chatId',
        'ownJids',
      ],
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
