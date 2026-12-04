import {
  context,
  metrics,
  propagation,
  ROOT_CONTEXT,
  type Context,
  type Counter,
  type Histogram,
  type TextMapGetter,
} from '@opentelemetry/api';

/**
 * Tracing and metrics for events. Uses only the OpenTelemetry API: when no SDK is running
 * (tests, or monitoring turned off) every call here does nothing.
 *
 * A trace follows an event end to end: the request that saved it (outbox) → the relay that
 * published it → the service that handled it, and anything that service does next.
 */

/** The W3C trace headers an event carries. */
export interface TraceCarrier {
  traceparent: string;
  tracestate?: string;
}

/** Outbox payloads keep the trace under this key; the relay moves it onto the envelope. */
export const TRACE_KEY = '__trace';

const TRACEPARENT = /^[\da-f]{2}-[\da-f]{32}-[\da-f]{16}-[\da-f]{2}$/;

export function isTraceCarrier(value: unknown): value is TraceCarrier {
  if (typeof value !== 'object' || value === null) return false;
  const { traceparent, tracestate } = value as Record<string, unknown>;
  return (
    typeof traceparent === 'string' &&
    TRACEPARENT.test(traceparent) &&
    (tracestate === undefined || typeof tracestate === 'string')
  );
}

/** The current trace as headers, or undefined when there is none. */
export function currentTraceCarrier(active: Context = context.active()): TraceCarrier | undefined {
  const carrier: Record<string, string> = {};
  propagation.inject(active, carrier);
  if (!carrier.traceparent) return undefined;
  return carrier.tracestate
    ? { traceparent: carrier.traceparent, tracestate: carrier.tracestate }
    : { traceparent: carrier.traceparent };
}

/**
 * Adds the current trace to an event payload before it is saved in the outbox, so the event
 * stays part of the request that caused it. Payloads are unchanged when tracing is off.
 */
export function withTraceContext<T extends Record<string, unknown>>(payload: T): T {
  const carrier = currentTraceCarrier();
  return carrier ? { ...payload, [TRACE_KEY]: carrier } : payload;
}

/** Splits a saved payload into the event's own data and the trace it was saved with. */
export function splitTraceContext(payload: Record<string, unknown>): {
  payload: Record<string, unknown>;
  trace?: TraceCarrier;
} {
  if (!(TRACE_KEY in payload)) return { payload };
  const { [TRACE_KEY]: saved, ...rest } = payload;
  return isTraceCarrier(saved) ? { payload: rest, trace: saved } : { payload: rest };
}

/** amqplib may hand header values back as Buffers. */
const headerGetter: TextMapGetter<Record<string, unknown>> = {
  keys: (carrier) => Object.keys(carrier),
  get: (carrier, key) => {
    const value = carrier[key];
    if (typeof value === 'string') return value;
    if (Buffer.isBuffer(value)) return value.toString('utf8');
    return undefined;
  },
};

/** The trace context carried by message headers (or by the envelope, as a fallback). */
export function extractTraceContext(
  headers: Record<string, unknown> | undefined,
  fallback?: TraceCarrier,
): Context {
  const carrier = { ...(fallback ?? {}), ...(headers ?? {}) };
  return propagation.extract(ROOT_CONTEXT, carrier, headerGetter);
}

export const tracerName = '@ryh/events';

// ── metrics ─────────────────────────────────────────────────────────────────────────────────
// Instruments are made on first use, after the SDK has started (a meter taken earlier would
// stay a no-op).

export type EventOutcome = 'ok' | 'retry' | 'dead' | 'unreadable';

interface EventInstruments {
  published: Counter;
  processed: Counter;
  duration: Histogram;
}

let instruments: EventInstruments | undefined;

export function eventInstruments(): EventInstruments {
  if (instruments) return instruments;
  const meter = metrics.getMeter(tracerName);
  instruments = {
    published: meter.createCounter('ryh.events.published', {
      description: 'Events published to RabbitMQ',
      unit: '{event}',
    }),
    processed: meter.createCounter('ryh.events.processed', {
      description: 'Events handled by a consumer, by outcome (ok, retry, dead, unreadable)',
      unit: '{event}',
    }),
    duration: meter.createHistogram('ryh.events.processing.duration', {
      description: 'Time a consumer took to handle an event',
      unit: 's',
      advice: { explicitBucketBoundaries: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30] },
    }),
  };
  return instruments;
}

/** For tests: forget the instruments so a new meter provider is picked up. */
export function resetEventInstruments(): void {
  instruments = undefined;
}
