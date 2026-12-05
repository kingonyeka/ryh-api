import { type EventEnvelope } from './envelope';

/** Publishes events to the broker. Services never call this directly in a request:
 *  they write to their outbox, and the outbox relay publishes. */
export interface EventPublisher {
  publish(event: EventEnvelope): Promise<void>;
}

export type EventHandler = (event: EventEnvelope) => Promise<void>;

export interface EventSubscriber {
  subscribe(type: string, handler: EventHandler): void;
}

/**
 * Transactional outbox (architecture doc, section 6). `add` is called inside the same
 * database transaction as the state change; the relay calls `takeBatch` + `markPublished`.
 */
export interface OutboxRepository<TTx = unknown> {
  add(event: EventEnvelope, tx: TTx): Promise<void>;
  takeBatch(limit: number): Promise<EventEnvelope[]>;
  markPublished(eventIds: string[]): Promise<void>;
}

/**
 * Inbox: records processed event IDs so a redelivered event has no effect.
 * `tryRecord` returns false when the event was already processed.
 */
export interface InboxRepository<TTx = unknown> {
  tryRecord(eventId: string, consumer: string, tx: TTx): Promise<boolean>;
}
