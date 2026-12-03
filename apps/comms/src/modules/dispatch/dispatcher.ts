import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Logger } from '@ryh/logger';
import type { ChannelSenders } from '../../channels/create-channels';
import { ProviderError } from '../../channels/channels';
import { deliveries, type CommsSchema, type Delivery } from '../../db/schema';

export const MAX_DELIVERY_ATTEMPTS = 5;
/** A claimed message is hidden this long, so a crash mid-send doesn't lose it. */
const LEASE_MS = 5 * 60_000;
/** 30 s, 1 min, 2 min, 4 min between tries. */
export const retryDelayMs = (attempt: number) => 30_000 * 2 ** (attempt - 1);

/**
 * Sends waiting emails and texts. Several instances can run it: each claims a batch with
 * SKIP LOCKED and a lease. Failures are retried with growing delays, then marked failed.
 * The message content (codes, links) is cleared once it is sent or given up on.
 */
export class Dispatcher {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<number> | undefined;

  constructor(
    private readonly db: NodePgDatabase<CommsSchema>,
    private readonly senders: ChannelSenders,
    private readonly logger: Logger,
    private readonly options: { batchSize?: number; intervalMs?: number } = {},
  ) {}

  /** Sends one batch of due messages. Returns how many were attempted. */
  async dispatchBatch(): Promise<number> {
    const batch = await this.claim();
    for (const delivery of batch) await this.send(delivery);
    return batch.length;
  }

  start(): void {
    const intervalMs = this.options.intervalMs ?? 1000;
    const tick = async () => {
      try {
        this.running = this.dispatchBatch();
        const count = await this.running;
        this.timer = setTimeout(() => void tick(), count > 0 ? 0 : intervalMs);
      } catch (err) {
        this.logger.error({ err }, 'Dispatcher failed; retrying');
        this.timer = setTimeout(() => void tick(), intervalMs * 5);
      }
    };
    this.timer = setTimeout(() => void tick(), 0);
  }

  async stop(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.running?.catch(() => undefined);
  }

  private claim(): Promise<Delivery[]> {
    return this.db.transaction(async (tx) => {
      const due = await tx
        .select({ id: deliveries.id })
        .from(deliveries)
        // The database's clock, not this server's: rows get their default send time from the
        // database, and the two clocks can differ by a little (CI runs them on separate machines).
        .where(and(eq(deliveries.status, 'pending'), lte(deliveries.sendAfter, sql`now()`)))
        .orderBy(asc(deliveries.sendAfter))
        .limit(this.options.batchSize ?? 20)
        .for('update', { skipLocked: true });
      if (due.length === 0) return [];
      return tx
        .update(deliveries)
        .set({
          attempts: sql`${deliveries.attempts} + 1`,
          sendAfter: new Date(Date.now() + LEASE_MS),
        })
        .where(
          inArray(
            deliveries.id,
            due.map((row) => row.id),
          ),
        )
        .returning();
    });
  }

  private async send(delivery: Delivery) {
    const { content } = delivery;
    try {
      if (!content) throw new ProviderError('Nothing to send', false);
      const result =
        content.kind === 'email'
          ? await this.senders.email.send({
              to: delivery.destination,
              subject: content.subject,
              html: content.html,
              text: content.text,
              attachments: content.attachments,
            })
          : await this.senders.sms.send({ to: delivery.destination, body: content.body });

      await this.db
        .update(deliveries)
        .set({
          status: 'sent',
          sentAt: new Date(),
          content: null,
          lastError: null,
          providerMessageId: result.providerMessageId ?? null,
        })
        .where(eq(deliveries.id, delivery.id));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const retryable = !(err instanceof ProviderError) || err.retryable;
      const giveUp = !retryable || delivery.attempts >= MAX_DELIVERY_ATTEMPTS;
      this.logger.warn(
        { deliveryId: delivery.id, channel: delivery.channel, attempts: delivery.attempts, err },
        giveUp ? 'Message failed; giving up' : 'Message failed; will retry',
      );
      await this.db
        .update(deliveries)
        .set(
          giveUp
            ? { status: 'failed', content: null, lastError: message.slice(0, 1000) }
            : {
                lastError: message.slice(0, 1000),
                sendAfter: new Date(Date.now() + retryDelayMs(delivery.attempts)),
              },
        )
        .where(eq(deliveries.id, delivery.id));
    }
  }
}
