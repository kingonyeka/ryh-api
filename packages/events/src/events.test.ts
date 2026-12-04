import { randomUUID } from 'node:crypto';
import type { ConfirmChannel, ConsumeMessage } from 'amqplib';
import { Pool } from 'pg';
import { silentLogger } from '@ryh/testing';
import { parseEnvelope, type EventEnvelope } from './envelope';
import { OutboxRelay } from './outbox-relay';
import { connectEventBus, EVENTS_EXCHANGE, MAX_ATTEMPTS, type AmqpConnection } from './rabbit';

/** A stand-in for RabbitMQ that records what the code does. */
function fakeRabbit() {
  const published: { exchange: string; key: string; body: EventEnvelope }[] = [];
  const sentTo: { queue: string; headers: Record<string, unknown> | undefined }[] = [];
  const acked: ConsumeMessage[] = [];
  let consumer: ((message: ConsumeMessage | null) => void) | undefined;
  const calls: string[] = [];

  const channel = {
    assertExchange: (name: string) => (calls.push(`exchange ${name}`), Promise.resolve({})),
    assertQueue: (name: string) => (calls.push(`queue ${name}`), Promise.resolve({})),
    bindQueue: (queue: string, _ex: string, key: string) => (
      calls.push(`bind ${queue} ${key}`),
      Promise.resolve({})
    ),
    prefetch: () => Promise.resolve({}),
    publish: (exchange: string, key: string, content: Buffer) => {
      published.push({ exchange, key, body: JSON.parse(content.toString()) as EventEnvelope });
      return true;
    },
    waitForConfirms: () => Promise.resolve(),
    sendToQueue: (
      queue: string,
      _content: Buffer,
      options?: { headers?: Record<string, unknown> },
    ) => {
      sentTo.push({ queue, headers: options?.headers });
      return true;
    },
    consume: (_queue: string, onMessage: (message: ConsumeMessage | null) => void) => {
      consumer = onMessage;
      return Promise.resolve({ consumerTag: 't' });
    },
    ack: (message: ConsumeMessage) => acked.push(message),
    close: () => Promise.resolve(),
  };
  const listeners: Record<string, (err?: Error) => void> = {};
  const connection: AmqpConnection = {
    createConfirmChannel: () => Promise.resolve(channel as unknown as ConfirmChannel),
    close: () => Promise.resolve(),
    on: (event, listener) => (listeners[event] = listener),
  };

  const deliver = (body: unknown, attempts?: number) => {
    const message = {
      content: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
      properties: { headers: attempts === undefined ? {} : { 'x-attempts': attempts } },
      fields: {},
    } as unknown as ConsumeMessage;
    consumer!(message);
    consumer!(null);
    return message;
  };

  return { connection, published, sentTo, acked, calls, deliver, listeners };
}

const event = (overrides: Partial<EventEnvelope> = {}): EventEnvelope => ({
  id: randomUUID(),
  type: 'identity.user.registered.v1',
  source: 'identity',
  occurredAt: new Date().toISOString(),
  payload: { userId: 'u1' },
  ...overrides,
});

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('event envelope', () => {
  it('parses a valid envelope and refuses anything else', () => {
    const value = event();
    expect(parseEnvelope(Buffer.from(JSON.stringify(value)))).toEqual(value);
    expect(() => parseEnvelope(Buffer.from('{"id":1}'))).toThrow('Not an event envelope');
    expect(() => parseEnvelope(Buffer.from('null'))).toThrow();
  });
});

describe('event bus', () => {
  it('publishes to the shared exchange with the type as routing key', async () => {
    const rabbit = fakeRabbit();
    const bus = await connectEventBus({
      url: 'amqp://x',
      logger: silentLogger(),
      connectFn: () => Promise.resolve(rabbit.connection),
    });
    const value = event();
    await bus.publish(value);
    expect(rabbit.published).toEqual([{ exchange: EVENTS_EXCHANGE, key: value.type, body: value }]);
    rabbit.listeners.error?.(new Error('boom'));
    rabbit.listeners.close?.();
    await bus.close();
  });

  it('sets up the queue, retry queue and dead-letter queue, and handles events', async () => {
    const rabbit = fakeRabbit();
    const bus = await connectEventBus({
      url: 'amqp://x',
      logger: silentLogger(),
      connectFn: () => Promise.resolve(rabbit.connection),
    });
    const handled: string[] = [];
    await bus.subscribe({
      queue: 'comms.events',
      eventTypes: ['identity.#', 'consultation.#'],
      handler: (value) => {
        if (value.payload.fail) return Promise.reject(new Error('handler failed'));
        handled.push(value.id);
        return Promise.resolve();
      },
    });
    expect(rabbit.calls).toEqual(
      expect.arrayContaining([
        'queue comms.events',
        'queue comms.events.retry',
        'queue comms.events.dead',
        'bind comms.events identity.#',
        'bind comms.events consultation.#',
      ]),
    );

    const ok = event();
    rabbit.deliver(ok);
    await flush();
    expect(handled).toEqual([ok.id]);

    rabbit.deliver(event({ payload: { fail: true } }));
    await flush();
    expect(rabbit.sentTo.at(-1)).toEqual({
      queue: 'comms.events.retry',
      headers: { 'x-attempts': 1, 'x-last-error': 'Error: handler failed' },
    });

    rabbit.deliver(event({ payload: { fail: true } }), MAX_ATTEMPTS - 1);
    await flush();
    expect(rabbit.sentTo.at(-1)!.queue).toBe('comms.events.dead');

    rabbit.deliver('not json');
    await flush();
    expect(rabbit.sentTo.at(-1)!.queue).toBe('comms.events.dead');
    expect(rabbit.acked).toHaveLength(4);
  });
});

describe('outbox relay', () => {
  const pool = new Pool({
    connectionString:
      process.env.TEST_DATABASE_URL ??
      'postgres://identity_svc:identity_dev@localhost:5432/identity',
  });
  const table = `relay_test_${process.pid}`;

  beforeAll(async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS ${table} (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      type text NOT NULL,
      payload jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      published_at timestamptz,
      publish_attempts integer NOT NULL DEFAULT 0)`);
  });
  afterAll(async () => {
    await pool.query(`DROP TABLE IF EXISTS ${table}`);
    await pool.end();
  });
  beforeEach(() => pool.query(`DELETE FROM ${table}`));

  const add = (type: string) =>
    pool.query(`INSERT INTO ${table} (type, payload) VALUES ($1, '{"a":1}')`, [type]);

  it('publishes unsent events in order and marks them sent', async () => {
    await add('identity.one.v1');
    await add('identity.two.v1');
    const sent: EventEnvelope[] = [];
    const batches: number[] = [];
    const relay = new OutboxRelay({
      pool,
      table,
      source: 'identity',
      logger: silentLogger(),
      bus: { publish: (value) => (sent.push(value), Promise.resolve()) },
      onPublished: (count) => batches.push(count),
    });

    expect(await relay.publishBatch()).toBe(2);
    expect(batches).toEqual([2]);
    expect(sent.map((value) => value.type)).toEqual(['identity.one.v1', 'identity.two.v1']);
    expect(sent[0]).toMatchObject({ source: 'identity', payload: { a: 1 } });
    expect(await relay.publishBatch()).toBe(0);
    expect(batches).toEqual([2]); // not called for empty batches
  });

  it('stops at the first failure and counts the attempt', async () => {
    await add('identity.one.v1');
    await add('identity.two.v1');
    const relay = new OutboxRelay({
      pool,
      table,
      source: 'identity',
      logger: silentLogger(),
      bus: { publish: () => Promise.reject(new Error('rabbit down')) },
    });
    expect(await relay.publishBatch()).toBe(0);
    const { rows } = await pool.query<{ publish_attempts: number }>(
      `SELECT publish_attempts FROM ${table} ORDER BY created_at`,
    );
    expect(rows.map((row) => row.publish_attempts)).toEqual([1, 0]);
  });

  it('runs on a timer until stopped, and survives database errors', async () => {
    await add('identity.one.v1');
    const sent: string[] = [];
    const relay = new OutboxRelay({
      pool,
      table,
      source: 'identity',
      logger: silentLogger(),
      intervalMs: 10,
      bus: { publish: (value) => (sent.push(value.id), Promise.resolve()) },
    });
    relay.start();
    // Wait until it has published (up to 5 s): slow machines need longer than fast ones.
    for (let i = 0; i < 100 && sent.length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await relay.stop();
    expect(sent).toHaveLength(1);

    const broken = new OutboxRelay({
      pool,
      table: 'no_such_table',
      source: 'identity',
      logger: silentLogger(),
      intervalMs: 10,
      bus: { publish: () => Promise.resolve() },
    });
    await expect(broken.publishBatch()).rejects.toThrow();
    broken.start();
    await new Promise((resolve) => setTimeout(resolve, 30));
    await broken.stop();
  });

  it('refuses unsafe table names', () => {
    expect(
      () =>
        new OutboxRelay({
          pool,
          table: 'x; drop table users',
          source: 'identity',
          logger: silentLogger(),
          bus: { publish: () => Promise.resolve() },
        }),
    ).toThrow('Invalid outbox table name');
  });
});
