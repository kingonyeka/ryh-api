import { metrics, type BatchObservableResult, type Observable } from '@opentelemetry/api';
import type { Pool } from 'pg';
import type { Logger } from '@ryh/logger';
import type { EventEnvelope } from './envelope';
import type { EventBus } from './rabbit';
import { splitTraceContext, tracerName } from './telemetry';

export interface OutboxRelayOptions {
  /** The service's database pool (Database.pool from @ryh/db). */
  pool: Pick<Pool, 'connect' | 'query'>;
  bus: Pick<EventBus, 'publish'>;
  logger: Logger;
  /** Shown as `source` on every event, e.g. "identity". */
  source: string;
  /** Every service names it outbox_messages; tests may use another table. */
  table?: string;
  batchSize?: number;
  intervalMs?: number;
  /** Called after a batch with at least one event was published (e.g. to wake the consumers). */
  onPublished?: (count: number) => void;
  /** Called for each event once RabbitMQ has it (e.g. product analytics). Must not throw. */
  onEvent?: (event: EventEnvelope) => void;
}

interface OutboxRow {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  created_at: Date;
}

/**
 * Publishes the service's saved events (the transactional outbox) to RabbitMQ.
 * Rows are locked with SKIP LOCKED, so several instances can run it without sending twice.
 * A row is marked published only after RabbitMQ confirmed it, so nothing is lost; if the
 * process dies in between, the row is sent again (consumers ignore repeats by event ID).
 */
export class OutboxRelay {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<number> | undefined;
  private stopped = false;
  private readonly table: string;

  constructor(private readonly options: OutboxRelayOptions) {
    const table = options.table ?? 'outbox_messages';
    if (!/^[a-z_][a-z0-9_.]*$/.test(table)) throw new Error(`Invalid outbox table name: ${table}`);
    this.table = table;
  }

  /** Publishes one batch. Returns how many events were published. */
  async publishBatch(): Promise<number> {
    const { pool, bus, source, batchSize = 50 } = this.options;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<OutboxRow>(
        `SELECT id, type, payload, created_at FROM ${this.table}
         WHERE published_at IS NULL
         ORDER BY created_at
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        [batchSize],
      );

      let published = 0;
      for (const row of rows) {
        try {
          // The trace saved with the payload (withTraceContext) travels on the envelope.
          const { payload, trace } = splitTraceContext(row.payload);
          const event: EventEnvelope = {
            id: row.id,
            type: row.type,
            source,
            occurredAt: row.created_at.toISOString(),
            payload,
            ...(trace ? { trace } : {}),
          };
          await bus.publish(event);
          await client.query(`UPDATE ${this.table} SET published_at = now() WHERE id = $1`, [
            row.id,
          ]);
          published += 1;
          try {
            this.options.onEvent?.(event);
          } catch (err) {
            this.options.logger.warn({ err, eventId: row.id }, 'onEvent failed');
          }
        } catch (err) {
          this.options.logger.error({ err, eventId: row.id }, 'Could not publish an outbox event');
          await client.query(
            `UPDATE ${this.table} SET publish_attempts = publish_attempts + 1 WHERE id = $1`,
            [row.id],
          );
          break; // keep the order: try the rest next time
        }
      }
      await client.query('COMMIT');
      if (published > 0) this.options.onPublished?.(published);
      return published;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Backlog metrics, read when metrics are sent: events not yet published, and how long the
   * oldest has waited. A growing backlog means RabbitMQ can't be reached.
   */
  private readonly pending: Observable[] = [];
  private readonly observeBacklog = async (result: BatchObservableResult) => {
    const [pending, oldest] = this.pending;
    try {
      const { rows } = await this.options.pool.query<{ pending: string; oldest: number | null }>(
        `SELECT count(*) AS pending,
                extract(epoch FROM now() - min(created_at))::float8 AS oldest
         FROM ${this.table} WHERE published_at IS NULL`,
      );
      const attributes = { source: this.options.source };
      result.observe(pending!, Number(rows[0]?.pending ?? 0), attributes);
      result.observe(oldest!, Math.max(0, rows[0]?.oldest ?? 0), attributes);
    } catch (err) {
      this.options.logger.warn({ err }, 'Could not read the outbox backlog');
    }
  };

  private watchBacklog(): void {
    const meter = metrics.getMeter(tracerName);
    this.pending.push(
      meter.createObservableGauge('ryh.outbox.pending', {
        description: 'Saved events not yet published to RabbitMQ',
        unit: '{event}',
      }),
      meter.createObservableGauge('ryh.outbox.oldest_age', {
        description: 'How long the oldest unpublished event has waited',
        unit: 's',
      }),
    );
    meter.addBatchObservableCallback(this.observeBacklog, this.pending);
  }

  /** Publishes every second (by default) until stop() is called. */
  start(): void {
    const { intervalMs = 1000, logger } = this.options;
    this.stopped = false;
    this.watchBacklog();
    const tick = async () => {
      try {
        this.running = this.publishBatch();
        const count = await this.running;
        if (this.stopped) return; // stop() was called while this batch ran
        // A full batch probably means more are waiting: go again straight away.
        this.timer = setTimeout(
          () => void tick(),
          count >= (this.options.batchSize ?? 50) ? 0 : intervalMs,
        );
      } catch (err) {
        if (this.stopped) return;
        logger.error({ err }, 'Outbox relay failed; retrying');
        this.timer = setTimeout(() => void tick(), intervalMs * 5);
      }
    };
    this.timer = setTimeout(() => void tick(), 0);
  }

  /** Stops after the batch in progress. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.pending.length > 0) {
      metrics.getMeter(tracerName).removeBatchObservableCallback(this.observeBacklog, this.pending);
      this.pending.length = 0;
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.running?.catch(() => undefined);
  }
}
