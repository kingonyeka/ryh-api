import { createEvent, parseEvent } from './envelope';
import { idempotentConsumer } from './idempotent-consumer';
import { InMemoryEventBus, InMemoryInbox, InMemoryOutbox } from './in-memory';
import { OutboxRelay } from './outbox-relay';
import { type EventPublisher } from './ports';

const base = { producer: 'scheduling-service', correlationId: 'req-12345678', subjectId: 'bkg_1' };

describe('createEvent', () => {
  it('fills id, version and timestamp and validates the envelope', () => {
    const event = createEvent(
      { ...base, type: 'booking.confirmed', data: { bookingId: 'bkg_1' } },
      () => new Date('2026-11-27T10:00:00Z'),
    );

    expect(event.eventId).toMatch(/^[0-9a-f-]{36}$/);
    expect(event.version).toBe(1);
    expect(event.occurredAt).toBe('2026-11-27T10:00:00.000Z');
  });

  it('rejects badly named event types', () => {
    expect(() => createEvent({ ...base, type: 'BookingConfirmed', data: {} })).toThrow(/type must look like/);
  });

  it('parseEvent rejects payloads missing required fields', () => {
    expect(() => parseEvent({ type: 'booking.confirmed' })).toThrow();
  });
});

describe('OutboxRelay', () => {
  it('publishes pending events in order and removes them from the outbox', async () => {
    const outbox = new InMemoryOutbox();
    const bus = new InMemoryEventBus();
    const e1 = createEvent({ ...base, type: 'booking.held', data: {} });
    const e2 = createEvent({ ...base, type: 'booking.confirmed', data: {} });
    await outbox.add(e1);
    await outbox.add(e2);

    await expect(new OutboxRelay(outbox, bus).tick()).resolves.toBe(2);
    expect(bus.published.map((e) => e.type)).toEqual(['booking.held', 'booking.confirmed']);
    expect(outbox.size).toBe(0);
  });

  it('keeps unpublished events when the broker fails mid-batch', async () => {
    const outbox = new InMemoryOutbox();
    const e1 = createEvent({ ...base, type: 'booking.held', data: {} });
    const e2 = createEvent({ ...base, type: 'booking.confirmed', data: {} });
    await outbox.add(e1);
    await outbox.add(e2);

    let calls = 0;
    const flaky: EventPublisher = {
      publish: () => (++calls === 2 ? Promise.reject(new Error('broker down')) : Promise.resolve()),
    };

    await expect(new OutboxRelay(outbox, flaky).tick()).rejects.toThrow('broker down');
    expect(outbox.size).toBe(1);
    await expect(outbox.takeBatch(10)).resolves.toEqual([e2]);
  });
});

describe('idempotentConsumer', () => {
  it('handles a redelivered event only once', async () => {
    const handled: string[] = [];
    const handler = idempotentConsumer<void>(
      'notifications',
      new InMemoryInbox(),
      (work) => work(undefined),
      (event) => {
        handled.push(event.eventId);
        return Promise.resolve();
      },
    );
    const event = createEvent({ ...base, type: 'booking.confirmed', data: {} });

    await handler(event);
    await handler(event);

    expect(handled).toEqual([event.eventId]);
  });

  it('lets different consumers each process the same event', async () => {
    const inbox = new InMemoryInbox();
    const event = createEvent({ ...base, type: 'booking.confirmed', data: {} });
    await expect(inbox.tryRecord(event.eventId, 'notifications')).resolves.toBe(true);
    await expect(inbox.tryRecord(event.eventId, 'audit')).resolves.toBe(true);
  });
});

describe('InMemoryEventBus', () => {
  it('delivers to every subscriber of the type', async () => {
    const bus = new InMemoryEventBus();
    const seen: string[] = [];
    bus.subscribe('user.registered', (e) => Promise.resolve(void seen.push(`a:${e.subjectId}`)));
    bus.subscribe('user.registered', (e) => Promise.resolve(void seen.push(`b:${e.subjectId}`)));

    await bus.publish(createEvent({ ...base, subjectId: 'usr_1', type: 'user.registered', data: {} }));
    expect(seen).toEqual(['a:usr_1', 'b:usr_1']);
  });
});
