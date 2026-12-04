import type { GetMessage } from 'amqplib';
import { LAST_ERROR_HEADER, queueNames } from './rabbit';

/**
 * Looking after the dead-letter queues: events a service gave up on after 5 tries (or that
 * weren't valid events). Fix the cause first (a bug, a missing setting, a provider outage), then
 * replay them; discard only what can never succeed.
 */

/** The part of an amqplib channel these tools use (tests pass a fake). */
export interface DeadLetterChannel {
  checkQueue(queue: string): Promise<{ messageCount: number }>;
  get(queue: string, options?: { noAck?: boolean }): Promise<GetMessage | false>;
  sendToQueue(queue: string, content: Buffer, options?: Record<string, unknown>): boolean;
  waitForConfirms(): Promise<void>;
  ack(message: GetMessage): void;
  /** Puts every message taken and not acknowledged back on its queue. */
  recover(): Promise<unknown>;
}

export interface DeadLetter {
  /** The event ID (or RabbitMQ's message ID for messages that aren't events). */
  id: string | null;
  type: string | null;
  attempts: number;
  /** Why it last failed. */
  lastError: string | null;
  /** When the event happened (ISO), if known. */
  occurredAt: string | null;
}

export interface DeadLetterSummary {
  queue: string;
  waiting: number;
  messages: DeadLetter[];
}

function describe(message: GetMessage): DeadLetter {
  const headers = (message.properties.headers ?? {}) as Record<string, unknown>;
  const text = (value: unknown) =>
    typeof value === 'string' ? value : Buffer.isBuffer(value) ? value.toString('utf8') : null;
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(message.content.toString('utf8')) as Record<string, unknown>;
  } catch {
    // Not JSON: an unreadable message.
  }
  const messageId = text(message.properties.messageId);
  return {
    id: text(body.id) ?? messageId,
    type: text(body.type) ?? text(message.properties.type),
    attempts: typeof headers['x-attempts'] === 'number' ? headers['x-attempts'] : 0,
    lastError: text(headers[LAST_ERROR_HEADER]),
    occurredAt: text(body.occurredAt),
  };
}

/**
 * Takes each dead letter once and decides what to do with it. Messages the decision skips are
 * put back unchanged, in their order.
 */
async function sweep(
  channel: DeadLetterChannel,
  queue: string,
  decide: (letter: DeadLetter, message: GetMessage) => Promise<boolean>,
): Promise<number> {
  const { dead } = queueNames(queue);
  const { messageCount } = await channel.checkQueue(dead);
  let handled = 0;
  try {
    for (let index = 0; index < messageCount; index += 1) {
      const message = await channel.get(dead, { noAck: false });
      if (!message) break;
      if (await decide(describe(message), message)) {
        channel.ack(message);
        handled += 1;
      }
    }
  } finally {
    await channel.recover();
  }
  return handled;
}

/** Lists the dead letters of a service's queue, e.g. "comms.events" (nothing is removed). */
export async function listDeadLetters(
  channel: DeadLetterChannel,
  queue: string,
  limit = 50,
): Promise<DeadLetterSummary> {
  const messages: DeadLetter[] = [];
  const { messageCount } = await channel.checkQueue(queueNames(queue).dead);
  if (limit === 0 || messageCount === 0) {
    return { queue: queueNames(queue).dead, waiting: messageCount, messages };
  }
  await sweep(channel, queue, (letter) => {
    if (messages.length < limit) messages.push(letter);
    return Promise.resolve(false);
  });
  return { queue: queueNames(queue).dead, waiting: messageCount, messages };
}

/**
 * Sends dead letters back to the service's queue for another 5 tries: all of them, or only
 * those with the given event IDs. Returns how many were replayed.
 */
export async function replayDeadLetters(
  channel: DeadLetterChannel,
  queue: string,
  ids?: readonly string[],
): Promise<number> {
  return sweep(channel, queue, async (letter, message) => {
    if (ids && !(letter.id && ids.includes(letter.id))) return false;
    const headers = { ...(message.properties.headers ?? {}) } as Record<string, unknown>;
    delete headers['x-attempts'];
    headers['x-replayed-at'] = new Date().toISOString();
    channel.sendToQueue(queue, message.content, { ...message.properties, headers });
    // Only remove the dead letter once RabbitMQ has the copy.
    await channel.waitForConfirms();
    return true;
  });
}

/** Deletes the dead letters with the given IDs for good. Returns how many were removed. */
export async function discardDeadLetters(
  channel: DeadLetterChannel,
  queue: string,
  ids: readonly string[],
): Promise<number> {
  if (ids.length === 0) return 0;
  return sweep(channel, queue, (letter) =>
    Promise.resolve(Boolean(letter.id && ids.includes(letter.id))),
  );
}
