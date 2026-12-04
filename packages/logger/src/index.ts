import { pino, type DestinationStream, type Logger } from 'pino';

export type { Logger };
export { REDACTED, scrubUrl } from './scrub';

export interface LoggerOptions {
  /** Shown on every line, so logs from all six services can be filtered in one place. */
  service: string;
  level?: string;
  /** Where lines go (stdout by default; tests pass their own). */
  destination?: DestinationStream;
}

/**
 * Paths that must never reach the logs. Applies to request logs and to any object logged
 * by our own code, e.g. logger.info({ body }, '...').
 */
export const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  // Kong's proof that a request came through the gateway: anyone holding it can skip Kong.
  'req.headers["x-gateway-secret"]',
  // Guests' access tokens for their assessment, booking and order.
  'req.headers["x-assessment-token"]',
  'req.headers["x-booking-token"]',
  'req.headers["x-order-token"]',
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

/** What an error reporter (Sentry, via @ryh/observability) receives for each error log. */
export interface ErrorReport {
  service: string;
  /** The logged error, if there was one. */
  err?: unknown;
  /** The log message. */
  message?: string;
  /** Plain IDs and codes from the log line (never bodies, names or contact details). */
  context: Record<string, string | number | boolean>;
  level: 'error' | 'fatal';
}

export type ErrorReporter = (report: ErrorReport) => void;

/**
 * Error and fatal logs are also handed to this reporter. @ryh/observability sets it (Sentry);
 * it lives on globalThis so observability can set it before pino is loaded.
 */
const REPORTER_KEY = Symbol.for('ryh.errorReporter');
type GlobalWithReporter = typeof globalThis & { [REPORTER_KEY]?: ErrorReporter };

export function setErrorReporter(reporter: ErrorReporter | undefined): void {
  (globalThis as GlobalWithReporter)[REPORTER_KEY] = reporter;
}

function currentReporter(): ErrorReporter | undefined {
  return (globalThis as GlobalWithReporter)[REPORTER_KEY];
}

/** Log fields passed on to the error reporter: identifiers only. */
const CONTEXT_KEYS = new Set([
  'requestId',
  'eventId',
  'type',
  'queue',
  'attempts',
  'code',
  'status',
  'job',
  'signal',
  'storage',
]);

function contextOf(fields: Record<string, unknown>): ErrorReport['context'] {
  const context: ErrorReport['context'] = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!(CONTEXT_KEYS.has(key) || key.endsWith('Id'))) continue;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      context[key] = value;
    }
  }
  return context;
}

/** Turns logger.error(...) arguments into a report: (obj, msg), (err, msg) or (msg). */
export function toErrorReport(
  service: string,
  args: unknown[],
  level: ErrorReport['level'],
): ErrorReport {
  const [first, second] = args;
  if (first instanceof Error) {
    return {
      service,
      err: first,
      message: typeof second === 'string' ? second : undefined,
      context: {},
      level,
    };
  }
  if (typeof first === 'object' && first !== null) {
    const fields = first as Record<string, unknown>;
    return {
      service,
      err: fields.err ?? fields.error,
      message: typeof second === 'string' ? second : undefined,
      context: contextOf(fields),
      level,
    };
  }
  return { service, message: typeof first === 'string' ? first : undefined, context: {}, level };
}

/**
 * pino-http's line for a failed request ("request errored"): not reported, because the error
 * behind it is already logged and reported by errorHandler.
 */
function isRequestLog(first: unknown): boolean {
  return typeof first === 'object' && first !== null && 'res' in first && 'responseTime' in first;
}

const ERROR_LEVEL = 50;
const FATAL_LEVEL = 60;

/** Structured JSON logger. Pipe to `pino-pretty` locally if you want readable output. */
export function createLogger({ service, level = 'info', destination }: LoggerOptions): Logger {
  const options: pino.LoggerOptions = {
    level,
    base: { service },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
    redact: { paths: REDACTED_PATHS, censor: '[redacted]' },
    hooks: {
      logMethod(args, method, logLevel) {
        const reporter = logLevel >= ERROR_LEVEL ? currentReporter() : undefined;
        if (reporter && !isRequestLog(args[0])) {
          try {
            reporter(toErrorReport(service, args, logLevel >= FATAL_LEVEL ? 'fatal' : 'error'));
          } catch {
            // Reporting must never break logging.
          }
        }
        method.apply(this, args);
      },
    },
  };
  return destination ? pino(options, destination) : pino(options);
}
