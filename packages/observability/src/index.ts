import { context, logs, metrics, propagation, trace } from '@opentelemetry/api';
import type { NodeSDK } from '@opentelemetry/sdk-node';
import { PostHog } from 'posthog-node';
import { createProductAnalytics, noAnalytics, type ProductAnalytics } from './analytics';
import { loadObservabilityConfig, type ObservabilityConfig } from './config';
import { flushSentry, reportStartupFailure, startSentry } from './errors';
import { startTelemetry, type ServiceIdentity } from './telemetry';

export * from './analytics';
export { loadObservabilityConfig, parseHeaders, type ObservabilityConfig } from './config';
export { createSentryReporter, installErrorReporter } from './errors';
export {
  incomingUrlAttributes,
  isHealthCheck,
  ownCallFilters,
  resourceAttributes,
} from './telemetry';

export interface ObservabilityStatus {
  service: string;
  environment: string;
  version: string;
  /** Traces, metrics and logs are sent over OTLP (Grafana Cloud). */
  telemetry: boolean;
  /** Errors are sent to Sentry. */
  errors: boolean;
  /** Product events are sent to PostHog. */
  analytics: boolean;
  /** Settings that were wrong and were ignored. */
  problems: string[];
}

interface State {
  status: ObservabilityStatus;
  sdk?: NodeSDK;
  analytics: ProductAnalytics;
}

let state: State | undefined;

function writeLine(level: 'info' | 'warn', service: string, msg: string, extra: object = {}) {
  process.stdout.write(
    `${JSON.stringify({ level, time: new Date().toISOString(), service, msg, ...extra })}\n`,
  );
}

/**
 * Turns on monitoring for a service: traces, metrics and logs (OpenTelemetry → Grafana Cloud),
 * errors (Sentry) and product events (PostHog). Each part runs only when its settings are
 * present, and a wrong setting only turns its own part off: monitoring never stops a service.
 *
 * Call it first, from src/instrument.ts, before anything else is imported.
 */
export function startObservability(
  { service }: { service: string },
  env: NodeJS.ProcessEnv = process.env,
): ObservabilityStatus {
  if (state) return state.status;
  const { config, problems } = loadObservabilityConfig(env);
  const identity: ServiceIdentity = {
    service,
    environment: config.DEPLOY_ENV,
    version: config.SERVICE_VERSION ?? config.RENDER_GIT_COMMIT?.slice(0, 12) ?? 'dev',
  };

  let sdk: NodeSDK | undefined;
  if (config.OTEL_EXPORTER_OTLP_ENDPOINT) {
    try {
      sdk = startTelemetry(config, identity);
    } catch (err) {
      problems.push(`OpenTelemetry did not start: ${String(err)}`);
    }
  }

  let errors = false;
  if (config.SENTRY_DSN) {
    try {
      startSentry(config.SENTRY_DSN, identity);
      errors = true;
    } catch (err) {
      problems.push(`Sentry did not start: ${String(err)}`);
    }
  }

  const analytics = startAnalytics(config, service, problems);

  const status: ObservabilityStatus = {
    ...identity,
    telemetry: Boolean(sdk),
    errors,
    analytics: analytics !== noAnalytics,
    problems,
  };
  state = { status, sdk, analytics };

  const { telemetry, analytics: tracking } = status;
  writeLine('info', service, 'Monitoring', { telemetry, errors, analytics: tracking });
  for (const problem of problems)
    writeLine('warn', service, `Monitoring setting ignored: ${problem}`);
  return status;
}

function startAnalytics(
  config: ObservabilityConfig,
  service: string,
  problems: string[],
): ProductAnalytics {
  if (!config.POSTHOG_API_KEY) return noAnalytics;
  try {
    const client = new PostHog(config.POSTHOG_API_KEY, {
      host: config.POSTHOG_HOST,
      flushAt: 20,
      flushInterval: 10_000,
      // Server events would otherwise be placed where Render's servers are.
      disableGeoip: true,
    });
    return createProductAnalytics(client, service);
  } catch (err) {
    problems.push(`PostHog did not start: ${String(err)}`);
    return noAnalytics;
  }
}

/** What is switched on (for the start-up log and tests). */
export function observabilityStatus(): ObservabilityStatus | undefined {
  return state?.status;
}

/** Product analytics for this service (does nothing when PostHog isn't set up). */
export function productAnalytics(): ProductAnalytics {
  return state?.analytics ?? noAnalytics;
}

/** Sends what is still buffered. Call on shutdown, after the server stops taking requests. */
export async function shutdownObservability(): Promise<void> {
  const current = state;
  if (!current) return;
  await Promise.allSettled([current.sdk?.shutdown(), current.analytics.shutdown(), flushSentry()]);
}

/** For main().catch(): sends a start-up crash to Sentry before the process exits. */
export async function reportFatalError(err: unknown): Promise<void> {
  await reportStartupFailure(err, state?.status.service ?? 'unknown');
}

/** For tests: forget the started state and the global OpenTelemetry providers. */
export function resetObservabilityForTests(): void {
  state = undefined;
  for (const api of [trace, metrics, context, propagation, logs]) api.disable();
}
