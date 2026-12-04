import { Writable } from 'node:stream';
import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { TracerProvider } from '@opentelemetry/sdk-trace';
import express from 'express';
import request from 'supertest';
import { createLogger } from '@ryh/logger';
import { createBaseApp, errorHandler, TRACE_ID_HEADER } from './index';

/** With tracing on, each request runs inside a span (the http instrumentation does this). */
function inSpan(): express.RequestHandler {
  const tracer = trace.getTracer('test');
  return (_req, res, next) => {
    const span = tracer.startSpan('request');
    res.on('finish', () => span.end());
    context.with(trace.setSpan(context.active(), span), next);
  };
}

describe('tracing', () => {
  beforeAll(() => {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    trace.setGlobalTracerProvider(new TracerProvider());
  });
  afterAll(() => {
    trace.disable();
    context.disable();
  });

  it('returns the trace ID on every response and in error bodies', async () => {
    const logger = createLogger({ service: 'test', level: 'silent' });
    const outer = express();
    outer.use(inSpan());
    const app = createBaseApp({ logger });
    app.get('/ok', (_req, res) => {
      res.json({ ok: true });
    });
    app.get('/fail', () => {
      throw new Error('boom');
    });
    app.use(errorHandler(logger));
    outer.use(app);

    const ok = await request(outer).get('/ok');
    expect(ok.headers[TRACE_ID_HEADER]).toMatch(/^[\da-f]{32}$/);
    const failed = await request(outer).get('/fail');
    expect(failed.status).toBe(500);
    expect(failed.body.traceId).toBe(failed.headers[TRACE_ID_HEADER]);
  });

  it('has no trace ID when tracing is off', async () => {
    const res = await request(
      createBaseApp({ logger: createLogger({ service: 't', level: 'silent' }) }).get(
        '/x',
        (_q, r) => {
          r.json({});
        },
      ),
    ).get('/x');
    expect(res.headers[TRACE_ID_HEADER]).toBeUndefined();
  });

  it('never logs the calendar link or search terms', async () => {
    const lines: string[] = [];
    const destination = new Writable({
      write(chunk: Buffer, _enc, done) {
        lines.push(chunk.toString());
        done();
      },
    });
    const app = createBaseApp({ logger: createLogger({ service: 't', destination }) });
    app.get('/v1/calendar/:token', (_q, r) => {
      r.send('ok');
    });
    await request(app).get('/v1/calendar/secret-feed?q=lee%40x.com');
    const logged = lines.join('');
    expect(logged).toContain('/v1/calendar/[redacted]?q=[redacted]');
    expect(logged).not.toContain('secret-feed');
    expect(logged).not.toContain('lee%40x.com');
  });
});
