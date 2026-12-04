import { z } from 'zod';

/**
 * Settings, read straight from the environment (they're needed before a service loads its own
 * config). Everything is optional: with nothing set, nothing is sent anywhere, so local runs and
 * tests work unchanged.
 */
const schema = z.object({
  /** local | staging | production. Shown on every error, trace and log. */
  DEPLOY_ENV: z.string().trim().min(1).default('local'),
  /** Render sets this to the commit being deployed: the "release" in Sentry. */
  RENDER_GIT_COMMIT: z.string().trim().min(1).optional(),
  SERVICE_VERSION: z.string().trim().min(1).optional(),

  // ── OpenTelemetry: traces, metrics and logs (Grafana Cloud, or a local collector) ──────────
  /** e.g. https://otlp-gateway-prod-eu-west-2.grafana.net/otlp — unset: telemetry is off. */
  OTEL_EXPORTER_OTLP_ENDPOINT: z.url().optional(),
  /** "Authorization=Basic%20<base64>" — Grafana shows the exact value. Secret. */
  OTEL_EXPORTER_OTLP_HEADERS: z.string().trim().optional(),
  OTEL_EXPORTER_OTLP_PROTOCOL: z.enum(['http/protobuf', 'http/json']).default('http/protobuf'),
  /** Share of requests traced, 0–1. Errors are logged either way. */
  OTEL_TRACES_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(1),
  /** How often metrics are sent (ms). */
  OTEL_METRIC_EXPORT_INTERVAL: z.coerce.number().int().min(1000).default(60_000),
  /** Set to false to keep logs out of Grafana (they still go to stdout). */
  OTEL_LOGS_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),

  // ── Sentry: errors ─────────────────────────────────────────────────────────────────────────
  /** The project's DSN (Sentry → Settings → Client Keys). Unset: errors only go to the logs. */
  SENTRY_DSN: z.url().optional(),

  // ── PostHog: product analytics ─────────────────────────────────────────────────────────────
  /** The project API key (phc_…). It is public by design; the frontend uses the same one. */
  POSTHOG_API_KEY: z.string().trim().min(1).optional(),
  /** https://eu.i.posthog.com or https://us.i.posthog.com, matching the project's region. */
  POSTHOG_HOST: z.url().default('https://eu.i.posthog.com'),
});

export type ObservabilityConfig = z.infer<typeof schema>;

/** Blank values count as unset, so `SENTRY_DSN=` in a .env file doesn't fail validation. */
function withoutBlanks(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => Boolean(entry[1]?.trim())),
  );
}

export interface ConfigResult {
  config: ObservabilityConfig;
  /** Settings that were wrong and were ignored: monitoring never stops a service starting. */
  problems: string[];
}

export function loadObservabilityConfig(env: NodeJS.ProcessEnv = process.env): ConfigResult {
  const values = withoutBlanks(env);
  const problems: string[] = [];
  // Parse each setting on its own, so one bad value only turns off its own part.
  for (let attempt = 0; attempt < Object.keys(schema.shape).length; attempt += 1) {
    const parsed = schema.safeParse(values);
    if (parsed.success) return { config: parsed.data, problems };
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0]);
      problems.push(`${key}: ${issue.message}`);
      delete values[key];
    }
  }
  /* istanbul ignore next -- every key can be dropped, so the loop always ends with a success */
  return { config: schema.parse({}), problems };
}

/** "Authorization=Basic%20abc,X-Other=1" → { Authorization: 'Basic abc', 'X-Other': '1' } */
export function parseHeaders(value: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const pair of (value ?? '').split(',')) {
    const index = pair.indexOf('=');
    if (index <= 0) continue;
    const key = pair.slice(0, index).trim();
    const raw = pair.slice(index + 1).trim();
    let decoded = raw;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      // Not URL-encoded: use as it is.
    }
    if (key) headers[key] = decoded;
  }
  return headers;
}
