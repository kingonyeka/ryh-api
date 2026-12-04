import { isTraceCarrier, type TraceCarrier } from './telemetry';

/**
 * Every event on RabbitMQ has the same envelope. `id` is the outbox row's ID: unique, so a
 * consumer can tell when it sees the same event twice. `type` is also the routing key,
 * e.g. identity.user.registered.v1 (<service>.<thing>.<what happened>.v<version>).
 */
export interface EventEnvelope<TPayload = Record<string, unknown>> {
  id: string;
  type: string;
  /** The service that published it, e.g. "identity". */
  source: string;
  occurredAt: string;
  payload: TPayload;
  /** The trace of the request that caused the event (when tracing is on). */
  trace?: TraceCarrier;
}

/** Reads an envelope from a message body; throws if it isn't one. */
export function parseEnvelope(content: Buffer): EventEnvelope {
  const value = JSON.parse(content.toString('utf8')) as Partial<EventEnvelope>;
  if (
    typeof value?.id !== 'string' ||
    typeof value.type !== 'string' ||
    typeof value.source !== 'string' ||
    typeof value.occurredAt !== 'string' ||
    typeof value.payload !== 'object' ||
    value.payload === null
  ) {
    throw new Error('Not an event envelope');
  }
  const { trace, ...envelope } = value as EventEnvelope;
  return isTraceCarrier(trace) ? { ...envelope, trace } : envelope;
}
