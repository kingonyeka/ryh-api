import {
  context,
  metrics,
  propagation,
  SpanKind,
  SpanStatusCode,
  trace,
  type Attributes,
  type ObservableResult,
} from '@opentelemetry/api';
import { connect as amqpConnect, type ConfirmChannel, type ConsumeMessage } from 'amqplib';
import type { Logger } from '@ryh/logger';
import { parseEnvelope, type EventEnvelope } from './envelope';
import { eventInstruments, extractTraceContext, tracerName, type EventOutcome } from './telemetry';

/** One topic exchange for every service's events; the routing key is the event type. */
export const EVENTS_EXCHANGE = 'ryh.events';

/** How long a failed message waits before it is tried again. */
export const RETRY_DELAY_MS = 30_000;
export const MAX_ATTEMPTS = 5;

/** Header with why a message last failed (kept on retried and dead-lettered messages). */
export const LAST_ERROR_HEADER = 'x-last-error';

/** The three queues behind every subscription. */
export const queueNames = (queue: string) => ({
  main: queue,
  retry: `${queue}.retry`,
  dead: `${queue}.dead`,
});

const errorText = (err: unknown) =>
  (err instanceof Error ? `${err.name}: ${err.message}` : String(err)).slice(0, 300);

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

  const tracer = trace.getTracer(tracerName);

  // Queue sizes, sent with the other metrics (about once a minute): the dead-letter queue
  // should stay at 0, and a growing main queue means a consumer is down or too slow.
  const watched: { name: string; role: 'main' | 'retry' | 'dead' }[] = [];
  const queueGauge = metrics.getMeter(tracerName).createObservableGauge('ryh.queue.messages', {
    description: 'Messages waiting in each RabbitMQ queue (main, retry and dead-letter)',
    unit: '{message}',
  });
  const observeQueues = async (result: ObservableResult) => {
    for (const { name, role } of watched) {
      try {
        const { messageCount, consumerCount } = await channel.checkQueue(name);
        result.observe(messageCount, { queue: name, role, consumers: consumerCount > 0 });
      } catch (err) {
        logger.warn({ err, queue: name }, 'Could not read the queue size');
      }
    }
  };
  queueGauge.addCallback(observeQueues);

  return {
    async publish(event) {
      const parent = event.trace ? extractTraceContext(undefined, event.trace) : context.active();
      const span = tracer.startSpan(
        `publish ${event.type}`,
        {
          kind: SpanKind.PRODUCER,
          attributes: {
            'messaging.system': 'rabbitmq',
            'messaging.operation.type': 'send',
            'messaging.destination.name': EVENTS_EXCHANGE,
            'messaging.rabbitmq.destination.routing_key': event.type,
            'messaging.message.id': event.id,
          },
        },
        parent,
      );
      // The consumer continues this trace from the message headers.
      const headers: Record<string, string> = {};
      propagation.inject(trace.setSpan(parent, span), headers);
      try {
        channel.publish(EVENTS_EXCHANGE, event.type, Buffer.from(JSON.stringify(event)), {
          persistent: true,
          contentType: 'application/json',
          messageId: event.id,
          type: event.type,
          timestamp: Math.floor(Date.parse(event.occurredAt) / 1000),
          headers,
        });
        await channel.waitForConfirms();
        eventInstruments().published.add(1, { 'event.type': event.type });
      } catch (err) {
        span.recordException(err as Error);
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw err;
      } finally {
        span.end();
      }
    },

    async subscribe({ queue, eventTypes, handler, prefetch = 10 }) {
      const { retry: retryQueue, dead: deadQueue } = queueNames(queue);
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
      watched.push(
        { name: queue, role: 'main' },
        { name: retryQueue, role: 'retry' },
        { name: deadQueue, role: 'dead' },
      );

      await channel.consume(queue, (message) => {
        if (!message) return;
        void handleMessage(message);
      });

      async function handleMessage(message: ConsumeMessage) {
        const started = performance.now();
        const record = (outcome: EventOutcome, attributes: Attributes) => {
          const { processed, duration } = eventInstruments();
          processed.add(1, { ...attributes, outcome });
          duration.record((performance.now() - started) / 1000, attributes);
        };

        let event: EventEnvelope;
        try {
          event = parseEnvelope(message.content);
        } catch (err) {
          logger.error({ err, queue }, 'Unreadable message moved to the dead-letter queue');
          channel.sendToQueue(deadQueue, message.content, {
            ...message.properties,
            headers: { ...message.properties.headers, [LAST_ERROR_HEADER]: errorText(err) },
          });
          channel.ack(message);
          record('unreadable', { queue, 'event.type': 'unreadable' });
          return;
        }

        const attributes = { queue, 'event.type': event.type };
        const attempts = attemptsOf(message) + 1;
        const parent = extractTraceContext(message.properties.headers, event.trace);
        await tracer.startActiveSpan(
          `process ${event.type}`,
          {
            kind: SpanKind.CONSUMER,
            attributes: {
              'messaging.system': 'rabbitmq',
              'messaging.operation.type': 'process',
              'messaging.destination.name': queue,
              'messaging.message.id': event.id,
              'messaging.rabbitmq.message.attempt': attempts,
              'event.source': event.source,
            },
          },
          parent,
          async (span) => {
            try {
              await handler(event);
              record('ok', attributes);
            } catch (err) {
              const target = attempts >= MAX_ATTEMPTS ? deadQueue : retryQueue;
              span.recordException(err as Error);
              span.setStatus({ code: SpanStatusCode.ERROR });
              // Retries are expected now and then (warn); a dead-lettered event needs a person.
              const fields = { err, eventId: event.id, type: event.type, queue, attempts };
              if (target === deadQueue) {
                logger.error(fields, 'Event failed; moved to the dead-letter queue');
              } else {
                logger.warn(fields, 'Event failed; will retry');
              }
              channel.sendToQueue(target, message.content, {
                ...message.properties,
                headers: {
                  ...message.properties.headers,
                  'x-attempts': attempts,
                  [LAST_ERROR_HEADER]: errorText(err),
                },
              });
              record(target === deadQueue ? 'dead' : 'retry', attributes);
            } finally {
              span.end();
            }
          },
        );
        channel.ack(message);
      }
    },

    async close() {
      queueGauge.removeCallback(observeQueues);
      await channel.close();
      await connection.close();
    },
  };
}
