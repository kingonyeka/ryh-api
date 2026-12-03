import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Logger } from '@ryh/logger';
import {
  installments,
  orderLines,
  orders,
  payments,
  refunds,
  type CommerceSchema,
  type Installment,
  type Order,
  type Payment,
  type Refund,
} from '../../db/schema';
import type { PaymentOutcome } from '../../payments/types';
import { CommerceEvents } from '../../shared/events';
import { addDays } from '../../shared/money';
import { enqueueEvent, type Db } from '../../shared/outbox';
import type { CreditService } from '../credits/credit.service';
import { orderEventPayload } from '../orders/order-view';

type Tx = Parameters<Parameters<NodePgDatabase<CommerceSchema>['transaction']>[0]>[0];

export interface ProcessorSettings {
  installmentIntervalDays: number;
}

/**
 * Turns what a provider said (webhook, or our own check) into state changes. Every step is a
 * conditional update inside one transaction, with the order row locked, so the same news
 * arriving twice (webhook + reconciliation, or a repeated webhook) changes things only once.
 */
export class PaymentProcessor {
  constructor(
    private readonly db: NodePgDatabase<CommerceSchema>,
    private readonly logger: Logger,
    private readonly settings: ProcessorSettings,
    private readonly credits?: CreditService,
  ) {}

  async apply(
    payment: Payment,
    outcome: PaymentOutcome & { providerPaymentId?: string | undefined },
  ) {
    switch (outcome.status) {
      case 'succeeded':
        return this.succeeded(payment, outcome);
      case 'failed':
        return this.failed(payment, outcome.reason);
      case 'expired':
        return this.expired(payment);
      case 'pending':
        return 'unchanged' as const;
    }
  }

  private async lockOrder(tx: Tx, orderId: string): Promise<Order> {
    const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update');
    return order!;
  }

  private async succeeded(
    payment: Payment,
    outcome: {
      providerPaymentId?: string | undefined;
      amount?: number | undefined;
      currency?: string | undefined;
    },
  ) {
    if (
      (outcome.amount !== undefined && outcome.amount !== payment.amount) ||
      (outcome.currency !== undefined && outcome.currency.toUpperCase() !== payment.currency)
    ) {
      // Never fulfil an order for a different amount than we asked. Staff must look at it.
      this.logger.error(
        { paymentId: payment.id, expected: [payment.amount, payment.currency], got: outcome },
        'Payment amount does not match: marked failed for staff review',
      );
      return this.failed(
        payment,
        `Amount mismatch: provider reported ${outcome.amount} ${outcome.currency}`,
      );
    }

    return this.db.transaction(async (tx) => {
      const order = await this.lockOrder(tx, payment.orderId);
      const now = new Date();
      // Any earlier state may turn into "succeeded": the provider is the source of truth, and
      // money taken after we expired a checkout must still be honoured.
      const [paid] = await tx
        .update(payments)
        .set({
          status: 'succeeded',
          succeededAt: now,
          failureReason: null,
          providerPaymentId: outcome.providerPaymentId ?? payment.providerPaymentId,
          receiptNumber: sql`'RYH-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('receipt_number_seq')::text, 6, '0')`,
        })
        .where(and(eq(payments.id, payment.id), ne(payments.status, 'succeeded')))
        .returning();
      if (!paid) return 'unchanged' as const;

      await tx
        .update(installments)
        .set({ status: 'paid', paidAt: now })
        .where(eq(installments.id, payment.installmentId));
      // Other open attempts for the same installment are no longer needed.
      await tx
        .update(payments)
        .set({ status: 'cancelled' })
        .where(
          and(
            eq(payments.installmentId, payment.installmentId),
            eq(payments.status, 'pending'),
            ne(payments.id, payment.id),
          ),
        );

      const partsOf = () =>
        tx
          .select()
          .from(installments)
          .where(eq(installments.orderId, order.id))
          .orderBy(asc(installments.number));
      const firstPayment = order.confirmedAt === null;
      if (firstPayment) {
        // The schedule starts now: installment 2 in 30 days, 3 in 60…
        for (const part of (await partsOf()).filter((p) => p.status === 'pending' && !p.dueAt)) {
          await tx
            .update(installments)
            .set({ dueAt: addDays(now, (part.number - 1) * this.settings.installmentIntervalDays) })
            .where(eq(installments.id, part.id));
        }
      }
      const parts = await partsOf();

      const remaining = parts.filter((p) => p.status !== 'paid' && p.status !== 'cancelled');
      const nextStatus: Order['status'] =
        remaining.length === 0
          ? 'paid'
          : remaining.some((p) => p.status === 'overdue')
            ? 'overdue'
            : 'active';
      const [updated] = await tx
        .update(orders)
        .set({
          status: nextStatus,
          amountPaid: order.amountPaid + paid.amount,
          ...(firstPayment ? { confirmedAt: now, cancelledAt: null, cancelReason: null } : {}),
          ...(nextStatus === 'paid' ? { paidAt: now } : {}),
        })
        .where(eq(orders.id, order.id))
        .returning();

      if (firstPayment && this.credits) {
        // Credits used on this order are spent; credits it earns (consultation fee) are given.
        await this.credits.applyFor(tx, order.id);
        await this.credits.grantFromOrder(tx, updated!);
      }

      const lines = await tx.select().from(orderLines).where(eq(orderLines.orderId, order.id));
      const event = orderEventPayload(updated!, lines);
      const part = parts.find((p) => p.id === payment.installmentId)!;
      await enqueueEvent(tx, CommerceEvents.paymentSucceeded, {
        ...event,
        paymentId: paid.id,
        amount: paid.amount,
        receiptNumber: paid.receiptNumber,
        installmentNumber: part.number,
        paidAt: now.toISOString(),
        nextDueAt: remaining.find((p) => p.status !== 'paid')?.dueAt?.toISOString() ?? null,
      });
      if (firstPayment) await enqueueEvent(tx, CommerceEvents.orderConfirmed, event);
      if (nextStatus === 'paid') await enqueueEvent(tx, CommerceEvents.orderPaid, event);
      if (order.status === 'overdue' && nextStatus !== 'overdue') {
        await enqueueEvent(tx, CommerceEvents.orderReinstated, event);
      }
      if (firstPayment && order.status === 'cancelled') {
        this.logger.warn(
          { orderId: order.id },
          'Payment arrived after the order was cancelled: reopened',
        );
      }
      return 'succeeded' as const;
    });
  }

  private async failed(payment: Payment, reason: string) {
    return this.db.transaction(async (tx) => {
      const order = await this.lockOrder(tx, payment.orderId);
      const [row] = await tx
        .update(payments)
        .set({ status: 'failed', failureReason: reason.slice(0, 500) })
        .where(and(eq(payments.id, payment.id), eq(payments.status, 'pending')))
        .returning();
      if (!row) return 'unchanged' as const;
      const lines = await tx.select().from(orderLines).where(eq(orderLines.orderId, order.id));
      await enqueueEvent(tx, CommerceEvents.paymentFailed, {
        ...orderEventPayload(order, lines),
        paymentId: row.id,
        amount: row.amount,
        reason,
      });
      return 'failed' as const;
    });
  }

  /** The checkout link ran out. If the order was never paid, it is released. */
  private async expired(payment: Payment) {
    return this.db.transaction(async (tx) => {
      const order = await this.lockOrder(tx, payment.orderId);
      const [row] = await tx
        .update(payments)
        .set({ status: 'expired' })
        .where(and(eq(payments.id, payment.id), eq(payments.status, 'pending')))
        .returning();
      if (!row) return 'unchanged' as const;
      if (order.status === 'pending_payment') {
        const open = await tx
          .select({ id: payments.id })
          .from(payments)
          .where(and(eq(payments.orderId, order.id), eq(payments.status, 'pending')));
        if (open.length === 0) await this.cancelInTx(tx, order, 'checkout_expired');
      }
      return 'expired' as const;
    });
  }

  /** Cancels an order: open payments and unpaid installments stop. Safe to call twice. */
  async cancelInTx(tx: Tx, order: Order, reason: string): Promise<Order | undefined> {
    const [updated] = await tx
      .update(orders)
      .set({ status: 'cancelled', cancelledAt: new Date(), cancelReason: reason })
      .where(
        and(eq(orders.id, order.id), ne(orders.status, 'cancelled'), ne(orders.status, 'refunded')),
      )
      .returning();
    if (!updated) return undefined;
    // Credits reserved at checkout go back to the member.
    await this.credits?.releaseFor(tx, order.id);
    await tx
      .update(payments)
      .set({ status: 'cancelled' })
      .where(and(eq(payments.orderId, order.id), eq(payments.status, 'pending')));
    await tx
      .update(installments)
      .set({ status: 'cancelled' })
      .where(
        and(
          eq(installments.orderId, order.id),
          inArray(installments.status, ['pending', 'overdue']),
        ),
      );
    const lines = await tx.select().from(orderLines).where(eq(orderLines.orderId, order.id));
    await enqueueEvent(tx, CommerceEvents.orderCancelled, {
      ...orderEventPayload(updated, lines),
      reason,
    });
    return updated;
  }

  async cancel(orderId: string, reason: string) {
    return this.db.transaction(async (tx) => {
      const order = await this.lockOrder(tx, orderId);
      return this.cancelInTx(tx, order, reason);
    });
  }

  /** A refund the provider confirmed. A full refund closes the order. */
  async refundSucceeded(refund: Refund, db: Db = this.db) {
    const run = async (tx: Tx) => {
      const order = await this.lockOrder(tx, refund.orderId);
      const [row] = await tx
        .update(refunds)
        .set({ status: 'succeeded', completedAt: new Date(), failureReason: null })
        .where(and(eq(refunds.id, refund.id), eq(refunds.status, 'pending')))
        .returning();
      if (!row) return 'unchanged' as const;
      const amountRefunded = order.amountRefunded + row.amount;
      const full = amountRefunded >= order.amountPaid;
      const [updated] = await tx
        .update(orders)
        .set({ amountRefunded, ...(full ? { status: 'refunded' as const } : {}) })
        .where(eq(orders.id, order.id))
        .returning();
      if (full && this.credits) {
        // Money back: credits used on it return; credits it earned are taken back.
        await this.credits.releaseFor(tx, order.id);
        await this.credits.revokeFromOrder(tx, order.id);
      }
      if (full) {
        await tx
          .update(installments)
          .set({ status: 'cancelled' })
          .where(
            and(
              eq(installments.orderId, order.id),
              inArray(installments.status, ['pending', 'overdue']),
            ),
          );
      }
      const lines = await tx.select().from(orderLines).where(eq(orderLines.orderId, order.id));
      const event = orderEventPayload(updated!, lines);
      await enqueueEvent(tx, CommerceEvents.refundSucceeded, {
        ...event,
        refundId: row.id,
        paymentId: row.paymentId,
        amount: row.amount,
        fullyRefunded: full,
      });
      if (full) await enqueueEvent(tx, CommerceEvents.orderRefunded, event);
      return 'succeeded' as const;
    };
    return db === this.db ? this.db.transaction(run) : run(db as Tx);
  }

  async refundFailed(refund: Refund, reason: string) {
    await this.db
      .update(refunds)
      .set({ status: 'failed', failureReason: reason.slice(0, 500), completedAt: new Date() })
      .where(and(eq(refunds.id, refund.id), eq(refunds.status, 'pending')));
    this.logger.error({ refundId: refund.id, reason }, 'Refund failed at the provider');
  }

  /** Marks installments as overdue and the order with them (background job). */
  async markOverdue(part: Installment) {
    return this.db.transaction(async (tx) => {
      const order = await this.lockOrder(tx, part.orderId);
      const [row] = await tx
        .update(installments)
        .set({ status: 'overdue', overdueAt: new Date() })
        .where(and(eq(installments.id, part.id), eq(installments.status, 'pending')))
        .returning();
      if (!row || (order.status !== 'active' && order.status !== 'overdue')) return false;
      const [updated] = await tx
        .update(orders)
        .set({ status: 'overdue' })
        .where(eq(orders.id, order.id))
        .returning();
      const lines = await tx.select().from(orderLines).where(eq(orderLines.orderId, order.id));
      await enqueueEvent(tx, CommerceEvents.installmentOverdue, {
        ...orderEventPayload(updated!, lines),
        installmentNumber: row.number,
        amount: row.amount,
        dueAt: row.dueAt?.toISOString() ?? null,
      });
      return true;
    });
  }
}
