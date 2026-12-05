import { type EventEnvelope } from './envelope';
import { type EventHandler, type InboxRepository } from './ports';

export type TransactionRunner<TTx> = <T>(work: (tx: TTx) => Promise<T>) => Promise<T>;

/**
 * Wraps a handler so it runs at most once per event: the inbox record and the
 * handler's own writes commit in one transaction, or neither does.
 */
export function idempotentConsumer<TTx>(
  consumer: string,
  inbox: InboxRepository<TTx>,
  transaction: TransactionRunner<TTx>,
  handler: (event: EventEnvelope, tx: TTx) => Promise<void>,
): EventHandler {
  return (event) =>
    transaction(async (tx) => {
      const isFirstDelivery = await inbox.tryRecord(event.eventId, consumer, tx);
      if (!isFirstDelivery) return;
      await handler(event, tx);
    });
}
