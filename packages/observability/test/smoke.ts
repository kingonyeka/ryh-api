/* eslint-disable no-console -- a test script: it prints what it checks */
/**
 * Starts monitoring for real (auto-instrumentation can't run inside Jest), serves a few
 * requests through the shared Express setup and checks what reached a local sink standing in
 * for Grafana Cloud, Sentry and PostHog. Run: pnpm --filter @ryh/observability test:smoke
 */
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
// Loads nothing that needs instrumenting: express, pg and pino are imported after the start.
import * as observability from '../src';

type Value = string | number | boolean | null;

interface Sink {
  server: Server;
  data: {
    spans: {
      service: string;
      namespace: string;
      name: string;
      kind: string;
      traceId: string;
      parentSpanId: string;
      attributes: Record<string, Value>;
    }[];
    logs: { service: string; body: string; traceId: string; attributes: Record<string, Value> }[];
    metrics: Map<string, { name: string; job: string; attributes: Record<string, Value> }>;
    errors: { level: string; title: string; tags: Record<string, string>; environment: string }[];
    analytics: { event: string; distinctId: string; properties: Record<string, unknown> }[];
  };
}

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const PARENT_ID = '00f067aa0ba902b7';
const CALENDAR_TOKEN = 'calendar-secret-token-123';
const EMAIL = 'lee.smoke@example.com';
const GATEWAY_SECRET = 'gateway-secret-that-must-not-leak';

async function main() {
  const sinkModule = (await import(
    pathToFileURL(path.resolve(__dirname, '../../../scripts/otel-sink.mjs')).href
  )) as unknown as { createSink: () => Sink };
  const sink = sinkModule.createSink();
  await new Promise<void>((resolve) => sink.server.listen(0, '127.0.0.1', resolve));
  const sinkUrl = `http://127.0.0.1:${(sink.server.address() as AddressInfo).port}`;

  // 1. Monitoring first, as each service's instrument.ts does.
  const status = observability.startObservability(
    { service: 'smoke' },
    {
      DEPLOY_ENV: 'test',
      SERVICE_VERSION: 'smoke-1',
      OTEL_EXPORTER_OTLP_ENDPOINT: sinkUrl,
      OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
      OTEL_METRIC_EXPORT_INTERVAL: '1000',
      SENTRY_DSN: `http://smoke@127.0.0.1:${(sink.server.address() as AddressInfo).port}/1`,
      POSTHOG_API_KEY: 'phc_smoke',
      POSTHOG_HOST: sinkUrl,
    },
  );
  assert.deepEqual(
    { telemetry: status.telemetry, errors: status.errors, analytics: status.analytics },
    { telemetry: true, errors: true, analytics: true },
    'every part starts',
  );

  // 2. Then the app, through the same shared packages every service uses.
  const { createLogger } = await import('@ryh/logger');
  const { createBaseApp, errorHandler, healthRouter, notFoundHandler } = await import('@ryh/http');
  const logger = createLogger({ service: 'smoke' });
  const app = createBaseApp({ logger });
  app.use(healthRouter());
  app.get('/v1/hello/:name', (req, res) => {
    logger.info({ name: req.params.name }, 'hello handled');
    res.json({ ok: true });
  });
  app.get('/v1/calendar/:token', (_req, res) => {
    res.type('text/calendar').send('BEGIN:VCALENDAR');
  });
  app.get('/v1/boom', () => {
    throw new Error('Smoke test failure');
  });
  app.use(notFoundHandler());
  app.use(errorHandler(logger));

  // The test's own requests must not start traces (the fetch instrumentation would add its own
  // traceparent): they stand in for a browser.
  const { context } = await import('@opentelemetry/api');
  const { suppressTracing } = await import('@opentelemetry/core');
  const fetch = (url: string, init?: RequestInit) =>
    context.with(suppressTracing(context.active()), () => globalThis.fetch(url, init));

  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const hello = await fetch(`${base}/v1/hello/lee`, {
    headers: {
      traceparent: `00-${TRACE_ID}-${PARENT_ID}-01`,
      'x-gateway-secret': GATEWAY_SECRET,
      'x-order-token': 'order-token-secret',
    },
  });
  assert.equal(hello.status, 200);
  assert.equal(hello.headers.get('x-trace-id'), TRACE_ID, 'X-Trace-Id continues the caller trace');

  await fetch(`${base}/v1/calendar/${CALENDAR_TOKEN}?q=${encodeURIComponent(EMAIL)}&page=2`);
  const boom = await fetch(`${base}/v1/boom`);
  assert.equal(boom.status, 500);
  const problem = (await boom.json()) as { traceId?: string; requestId?: string };
  assert.match(problem.traceId ?? '', /^[\da-f]{32}$/, 'a 500 tells the caller its trace ID');
  await fetch(`${base}/health/live`);

  observability.productAnalytics().track({
    id: '0193a3b5-7c1e-7d2a-9f3e-0123456789ab',
    type: 'commerce.order.confirmed.v1',
    occurredAt: new Date().toISOString(),
    payload: {
      userId: 'user-1',
      orderId: 'order-1',
      email: EMAIL,
      currency: 'USD',
      total: 14900,
      lines: [{ kind: 'consultation', name: 'Fit Consultation' }],
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 1500)); // one metrics export
  server.close();
  await observability.shutdownObservability(); // flushes traces, logs, metrics, errors, events

  // 3. What arrived.
  const { spans, logs, metrics, errors, analytics } = sink.data;
  const everything = JSON.stringify({ spans, logs, errors, analytics });

  const server_span = spans.find(
    (s) => s.kind === 'server' && s.attributes['http.route'] === '/v1/hello/:name',
  );
  assert.ok(server_span, 'the request has a server span named by its route');
  assert.equal(server_span.traceId, TRACE_ID);
  assert.equal(server_span.parentSpanId, PARENT_ID, 'it continues the incoming traceparent');
  assert.equal(server_span.service, 'smoke');
  assert.equal(server_span.namespace, 'ryh-test');

  assert.ok(
    !spans.some((s) => String(s.attributes['url.path']).startsWith('/health')),
    'health checks are not traced',
  );

  const calendar = spans.find(
    (s) => s.kind === 'server' && String(s.attributes['url.path']).startsWith('/v1/calendar'),
  );
  assert.equal(calendar?.attributes['url.path'], '/v1/calendar/[redacted]');
  assert.equal(calendar?.attributes['url.query'], 'q=[redacted]&page=2');

  const helloLog = logs.find((l) => l.body === 'hello handled');
  assert.ok(helloLog, 'log lines reach the log backend');
  assert.equal(helloLog.traceId, TRACE_ID, 'log lines carry the trace ID');

  assert.ok(!everything.includes(CALENDAR_TOKEN), 'the calendar link never leaves the service');
  assert.ok(!everything.includes(EMAIL), 'search terms and emails never leave the service');
  assert.ok(!everything.includes(GATEWAY_SECRET), "Kong's secret never leaves the service");
  assert.ok(!everything.includes('order-token-secret'), "guests' tokens never leave the service");

  const names = new Set([...metrics.values()].map((m) => m.name));
  for (const name of ['http.server.request.duration', 'nodejs.eventloop.delay.p99']) {
    assert.ok(names.has(name), `metric ${name} is sent (got: ${[...names].join(', ')})`);
  }
  const requests = [...metrics.values()].find((m) => m.name === 'http.server.request.duration');
  assert.equal(requests?.job, 'ryh-test/smoke', 'metrics are grouped as ryh-<env>/<service>');

  const error = errors.find((e) => e.title === 'Error: Smoke test failure');
  assert.ok(error, `the 500 reached Sentry (got: ${JSON.stringify(errors)})`);
  assert.equal(errors.length, 1, 'one Sentry issue per failure (not one more for the request log)');
  assert.equal(error.tags.service, 'smoke');
  assert.equal(error.environment, 'test');
  assert.match(error.tags.trace_id ?? '', /^[\da-f]{32}$/, 'the Sentry issue links to its trace');

  const order = analytics.find((e) => e.event === 'order_confirmed');
  assert.ok(order, 'product events reach PostHog');
  assert.equal(order.distinctId, 'user-1');
  assert.equal(order.properties.products, 'consultation');

  console.log(
    `Smoke test passed: ${spans.length} spans, ${logs.length} log lines, ${names.size} metrics, ` +
      `${errors.length} error(s), ${analytics.length} product event(s).`,
  );
  if (process.env.SMOKE_VERBOSE)
    console.log(
      [...names].sort().join('\n'),
      spans.map(
        (s) =>
          `${s.kind} ${s.name} ${s.traceId.slice(0, 6)} ${s.parentSpanId} ${String(s.attributes['http.route'])}`,
      ),
    );
  sink.server.close();
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
