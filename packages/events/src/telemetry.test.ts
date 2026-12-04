import { randomUUID } from 'node:crypto';
import { context, metrics, propagation, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import {
  AggregationTemporality,
  MeterProvider,
  MetricReader,
  type ResourceMetrics,
} from '@opentelemetry/sdk-metrics';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import type { ConfirmChannel, ConsumeMessage } from 'amqplib';
import { Pool } from 'pg';
import { silentLogger } from '@ryh/testing';
import { parseEnvelope, type EventEnvelope } from './envelope';
import { OutboxRelay } from './outbox-relay';
import { connectEventBus, type AmqpConnection } from './rabbit';
import {
  extractTraceContext,
  isTraceCarrier,
  resetEventInstruments,
  splitTraceContext,
  TRACE_KEY,
  withTraceContext,
} from './telemetry';

class TestReader extends MetricReader {
  constructor() {
    super({ aggregationTemporalitySelector: () => AggregationTemporality.CUMULATIVE });
  }
  protected onForceFlush() {
    return Promise.resolve();
  }
  protected onShutdown() {
    return Promise.resolve();
  }
}

const spans = new InMemorySpanExporter();
const reader = new TestReader();
const contextManager = new AsyncLocalStorageContextManager();

beforeAll(() => {
  context.setGlobalContextManager(contextManager.enable());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  trace.setGlobalTracerProvider(
    new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter: spans })] }),
  );
  metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));
  resetEventInstruments();
});

afterAll(() => {
  for (const api of [trace, metrics, context, propagation]) api.disable();
  resetEventInstruments();
});

beforeEach(() => spans.reset());

/** Every data point of a metric, as { attributes, value }. */
async function points(name: string) {
  const { resourceMetrics } = (await reader.collect()) as { resourceMetrics: ResourceMetrics };
  const metric = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .find((m) => m.descriptor.name === name);
  return (metric?.dataPoints ?? []).map((point) => ({
    attributes: point.attributes,
    value: typeof point.value === 'number' ? point.value : (point.value as { count: number }).count,
  }));
}

const tracer = () => trace.getTracer('test');

describe('trace context on events', () => {
  it('saves the current trace with the payload, and nothing without one', () => {
    expect(withTraceContext({ a: 1 })).toEqual({ a: 1 });
    tracer().startActiveSpan('request', (span) => {
      const saved: Record<string, unknown> = withTraceContext({ a: 1 });
      expect(saved).toEqual({
        a: 1,
        [TRACE_KEY]: {
          traceparent: `00-${span.spanContext().traceId}-${span.spanContext().spanId}-01`,
        },
      });
      expect(splitTraceContext(saved)).toEqual({ payload: { a: 1 }, trace: saved[TRACE_KEY] });
      span.end();
    });
  });

  it('keeps tracestate, and drops saved traces that are not valid', () => {
    const parent = propagation.extract(context.active(), {
      traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      tracestate: 'ryh=1',
    });
    context.with(parent, () => {
      expect(withTraceContext({})).toEqual({
        [TRACE_KEY]: {
          traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
          tracestate: 'ryh=1',
        },
      });
    });
    expect(splitTraceContext({ a: 1 })).toEqual({ payload: { a: 1 } });
    expect(splitTraceContext({ a: 1, [TRACE_KEY]: 'junk' })).toEqual({ payload: { a: 1 } });
    expect(isTraceCarrier({ traceparent: 'x' })).toBe(false);
    expect(
      isTraceCarrier({
        traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
        tracestate: 1,
      }),
    ).toBe(false);
    expect(isTraceCarrier(null)).toBe(false);
  });

  it('reads trace headers given as Buffers (how amqplib may return them)', () => {
    const extracted = extractTraceContext({
      traceparent: Buffer.from('00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'),
      other: 3,
    });
    expect(trace.getSpanContext(extracted)?.traceId).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
    expect(trace.getSpanContext(extractTraceContext(undefined))).toBeUndefined();
  });

  it('keeps a valid trace on parsed envelopes and drops an invalid one', () => {
    const base = { id: '1', type: 't', source: 's', occurredAt: 'now', payload: {} };
    const traced = {
      ...base,
      trace: { traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01' },
    };
    expect(parseEnvelope(Buffer.from(JSON.stringify(traced)))).toEqual(traced);
    expect(parseEnvelope(Buffer.from(JSON.stringify({ ...base, trace: 'x' })))).toEqual(base);
  });
});

/** RabbitMQ stand-in that passes messages from publish() straight to the consumer. */
function loopbackRabbit(queueSizes: Record<string, number> = {}) {
  let consumer: ((message: ConsumeMessage | null) => void) | undefined;
  const sentTo: { queue: string; headers: Record<string, unknown> }[] = [];
  const channel = {
    assertExchange: () => Promise.resolve({}),
    assertQueue: () => Promise.resolve({}),
    bindQueue: () => Promise.resolve({}),
    prefetch: () => Promise.resolve({}),
    checkQueue: (queue: string) =>
      queue in queueSizes
        ? Promise.resolve({ queue, messageCount: queueSizes[queue], consumerCount: 1 })
        : Promise.reject(new Error('NOT_FOUND')),
    publish: (
      _exchange: string,
      _key: string,
      content: Buffer,
      options: { headers: Record<string, unknown> },
    ) => {
      setImmediate(() =>
        consumer?.({
          content,
          properties: { headers: options.headers },
          fields: {},
        } as unknown as ConsumeMessage),
      );
      return true;
    },
    waitForConfirms: () => Promise.resolve(),
    sendToQueue: (
      queue: string,
      _content: Buffer,
      options: { headers: Record<string, unknown> },
    ) => {
      sentTo.push({ queue, headers: options.headers });
      return true;
    },
    consume: (_queue: string, onMessage: (message: ConsumeMessage | null) => void) => {
      consumer = onMessage;
      return Promise.resolve({ consumerTag: 't' });
    },
    ack: () => undefined,
    close: () => Promise.resolve(),
  };
  const connection: AmqpConnection = {
    createConfirmChannel: () => Promise.resolve(channel as unknown as ConfirmChannel),
    close: () => Promise.resolve(),
    on: () => undefined,
  };
  return { connection, channel, sentTo };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('tracing and metrics through RabbitMQ', () => {
  it('continues the request trace: publish (producer) → process (consumer)', async () => {
    const rabbit = loopbackRabbit({
      'comms.events': 2,
      'comms.events.retry': 0,
      'comms.events.dead': 1,
    });
    const bus = await connectEventBus({
      url: 'amqp://x',
      logger: silentLogger(),
      connectFn: () => Promise.resolve(rabbit.connection),
    });
    let handlerTrace: string | undefined;
    await bus.subscribe({
      queue: 'comms.events',
      eventTypes: ['#'],
      handler: (value) => {
        handlerTrace = trace.getActiveSpan()?.spanContext().traceId;
        return value.payload.fail ? Promise.reject(new Error('cannot send')) : Promise.resolve();
      },
    });

    // The request that saved the event.
    const request = tracer().startSpan('POST /v1/bookings', { kind: SpanKind.SERVER });
    const saved = trace.setSpan(context.active(), request);
    const payload = context.with(saved, () => withTraceContext({ ok: true }));
    request.end();
    const { payload: data, trace: carrier } = splitTraceContext(payload);
    const value: EventEnvelope = {
      id: randomUUID(),
      type: 'consultation.booking.confirmed.v1',
      source: 'consultation',
      occurredAt: new Date().toISOString(),
      payload: data,
      ...(carrier ? { trace: carrier } : {}),
    };

    await bus.publish(value);
    await settle();

    const finished = spans.getFinishedSpans();
    const producer = finished.find((s) => s.name === 'publish consultation.booking.confirmed.v1')!;
    const consumer = finished.find((s) => s.name === 'process consultation.booking.confirmed.v1')!;
    const traceId = request.spanContext().traceId;
    expect(producer.kind).toBe(SpanKind.PRODUCER);
    expect(producer.spanContext().traceId).toBe(traceId);
    expect(producer.parentSpanContext?.spanId).toBe(request.spanContext().spanId);
    expect(consumer.kind).toBe(SpanKind.CONSUMER);
    expect(consumer.parentSpanContext?.spanId).toBe(producer.spanContext().spanId);
    expect(consumer.attributes).toMatchObject({
      'messaging.destination.name': 'comms.events',
      'messaging.rabbitmq.message.attempt': 1,
    });
    expect(handlerTrace).toBe(traceId);

    // A failing handler: the span says so, the message is retried, the outcome is counted.
    await bus.publish({ ...value, id: randomUUID(), payload: { fail: true } });
    await settle();
    const failed = spans
      .getFinishedSpans()
      .filter((s) => s.name.startsWith('process'))
      .at(-1)!;
    expect(failed.status.code).toBe(SpanStatusCode.ERROR);
    expect(failed.events.map((e) => e.name)).toContain('exception');

    expect(await points('ryh.events.published')).toEqual([
      { attributes: { 'event.type': 'consultation.booking.confirmed.v1' }, value: 2 },
    ]);
    expect(await points('ryh.events.processed')).toEqual(
      expect.arrayContaining([
        {
          attributes: {
            queue: 'comms.events',
            'event.type': 'consultation.booking.confirmed.v1',
            outcome: 'ok',
          },
          value: 1,
        },
        {
          attributes: {
            queue: 'comms.events',
            'event.type': 'consultation.booking.confirmed.v1',
            outcome: 'retry',
          },
          value: 1,
        },
      ]),
    );
    expect((await points('ryh.events.processing.duration'))[0]?.value).toBe(2);

    // Queue sizes, read when metrics are collected.
    expect(await points('ryh.queue.messages')).toEqual([
      { attributes: { queue: 'comms.events', role: 'main', consumers: true }, value: 2 },
      { attributes: { queue: 'comms.events.retry', role: 'retry', consumers: true }, value: 0 },
      { attributes: { queue: 'comms.events.dead', role: 'dead', consumers: true }, value: 1 },
    ]);
    await bus.close();
  });

  it('marks a publish that RabbitMQ refused, and skips queues it cannot read', async () => {
    const rabbit = loopbackRabbit({});
    rabbit.channel.waitForConfirms = () => Promise.reject(new Error('nacked'));
    const bus = await connectEventBus({
      url: 'amqp://x',
      logger: silentLogger(),
      connectFn: () => Promise.resolve(rabbit.connection),
    });
    await bus.subscribe({
      queue: 'video.events',
      eventTypes: ['#'],
      handler: () => Promise.resolve(),
    });
    await expect(
      bus.publish({
        id: randomUUID(),
        type: 'video.completed.v1',
        source: 'video',
        occurredAt: new Date().toISOString(),
        payload: {},
      }),
    ).rejects.toThrow('nacked');
    const span = spans.getFinishedSpans().find((s) => s.name === 'publish video.completed.v1')!;
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    expect(
      (await points('ryh.queue.messages')).some((p) =>
        String(p.attributes.queue).startsWith('video'),
      ),
    ).toBe(false);
    await bus.close();
  });

  it('counts unreadable messages', async () => {
    const rabbit = loopbackRabbit({});
    const bus = await connectEventBus({
      url: 'amqp://x',
      logger: silentLogger(),
      connectFn: () => Promise.resolve(rabbit.connection),
    });
    await bus.subscribe({
      queue: 'identity.events',
      eventTypes: ['#'],
      handler: () => Promise.resolve(),
    });
    rabbit.channel.publish('x', 'y', Buffer.from('garbage'), { headers: {} });
    await settle();
    expect(rabbit.sentTo).toEqual([
      {
        queue: 'identity.events.dead',
        headers: { 'x-last-error': expect.stringContaining('SyntaxError') },
      },
    ]);
    expect(await points('ryh.events.processed')).toEqual(
      expect.arrayContaining([
        {
          attributes: {
            queue: 'identity.events',
            'event.type': 'unreadable',
            outcome: 'unreadable',
          },
          value: 1,
        },
      ]),
    );
    await bus.close();
  });
});

describe('outbox relay: traces, analytics and backlog', () => {
  const pool = new Pool({
    connectionString:
      process.env.TEST_DATABASE_URL ??
      'postgres://identity_svc:identity_dev@localhost:5432/identity',
  });
  const table = `relay_telemetry_${process.pid}`;

  beforeAll(() =>
    pool.query(`CREATE TABLE IF NOT EXISTS ${table} (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      type text NOT NULL,
      payload jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      published_at timestamptz,
      publish_attempts integer NOT NULL DEFAULT 0)`),
  );
  afterAll(async () => {
    await pool.query(`DROP TABLE IF EXISTS ${table}`);
    await pool.end();
  });

  it('moves the saved trace onto the envelope, tells onEvent, and reports the backlog', async () => {
    const traceparent = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    await pool.query(
      `INSERT INTO ${table} (type, payload, created_at) VALUES ($1, $2, now() - interval '90 seconds')`,
      ['identity.user.registered.v1', { userId: 'u1', [TRACE_KEY]: { traceparent } }],
    );
    const sent: EventEnvelope[] = [];
    const seen: string[] = [];
    let fail = false;
    const relay = new OutboxRelay({
      pool,
      table,
      source: 'identity',
      logger: silentLogger(),
      intervalMs: 60_000,
      bus: { publish: (value) => (sent.push(value), Promise.resolve()) },
      onEvent: (value) => {
        seen.push(value.type);
        if (fail) throw new Error('analytics down');
      },
    });

    relay.start();
    // Before the first batch: one event waiting for about 90 seconds.
    const [pending] = await points('ryh.outbox.pending');
    expect(pending).toEqual({ attributes: { source: 'identity' }, value: 1 });
    expect((await points('ryh.outbox.oldest_age'))[0]?.value).toBeGreaterThanOrEqual(89);

    for (let i = 0; i < 100 && sent.length === 0; i += 1) await settle();
    expect(sent[0]).toMatchObject({ payload: { userId: 'u1' }, trace: { traceparent } });
    expect(sent[0]?.payload).not.toHaveProperty(TRACE_KEY);
    expect(seen).toEqual(['identity.user.registered.v1']);

    fail = true;
    await pool.query(
      `INSERT INTO ${table} (type, payload) VALUES ('identity.user.updated.v1', '{}')`,
    );
    expect(await relay.publishBatch()).toBe(1); // a failing onEvent doesn't stop publishing
    expect(await points('ryh.outbox.pending')).toEqual([
      { attributes: { source: 'identity' }, value: 0 },
    ]);
    await relay.stop();
  });

  it('reports a backlog it cannot read as a warning, not a crash', async () => {
    const warn = jest.fn();
    const relay = new OutboxRelay({
      pool,
      table: 'no_such_outbox',
      source: 'video',
      logger: { ...silentLogger(), warn },
      intervalMs: 60_000,
      bus: { publish: () => Promise.resolve() },
    });
    relay.start();
    await points('ryh.outbox.pending');
    await relay.stop();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      'Could not read the outbox backlog',
    );
  });
});
