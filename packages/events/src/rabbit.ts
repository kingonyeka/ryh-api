import { connect as amqpConnect, type ConfirmChannel, type ConsumeMessage } from 'amqplib';
import type { Logger } from '@ryh/logger';
import { parseEnvelope, type EventEnvelope } from './envelope';

/** One topic exchange for every service's events; the routing key is the event type. */
export const EVENTS_EXCHANGE = 'ryh.events';

/** How long a failed message waits before it is tried again. */
export const RETRY_DELAY_MS = 30_000;
export const MAX_ATTEMPTS = 5;

export type EventHandler = (event: EventEnvelope) => Promise<void>;

export interface SubscribeOptions {
  /** The service's own queue, e.g. "comms.events". */
  queue: string;
  /** Event types (or patterns like "consultation.#") to receive. */
  eventTypes: readonly string[];
  handler: EventHandler;
  /** Messages handled at the same time. */
  prefetch?: number;
}

export interface EventBus {
  /** Publishes and waits until RabbitMQ has stored the message. */
  publish(event: EventEnvelope): Promise<void>;
  /**
   * Consumes a queue. A handler that throws is retried after 30 seconds, up to 5 times; then
   * the message goes to "<queue>.dead" to be looked at. Messages that aren't valid events go
   * there straight away.
   */
  subscribe(options: SubscribeOptions): Promise<void>;
  close(): Promise<void>;
}

/** The part of amqplib's connection this module uses (tests pass a fake). */
export interface AmqpConnection {
  createConfirmChannel(): Promise<ConfirmChannel>;
  close(): Promise<void>;
  on(event: 'error' | 'close', listener: (err?: Error) => void): unknown;
}

export interface EventBusOptions {
  /** amqp://user:password@host:5672 */
  url: string;
  logger: Logger;
  connectFn?: (url: string) => Promise<AmqpConnection>;
}

const attemptsOf = (message: ConsumeMessage): number => {
  const value: unknown = message.properties.headers?.['x-attempts'];
  return typeof value === 'number' ? value : 0;
};

/** Connects to RabbitMQ and declares the shared exchange. */
export async function connectEventBus({
  url,
  logger,
  connectFn = (target) => amqpConnect(target),
}: EventBusOptions): Promise<EventBus> {
  const connection = await connectFn(url);
  // If RabbitMQ goes away, stop: the platform restarts the service and it reconnects cleanly.
  connection.on('error', (err) => logger.error({ err }, 'RabbitMQ connection error'));
  connection.on('close', () => logger.warn('RabbitMQ connection closed'));

  const channel = await connection.createConfirmChannel();
  await channel.assertExchange(EVENTS_EXCHANGE, 'topic', { durable: true });

  return {
    async publish(event) {
      channel.publish(EVENTS_EXCHANGE, event.type, Buffer.from(JSON.stringify(event)), {
        persistent: true,
        contentType: 'application/json',
        messageId: event.id,
        type: event.type,
        timestamp: Math.floor(Date.parse(event.occurredAt) / 1000),
      });
      await channel.waitForConfirms();
    },

    async subscribe({ queue, eventTypes, handler, prefetch = 10 }) {
      const retryQueue = `${queue}.retry`;
      const deadQueue = `${queue}.dead`;
      await channel.assertQueue(queue, { durable: true });
      // Messages wait here, then expire back into the main queue: a delayed retry.
      await channel.assertQueue(retryQueue, {
        durable: true,
        arguments: {
          'x-message-ttl': RETRY_DELAY_MS,
          'x-dead-letter-exchange': '',
          'x-dead-letter-routing-key': queue,
        },
      });
      await channel.assertQueue(deadQueue, { durable: true });
      for (const type of eventTypes) await channel.bindQueue(queue, EVENTS_EXCHANGE, type);
      await channel.prefetch(prefetch);

      await channel.consume(queue, (message) => {
        if (!message) return;
        void handleMessage(message);
      });

      async function handleMessage(message: ConsumeMessage) {
        let event: EventEnvelope;
        try {
          event = parseEnvelope(message.content);
        } catch (err) {
          logger.error({ err, queue }, 'Unreadable message moved to the dead-letter queue');
          channel.sendToQueue(deadQueue, message.content, message.properties);
          channel.ack(message);
          return;
        }

        try {
          await handler(event);
        } catch (err) {
          const attempts = attemptsOf(message) + 1;
          const target = attempts >= MAX_ATTEMPTS ? deadQueue : retryQueue;
          logger.error(
            { err, eventId: event.id, type: event.type, attempts },
            target === deadQueue
              ? 'Event failed; moved to the dead-letter queue'
              : 'Event failed; will retry',
          );
          channel.sendToQueue(target, message.content, {
            ...message.properties,
            headers: { ...message.properties.headers, 'x-attempts': attempts },
          });
        }
        channel.ack(message);
      }
    },

    async close() {
      await channel.close();
      await connection.close();
    },
  };
}
