import { type EventPublisher, type OutboxRepository } from './ports';

export interface OutboxRelayOptions {
  batchSize?: number;
}

/**
 * Moves events from the outbox to the broker. Run on an interval (or on NOTIFY).
 * Publishing is at-least-once: if the process dies after publish and before
 * markPublished, the event is sent again, which consumers handle via the inbox.
 */
export class OutboxRelay {
  constructor(
    private readonly outbox: OutboxRepository,
    private readonly publisher: EventPublisher,
    private readonly options: OutboxRelayOptions = {},
  ) {}

  /** Publishes one batch and returns how many events went out. Stops at the first
   *  failure so events keep their order; the rest are retried on the next tick. */
  async tick(): Promise<number> {
    const batch = await this.outbox.takeBatch(this.options.batchSize ?? 100);
    const published: string[] = [];
    try {
      for (const event of batch) {
        await this.publisher.publish(event);
        published.push(event.eventId);
      }
    } finally {
      if (published.length > 0) await this.outbox.markPublished(published);
    }
    return published.length;
  }
}
