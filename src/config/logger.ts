import pino, { type Logger } from 'pino';

export function createLogger(level = 'info', isDev = process.env.NODE_ENV === 'development'): Logger {
  return pino({
    level,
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
