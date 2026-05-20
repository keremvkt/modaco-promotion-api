import { pino, type Logger } from 'pino';
import { env } from './env.js';

let rootLogger: Logger | undefined;

export function getLogger(): Logger {
  if (!rootLogger) {
    rootLogger = pino({
      level: env.LOG_LEVEL,
      base: { service: 'modaco', env: env.NODE_ENV },
      timestamp: pino.stdTimeFunctions.isoTime,
      redact: ['req.headers.authorization', 'req.headers["x-api-key"]'],
    });
  }
  return rootLogger;
}

export type { Logger };
