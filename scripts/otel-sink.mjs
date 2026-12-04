#!/usr/bin/env node
/**
 * A stand-in for Grafana Cloud and Sentry on your own machine, for the e2e checks.
 * It receives OpenTelemetry data (OTLP over HTTP, JSON), Sentry errors and PostHog events, keeps them in
 * memory, and answers questions about them.
 *
 *   node scripts/otel-sink.mjs            # listens on http://localhost:4318
 *
 * Point the services at it (in .env), then restart them:
 *   OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
 *   OTEL_EXPORTER_OTLP_PROTOCOL=http/json
 *   OTEL_METRIC_EXPORT_INTERVAL=5000
 *   OTEL_BSP_SCHEDULE_DELAY=1000
 *   SENTRY_DSN=http://local@localhost:4318/1
 *   POSTHOG_API_KEY=phc_local
 *   POSTHOG_HOST=http://localhost:4318
 *
 * Questions (GET): /health, /traces/<traceId>, /spans?name=…, /logs?traceId=…, /metrics, /errors,
 * /analytics
 * DELETE /data forgets everything.
 */
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { gunzipSync, inflateSync } from 'node:zlib';

const LIMIT = 20_000;

/** OTLP attribute lists → plain objects. */
function attributesOf(list = []) {
  const out = {};
  for (const { key, value = {} } of list) {
    out[key] =
      value.stringValue ??
      (value.intValue !== undefined ? Number(value.intValue) : undefined) ??
      value.doubleValue ??
      value.boolValue ??
      (value.arrayValue ? value.arrayValue.values?.map((v) => Object.values(v)[0]) : undefined) ??
      null;
  }
  return out;
}

const KINDS = ['unspecified', 'internal', 'server', 'client', 'producer', 'consumer'];

/** OTLP JSON may carry IDs as hex or base64; always answer in hex. */
function hexId(id) {
  if (!id) return '';
  if (/^[\da-f]+$/i.test(id) && (id.length === 32 || id.length === 16)) return id.toLowerCase();
  return Buffer.from(id, 'base64').toString('hex');
}

export function createSink() {
  const data = { spans: [], logs: [], metrics: new Map(), errors: [], analytics: [], protobuf: {} };
  const keep = (list, items) => {
    list.push(...items);
    if (list.length > LIMIT) list.splice(0, list.length - LIMIT);
  };

  function takeTraces(body) {
    const spans = [];
    for (const rs of body.resourceSpans ?? []) {
      const resource = attributesOf(rs.resource?.attributes);
      for (const ss of rs.scopeSpans ?? []) {
        for (const span of ss.spans ?? []) {
          spans.push({
            service: resource['service.name'],
            namespace: resource['service.namespace'],
            scope: ss.scope?.name,
            name: span.name,
            kind: KINDS[span.kind] ?? String(span.kind),
            traceId: hexId(span.traceId),
            spanId: hexId(span.spanId),
            parentSpanId: hexId(span.parentSpanId),
            attributes: attributesOf(span.attributes),
            status: span.status?.code ?? 0,
            events: (span.events ?? []).map((event) => event.name),
          });
        }
      }
    }
    keep(data.spans, spans);
  }

  function takeLogs(body) {
    const logs = [];
    for (const rl of body.resourceLogs ?? []) {
      const resource = attributesOf(rl.resource?.attributes);
      for (const sl of rl.scopeLogs ?? []) {
        for (const record of sl.logRecords ?? []) {
          logs.push({
            service: resource['service.name'],
            severity: record.severityText,
            body: record.body?.stringValue ?? JSON.stringify(record.body ?? null),
            traceId: hexId(record.traceId),
            attributes: attributesOf(record.attributes),
          });
        }
      }
    }
    keep(data.logs, logs);
  }

  function takeMetrics(body) {
    for (const rm of body.resourceMetrics ?? []) {
      const resource = attributesOf(rm.resource?.attributes);
      for (const sm of rm.scopeMetrics ?? []) {
        for (const metric of sm.metrics ?? []) {
          const kind = ['sum', 'gauge', 'histogram', 'exponentialHistogram'].find((k) => metric[k]);
          for (const point of metric[kind]?.dataPoints ?? []) {
            const attributes = attributesOf(point.attributes);
            const value =
              point.asDouble ??
              (point.asInt !== undefined ? Number(point.asInt) : undefined) ??
              (point.count !== undefined ? Number(point.count) : null);
            const key = JSON.stringify([metric.name, resource['service.name'], attributes]);
            data.metrics.set(key, {
              name: metric.name,
              service: resource['service.name'],
              job: `${resource['service.namespace']}/${resource['service.name']}`,
              unit: metric.unit,
              kind,
              attributes,
              value,
            });
          }
        }
      }
    }
  }

  /** A Sentry envelope: a header line, then (item header, item) pairs. */
  function takeSentry(raw) {
    const lines = raw.split('\n').filter(Boolean);
    for (let i = 1; i < lines.length; i += 2) {
      let header;
      let item;
      try {
        header = JSON.parse(lines[i]);
        item = JSON.parse(lines[i + 1] ?? 'null');
      } catch {
        continue;
      }
      if (header.type !== 'event' || !item) continue;
      const exception = item.exception?.values?.at(-1);
      keep(data.errors, [
        {
          level: item.level,
          title: exception
            ? `${exception.type}: ${exception.value}`
            : (item.message?.formatted ?? item.message),
          tags: item.tags ?? {},
          environment: item.environment,
          release: item.release,
          extra: item.extra ?? {},
          user: item.user ?? null,
          request: item.request ?? null,
        },
      ]);
    }
  }

  /** PostHog's capture endpoints. Returns the per-event results PostHog's client expects. */
  function takeAnalytics(body) {
    const events = body.batch ?? [];
    keep(
      data.analytics,
      events.map((event) => ({
        event: event.event,
        distinctId: event.distinct_id,
        uuid: event.uuid,
        personProfile:
          event.options?.process_person_profile ??
          event.properties?.$process_person_profile ??
          true,
        properties: event.properties ?? {},
      })),
    );
    return { results: Object.fromEntries(events.map((event) => [event.uuid, { result: 'ok' }])) };
  }

  function decode(req, buffer) {
    const encoding = req.headers['content-encoding'];
    if (encoding === 'gzip') return gunzipSync(buffer);
    if (encoding === 'deflate') return inflateSync(buffer);
    return buffer;
  }

  const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://sink');
      try {
        if (req.method === 'POST' && String(req.headers['content-type']).includes('protobuf')) {
          // Kong only sends protobuf: counted (it shows Kong is tracing), not decoded.
          const signal = url.pathname.split('/').pop();
          data.protobuf[signal] = (data.protobuf[signal] ?? 0) + 1;
          return send(res, 200, {});
        }
        if (req.method === 'POST') {
          const raw = decode(req, Buffer.concat(chunks)).toString('utf8');
          if (url.pathname === '/v1/traces') takeTraces(JSON.parse(raw));
          else if (url.pathname === '/v1/logs') takeLogs(JSON.parse(raw));
          else if (url.pathname === '/v1/metrics') takeMetrics(JSON.parse(raw));
          else if (/^\/api\/\d+\/envelope\/?$/.test(url.pathname)) takeSentry(raw);
          else if (['/batch/', '/i/v1/analytics/events'].includes(url.pathname)) {
            return send(res, 200, takeAnalytics(JSON.parse(raw)));
          } else return send(res, 404, { error: 'unknown endpoint' });
          return send(res, 200, {});
        }
        if (req.method === 'DELETE' && url.pathname === '/data') {
          data.spans.length = 0;
          data.logs.length = 0;
          data.metrics.clear();
          data.errors.length = 0;
          data.analytics.length = 0;
          data.protobuf = {};
          return send(res, 200, { ok: true });
        }
        if (url.pathname === '/health')
          return send(res, 200, { ok: true, protobuf: data.protobuf });
        const trace = url.pathname.match(/^\/traces\/([\da-f]{32})$/);
        if (trace)
          return send(res, 200, { spans: data.spans.filter((s) => s.traceId === trace[1]) });
        if (url.pathname === '/spans') {
          const name = url.searchParams.get('name');
          return send(res, 200, { spans: data.spans.filter((s) => !name || s.name === name) });
        }
        if (url.pathname === '/logs') {
          const traceId = url.searchParams.get('traceId');
          return send(res, 200, {
            logs: data.logs.filter((l) => !traceId || l.traceId === traceId),
          });
        }
        if (url.pathname === '/metrics') {
          const points = [...data.metrics.values()];
          return send(res, 200, { names: [...new Set(points.map((p) => p.name))].sort(), points });
        }
        if (url.pathname === '/errors') return send(res, 200, { errors: data.errors });
        if (url.pathname === '/analytics') return send(res, 200, { events: data.analytics });
        return send(res, 404, { error: 'not found' });
      } catch (err) {
        return send(res, 400, { error: String(err) });
      }
    });
  });

  return { server, data };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.OTEL_SINK_PORT ?? 4318);
  const { server } = createSink();
  server.listen(port, () => {
    process.stdout.write(`OTLP and Sentry sink listening on http://localhost:${port}\n`);
  });
}
