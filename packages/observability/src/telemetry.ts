import type { IncomingMessage, RequestOptions } from 'node:http';
import { diag, DiagLogLevel, type DiagLogger } from '@opentelemetry/api';
import { OTLPLogExporter as JsonLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { OTLPLogExporter as ProtoLogExporter } from '@opentelemetry/exporter-logs-otlp-proto';
import { OTLPMetricExporter as JsonMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPMetricExporter as ProtoMetricExporter } from '@opentelemetry/exporter-metrics-otlp-proto';
import { OTLPTraceExporter as JsonTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPTraceExporter as ProtoTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { ExpressInstrumentation, ExpressLayerType } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { PinoInstrumentation } from '@opentelemetry/instrumentation-pino';
import { RuntimeNodeInstrumentation } from '@opentelemetry/instrumentation-runtime-node';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { NodeSDK } from '@opentelemetry/sdk-node';
import {
  BatchSpanProcessor,
  ParentBasedSampler,
  TraceIdRatioBasedSampler,
} from '@opentelemetry/sdk-trace';
import { scrubUrl } from '@ryh/logger/scrub';
import { parseHeaders, type ObservabilityConfig } from './config';

export interface ServiceIdentity {
  /** identity, comms, commerce, consultation, video */
  service: string;
  version: string;
  environment: string;
}

/**
 * Resource attributes on every trace, metric and log. In Grafana, metrics get
 * job="ryh-<environment>/<service>", so each environment has its own set.
 */
export function resourceAttributes({ service, version, environment }: ServiceIdentity) {
  return {
    'service.name': service,
    'service.namespace': `ryh-${environment}`,
    'service.version': version,
    'deployment.environment.name': environment,
    ...(process.env.RENDER_INSTANCE_ID
      ? { 'service.instance.id': process.env.RENDER_INSTANCE_ID }
      : {}),
  };
}

/** Health checks are polled constantly; tracing them would bury real requests. */
export function isHealthCheck(request: Pick<IncomingMessage, 'url'>): boolean {
  return request.url?.startsWith('/health') ?? false;
}

/** The URL as recorded on a request's span: no secret paths, no tokens or search terms. */
export function incomingUrlAttributes(request: Pick<IncomingMessage, 'url'>) {
  const scrubbed = scrubUrl(request.url ?? '/');
  const [path, query] = scrubbed.split('?', 2) as [string, string | undefined];
  return query === undefined ? { 'url.path': path } : { 'url.path': path, 'url.query': query };
}

/** Hosts the monitoring tools themselves talk to: their calls aren't traced. */
export function monitoringHosts(config: ObservabilityConfig): Set<string> {
  const hosts = new Set<string>();
  for (const url of [
    config.OTEL_EXPORTER_OTLP_ENDPOINT,
    config.SENTRY_DSN,
    config.POSTHOG_API_KEY ? config.POSTHOG_HOST : undefined,
  ]) {
    if (!url) continue;
    try {
      hosts.add(new URL(url).host);
    } catch {
      // validated already
    }
  }
  return hosts;
}

/** Filters for the http and fetch instrumentations: true for calls to the monitoring tools. */
export function ownCallFilters(config: ObservabilityConfig) {
  const hosts = monitoringHosts(config);
  return {
    http: (options: RequestOptions) => {
      const host = options.hostname ?? options.host;
      return Boolean(host && hosts.has(options.port ? `${host}:${String(options.port)}` : host));
    },
    fetch: (request: { origin: string }) => {
      try {
        return hosts.has(new URL(request.origin).host);
      } catch {
        return false;
      }
    },
  };
}

/** Problems inside the OpenTelemetry SDK (e.g. Grafana unreachable) go to stderr as JSON. */
export function diagLogger(service: string): DiagLogger {
  const write =
    (level: string) =>
    (message: string, ...args: unknown[]) =>
      process.stderr.write(
        `${JSON.stringify({
          level,
          time: new Date().toISOString(),
          service,
          msg: `OpenTelemetry: ${message}`,
          ...(args.length > 0 ? { details: args.map(String).join(' ') } : {}),
        })}\n`,
      );
  return {
    error: write('error'),
    warn: write('warn'),
    info: write('info'),
    debug: () => undefined,
    verbose: () => undefined,
  };
}

/**
 * Starts tracing, metrics and log shipping over OTLP. Must run before express, pg and pino are
 * loaded (each service's instrument.ts, imported first by main.ts).
 */
export function startTelemetry(config: ObservabilityConfig, identity: ServiceIdentity): NodeSDK {
  const endpoint = config.OTEL_EXPORTER_OTLP_ENDPOINT!.replace(/\/+$/, '');
  const headers = parseHeaders(config.OTEL_EXPORTER_OTLP_HEADERS);
  const json = config.OTEL_EXPORTER_OTLP_PROTOCOL === 'http/json';
  const options = (signal: string) => ({ url: `${endpoint}/v1/${signal}`, headers });

  diag.setLogger(diagLogger(identity.service), DiagLogLevel.WARN);

  const traceExporter = json
    ? new JsonTraceExporter(options('traces'))
    : new ProtoTraceExporter(options('traces'));
  const metricExporter = json
    ? new JsonMetricExporter(options('metrics'))
    : new ProtoMetricExporter(options('metrics'));
  const logExporter = json
    ? new JsonLogExporter(options('logs'))
    : new ProtoLogExporter(options('logs'));

  const ignoreOwnCalls = ownCallFilters(config);

  const sdk = new NodeSDK({
    resource: resourceFromAttributes(resourceAttributes(identity)),
    sampler: new ParentBasedSampler({
      root: new TraceIdRatioBasedSampler(config.OTEL_TRACES_SAMPLE_RATE),
    }),
    spanProcessors: [new BatchSpanProcessor({ exporter: traceExporter })],
    metricReaders: [
      new PeriodicExportingMetricReader({
        exporter: metricExporter,
        exportIntervalMillis: config.OTEL_METRIC_EXPORT_INTERVAL,
        exportTimeoutMillis: Math.min(30_000, config.OTEL_METRIC_EXPORT_INTERVAL),
      }),
    ],
    logRecordProcessors: config.OTEL_LOGS_ENABLED
      ? [new BatchLogRecordProcessor({ exporter: logExporter })]
      : [],
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: isHealthCheck,
        startIncomingSpanHook: incomingUrlAttributes,
        ignoreOutgoingRequestHook: ignoreOwnCalls.http,
      }),
      // One span per route handler; middleware and router layers would only add noise.
      new ExpressInstrumentation({
        ignoreLayersType: [ExpressLayerType.MIDDLEWARE, ExpressLayerType.ROUTER],
      }),
      // Only queries made while handling a request or an event (not the outbox poller).
      new PgInstrumentation({ requireParentSpan: true, ignoreConnectSpans: true }),
      // Calls to Stripe, Paystack, Vimeo, Daily, Anthropic, Resend… (fetch).
      new UndiciInstrumentation({ ignoreRequestHook: ignoreOwnCalls.fetch }),
      // Adds trace_id/span_id to every log line, and ships the lines (already redacted).
      new PinoInstrumentation({ disableLogSending: !config.OTEL_LOGS_ENABLED }),
      // Event loop delay, heap, garbage collection.
      new RuntimeNodeInstrumentation(),
    ],
  });
  sdk.start();
  return sdk;
}
