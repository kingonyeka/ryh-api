import pino, { type DestinationStream, type Logger, type LoggerOptions } from 'pino';

import { REDACT_PATHS, REDACTED } from './redaction';

export interface CreateLoggerOptions {
  service: string;
  level?: LoggerOptions['level'];
  /** For tests: capture output instead of writing to stdout. */
  destination?: DestinationStream;
}

export function buildPinoOptions(service: string, level: LoggerOptions['level'] = 'info'): LoggerOptions {
  return {
    level,
    base: { service },
    messageKey: 'message',
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: [...REDACT_PATHS], censor: REDACTED },
    formatters: {
      level: (label) => ({ level: label }),
    },
  };
}

/** Standalone logger for code that runs outside a Nest request (workers, scripts, bootstrap). */
export function createLogger({ service, level, destination }: CreateLoggerOptions): Logger {
  const options = buildPinoOptions(service, level);
  return destination ? pino(options, destination) : pino(options);
}
