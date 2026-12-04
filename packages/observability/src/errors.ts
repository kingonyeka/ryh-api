import { trace } from '@opentelemetry/api';
import * as Sentry from '@sentry/node';
import type { ErrorReport, ErrorReporter } from '@ryh/logger';
import type { ServiceIdentity } from './telemetry';

/** The same global slot @ryh/logger reads (see setErrorReporter there). */
const REPORTER_KEY = Symbol.for('ryh.errorReporter');

export function installErrorReporter(reporter: ErrorReporter | undefined): void {
  (globalThis as Record<symbol, unknown>)[REPORTER_KEY] = reporter;
}

export interface SentryLike {
  captureException: typeof Sentry.captureException;
  captureMessage: typeof Sentry.captureMessage;
}

/** The current trace ID, so a Sentry issue links to its trace in Grafana. */
function traceId(): string | undefined {
  const context = trace.getActiveSpan()?.spanContext();
  return context && trace.isSpanContextValid(context) ? context.traceId : undefined;
}

/**
 * Sends one error log to Sentry. Only the error, the message and plain IDs are sent: never
 * request bodies, names, contact details or health data.
 */
export function createSentryReporter(sentry: SentryLike): ErrorReporter {
  return (report: ErrorReport) => {
    const id = traceId();
    const tags: Record<string, string> = { service: report.service };
    if (id) tags.trace_id = id;
    for (const key of ['type', 'queue', 'code', 'job'] as const) {
      const value = report.context[key];
      if (value !== undefined) tags[key === 'type' ? 'event_type' : key] = String(value);
    }
    const hint = {
      level: report.level,
      tags,
      extra: { ...report.context, message: report.message },
    };
    if (report.err instanceof Error) {
      sentry.captureException(report.err, hint);
    } else {
      // Logged without an Error object: the message is the issue's title.
      const detail =
        report.err === undefined
          ? ''
          : `: ${typeof report.err === 'string' ? report.err : JSON.stringify(report.err)}`;
      sentry.captureMessage(`${report.message ?? 'Error'}${detail}`, hint);
    }
  };
}

/** Starts Sentry for errors only (tracing stays with OpenTelemetry). */
export function startSentry(dsn: string, identity: ServiceIdentity): void {
  Sentry.initWithoutDefaultIntegrations({
    dsn,
    environment: identity.environment,
    release: identity.version,
    serverName: identity.service,
    initialScope: { tags: { service: identity.service } },
    // Nothing about people: no user info, cookies, headers, bodies, queries or local variables.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      genAI: { inputs: false, outputs: false },
    },
    // Errors only; OpenTelemetry owns tracing, so Sentry doesn't patch modules.
    enableRuntimeChannelInjection: false,
    integrations: [
      Sentry.onUncaughtExceptionIntegration(),
      Sentry.onUnhandledRejectionIntegration(),
      Sentry.linkedErrorsIntegration(),
      Sentry.dedupeIntegration(),
      Sentry.functionToStringIntegration(),
      Sentry.contextLinesIntegration(),
      Sentry.nodeContextIntegration(),
    ],
  });
  installErrorReporter(createSentryReporter(Sentry));
}

export async function flushSentry(timeoutMs = 2000): Promise<void> {
  if (Sentry.isInitialized()) await Sentry.close(timeoutMs);
}

/** For a crash during start-up, before the logger exists: report it and wait for it to send. */
export async function reportStartupFailure(err: unknown, service: string): Promise<void> {
  if (!Sentry.isInitialized()) return;
  Sentry.captureException(err, { level: 'fatal', tags: { service, phase: 'startup' } });
  await Sentry.flush(2000);
}
