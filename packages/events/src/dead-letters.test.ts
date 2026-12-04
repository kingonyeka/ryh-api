import type { GetMessage } from 'amqplib';
import { runDeadLetterCli, SERVICE_QUEUES, USAGE } from './dead-letters-cli';
import {
  discardDeadLetters,
  listDeadLetters,
  replayDeadLetters,
  type DeadLetterChannel,
} from './dead-letters';

interface Stored {
  content: Buffer;
  properties: { messageId?: string; type?: string; headers?: Record<string, unknown> };
}

/** A RabbitMQ stand-in with real queues: get, ack and recover behave like the broker. */
function fakeBroker(initial: Record<string, Stored[]>) {
  const queues = new Map(Object.entries(initial).map(([name, list]) => [name, [...list]]));
  const taken = new Map<number, { queue: string; message: Stored }>();
  let tag = 0;
  const channel: DeadLetterChannel = {
    checkQueue: (queue) => Promise.resolve({ messageCount: queues.get(queue)?.length ?? 0 }),
    get: (queue) => {
      const message = queues.get(queue)?.shift();
      if (!message) return Promise.resolve(false);
      tag += 1;
      taken.set(tag, { queue, message });
      return Promise.resolve({ ...message, fields: { deliveryTag: tag } } as unknown as GetMessage);
    },
    sendToQueue: (queue, content, options) => {
      const list = queues.get(queue) ?? [];
      list.push({ content, properties: options as Stored['properties'] });
      queues.set(queue, list);
      return true;
    },
    waitForConfirms: () => Promise.resolve(),
    ack: (message) => {
      taken.delete(message.fields.deliveryTag);
    },
    recover: () => {
      // Unacknowledged messages go back, in their original order.
      const back = [...taken.values()];
      taken.clear();
      for (const { queue, message } of back.reverse()) queues.get(queue)!.unshift(message);
      return Promise.resolve({});
    },
  };
  return { channel, queues };
}

const deadEvent = (id: string, type: string, attempts: number, lastError?: string): Stored => ({
  content: Buffer.from(
    JSON.stringify({ id, type, source: 's', occurredAt: '2026-12-04T09:00:00.000Z', payload: {} }),
  ),
  properties: {
    messageId: id,
    type,
    headers: {
      'x-attempts': attempts,
      ...(lastError ? { 'x-last-error': Buffer.from(lastError) } : {}),
    },
  },
});

const unreadable: Stored = {
  content: Buffer.from('not json'),
  properties: { messageId: 'raw-1', headers: { 'x-last-error': 'SyntaxError: bad' } },
};

const broker = () =>
  fakeBroker({
    'comms.events': [],
    'comms.events.dead': [
      deadEvent('e1', 'commerce.order.paid.v1', 5, 'Error: Resend 503'),
      unreadable,
      deadEvent('e2', 'identity.user.registered.v1', 5),
    ],
  });

describe('dead letters', () => {
  it('lists them without removing anything', async () => {
    const { channel, queues } = broker();
    const summary = await listDeadLetters(channel, 'comms.events');
    expect(summary).toEqual({
      queue: 'comms.events.dead',
      waiting: 3,
      messages: [
        {
          id: 'e1',
          type: 'commerce.order.paid.v1',
          attempts: 5,
          lastError: 'Error: Resend 503',
          occurredAt: '2026-12-04T09:00:00.000Z',
        },
        { id: 'raw-1', type: null, attempts: 0, lastError: 'SyntaxError: bad', occurredAt: null },
        {
          id: 'e2',
          type: 'identity.user.registered.v1',
          attempts: 5,
          lastError: null,
          occurredAt: '2026-12-04T09:00:00.000Z',
        },
      ],
    });
    expect(queues.get('comms.events.dead')).toHaveLength(3);
    expect((await listDeadLetters(channel, 'comms.events', 1)).messages).toHaveLength(1);
    expect(await listDeadLetters(channel, 'comms.events', 0)).toEqual({
      queue: 'comms.events.dead',
      waiting: 3,
      messages: [],
    });
    expect(await listDeadLetters(channel, 'video.events')).toEqual({
      queue: 'video.events.dead',
      waiting: 0,
      messages: [],
    });
  });

  it('replays chosen events for another 5 tries, keeping the rest in order', async () => {
    const { channel, queues } = broker();
    expect(await replayDeadLetters(channel, 'comms.events', ['e2'])).toBe(1);
    const replayed = queues.get('comms.events')![0]!;
    expect(JSON.parse(replayed.content.toString())).toMatchObject({ id: 'e2' });
    expect(replayed.properties.headers).not.toHaveProperty('x-attempts');
    expect(replayed.properties.headers).toHaveProperty('x-replayed-at');
    expect(queues.get('comms.events.dead')!.map((m) => m.properties.messageId)).toEqual([
      'e1',
      'raw-1',
    ]);

    expect(await replayDeadLetters(channel, 'comms.events')).toBe(2);
    expect(queues.get('comms.events.dead')).toEqual([]);
  });

  it('discards only the events named', async () => {
    const { channel, queues } = broker();
    expect(await discardDeadLetters(channel, 'comms.events', [])).toBe(0);
    expect(await discardDeadLetters(channel, 'comms.events', ['raw-1', 'nope'])).toBe(1);
    expect(queues.get('comms.events.dead')!.map((m) => m.properties.messageId)).toEqual([
      'e1',
      'e2',
    ]);
  });

  it('puts messages back even when something fails half way', async () => {
    const { channel, queues } = broker();
    channel.waitForConfirms = () => Promise.reject(new Error('channel closed'));
    await expect(replayDeadLetters(channel, 'comms.events')).rejects.toThrow('channel closed');
    expect(queues.get('comms.events.dead')).toHaveLength(3);
  });
});

describe('pnpm events:dead', () => {
  const run = async (args: string[], setup = broker()) => {
    const lines: string[] = [];
    const close = jest.fn(() => Promise.resolve());
    const code = await runDeadLetterCli(args, {
      out: (line) => lines.push(line),
      channel: () => Promise.resolve({ channel: setup.channel, close }),
    });
    return { code, lines, close, queues: setup.queues };
  };

  it('explains itself', async () => {
    expect(await run([])).toMatchObject({ code: 0, lines: [USAGE] });
    expect(await run(['dance'])).toMatchObject({ code: 1, lines: [USAGE] });
    expect((await run(['list', 'mail.events'])).lines[0]).toContain('Unknown queue');
    expect((await run(['replay'])).lines[0]).toContain('Say which queue');
    expect((await run(['discard', 'comms.events'])).lines[0]).toContain('Say which events');
  });

  it('shows every queue, then one queue in detail', async () => {
    const all = await run(['list']);
    expect(all.code).toBe(0);
    expect(all.lines).toHaveLength(SERVICE_QUEUES.length);
    expect(all.lines.find((line) => line.startsWith('comms.events.dead'))).toMatch(/3$/);
    expect(all.close).toHaveBeenCalled();

    const one = await run(['list', 'comms.events']);
    expect(one.lines).toEqual([
      'comms.events.dead: 3 waiting',
      'e1  commerce.order.paid.v1  attempts 5  2026-12-04T09:00:00.000Z  — Error: Resend 503',
      'raw-1  (not an event)  attempts 0  — SyntaxError: bad',
      'e2  identity.user.registered.v1  attempts 5  2026-12-04T09:00:00.000Z',
    ]);
  });

  it('says when there are more than it shows', async () => {
    const many = fakeBroker({
      'comms.events.dead': Array.from({ length: 52 }, (_, i) => deadEvent(`e${i}`, 't', 5)),
    });
    expect((await run(['list', 'comms.events'], many)).lines.at(-1)).toBe('… and 2 more');
  });

  it('replays and discards', async () => {
    const replay = await run(['replay', 'comms.events', 'e1']);
    expect(replay.lines).toEqual(['Replayed 1 event(s) to comms.events.']);
    expect(replay.queues.get('comms.events')).toHaveLength(1);
    const all = await run(['replay', 'comms.events']);
    expect(all.lines).toEqual(['Replayed 3 event(s) to comms.events.']);
    const discard = await run(['discard', 'comms.events', 'e2']);
    expect(discard.lines).toEqual(['Discarded 1 event(s) from comms.events.dead.']);
  });
});
