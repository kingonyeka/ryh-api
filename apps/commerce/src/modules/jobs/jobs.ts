import { and, eq, gt, inArray, isNotNull, isNull, lt, lte } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Logger } from '@ryh/logger';
import {
  idempotencyKeys,
  installments,
  orderLines,
  orders,
  type CommerceSchema,
} from '../../db/schema';
import { CommerceEvents } from '../../shared/events';
import { IDEMPOTENCY_TTL_MS } from '../../shared/idempotency';
import { addDays } from '../../shared/money';
import { enqueueEvent } from '../../shared/outbox';
import { orderEventPayload } from '../orders/order-view';
import type { PaymentProcessor } from '../payments/payment-processor';
import type { PaymentSyncService } from '../payments/payment-sync.service';
import type { CreditService } from '../credits/credit.service';

export interface JobSettings {
  intervalMs: number;
  reminderDays: number;
  graceDays: number;
}

/**
 * Background work, every minute: release expired checkouts, catch payments whose webhook never
 * came, remind members before an installment is due, mark late installments overdue, and
 * forget old idempotency keys. Every step is a conditional update, so two instances running
 * at once (or a restart halfway) never do anything twice.
 */
export class CommerceJobs {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;

  constructor(
    private readonly db: NodePgDatabase<CommerceSchema>,
    private readonly sync: PaymentSyncService,
    private readonly processor: PaymentProcessor,
    private readonly logger: Logger,
    private readonly settings: JobSettings,
    private readonly credits?: CreditService,
  ) {}

  start() {
    this.timer = setInterval(() => {
      this.running ??= this.runOnce()
        .catch((err: unknown) => this.logger.error({ err }, 'Commerce jobs failed'))
        .finally(() => (this.running = undefined));
    }, this.settings.intervalMs);
    this.timer.unref();
  }

  async stop() {
    clearInterval(this.timer);
    await this.running;
  }

  async runOnce(now = new Date()) {
    const expired = await this.sync.expireOverdueCheckouts();
    const reconciled = await this.sync.reconcileStale();
    const reminded = await this.sendReminders(now);
    const overdue = await this.markOverdue(now);
    const creditsExpired = (await this.credits?.expireOld()) ?? 0;
    await this.db
      .delete(idempotencyKeys)
      .where(lt(idempotencyKeys.createdAt, new Date(now.getTime() - IDEMPOTENCY_TTL_MS)));
    if (expired + reconciled + reminded + overdue + creditsExpired > 0) {
      this.logger.info(
        { expired, reconciled, reminded, overdue, creditsExpired },
        'Commerce jobs ran',
      );
    }
    return { expired, reconciled, reminded, overdue };
  }

  /** "Your next installment is due in 3 days." Once per installment. */
  async sendReminders(now = new Date()) {
    const due = await this.db
      .select({ part: installments, order: orders })
      .from(installments)
      .innerJoin(orders, eq(installments.orderId, orders.id))
      .where(
        and(
          eq(installments.status, 'pending'),
          isNull(installments.reminderSentAt),
          isNotNull(installments.dueAt),
          gt(installments.dueAt, now),
          lte(installments.dueAt, addDays(now, this.settings.reminderDays)),
          inArray(orders.status, ['active', 'overdue']),
        ),
      )
      .limit(100);
    let sent = 0;
    for (const { part, order } of due) {
      await this.db.transaction(async (tx) => {
        const [claimed] = await tx
          .update(installments)
          .set({ reminderSentAt: now })
          .where(and(eq(installments.id, part.id), isNull(installments.reminderSentAt)))
          .returning();
        if (!claimed) return;
        const lines = await tx.select().from(orderLines).where(eq(orderLines.orderId, order.id));
        await enqueueEvent(tx, CommerceEvents.installmentDue, {
          ...orderEventPayload(order, lines),
          installmentNumber: claimed.number,
          amount: claimed.amount,
          dueAt: claimed.dueAt?.toISOString() ?? null,
        });
        sent += 1;
      });
    }
    return sent;
  }

  /** Installments unpaid `graceDays` after their due date become overdue. */
  async markOverdue(now = new Date()) {
    const late = await this.db
      .select()
      .from(installments)
      .where(
        and(
          eq(installments.status, 'pending'),
          isNotNull(installments.dueAt),
          lt(installments.dueAt, addDays(now, -this.settings.graceDays)),
          // The first installment is the checkout itself; it expires instead.
          gt(installments.number, 1),
        ),
      )
      .limit(100);
    let marked = 0;
    for (const part of late) if (await this.processor.markOverdue(part)) marked += 1;
    return marked;
  }
}
