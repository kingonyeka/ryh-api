import { type EventEnvelope } from './envelope';
import {
  type EventHandler,
  type EventPublisher,
  type EventSubscriber,
  type InboxRepository,
  type OutboxRepository,
} from './ports';

/** In-process bus for unit and component tests. Delivers synchronously, in order. */
export class InMemoryEventBus implements EventPublisher, EventSubscriber {
  readonly published: EventEnvelope[] = [];
  private readonly handlers = new Map<string, EventHandler[]>();

  subscribe(type: string, handler: EventHandler): void {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), handler]);
  }

  async publish(event: EventEnvelope): Promise<void> {
    this.published.push(event);
    for (const handler of this.handlers.get(event.type) ?? []) await handler(event);
  }
}

export class InMemoryOutbox implements OutboxRepository<void> {
  private readonly pending: EventEnvelope[] = [];

  add(event: EventEnvelope): Promise<void> {
    this.pending.push(event);
    return Promise.resolve();
  }
  takeBatch(limit: number): Promise<EventEnvelope[]> {
    return Promise.resolve(this.pending.slice(0, limit));
  }
  markPublished(eventIds: string[]): Promise<void> {
    const ids = new Set(eventIds);
    for (let i = this.pending.length - 1; i >= 0; i -= 1) {
      if (ids.has(this.pending[i]!.eventId)) this.pending.splice(i, 1);
    }
    return Promise.resolve();
  }
  get size(): number {
    return this.pending.length;
  }
}

export class InMemoryInbox implements InboxRepository<void> {
  private readonly seen = new Set<string>();
  tryRecord(eventId: string, consumer: string): Promise<boolean> {
    const key = `${consumer}:${eventId}`;
    if (this.seen.has(key)) return Promise.resolve(false);
    this.seen.add(key);
    return Promise.resolve(true);
  }
}
