import { pino, type Logger } from 'pino';

export type { Logger };

export interface LoggerOptions {
  /** Shown on every line, so logs from all six services can be filtered in one place. */
  service: string;
  level?: string;
}

/**
 * Paths that must never reach the logs. Applies to request logs and to any object logged
 * by our own code, e.g. logger.info({ body }, '...').
 */
export const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.newPassword',
  '*.currentPassword',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.code',
  '*.otp',
];

/** Structured JSON logger. Pipe to `pino-pretty` locally if you want readable output. */
export function createLogger({ service, level = 'info' }: LoggerOptions): Logger {
  return pino({
    level,
    base: { service },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
    redact: { paths: REDACTED_PATHS, censor: '[redacted]' },
  });
}
