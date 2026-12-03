import { and, count, desc, eq, gte, ilike, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { AppError, badRequest, conflict, notFound } from '@ryh/http';
import type { Logger } from '@ryh/logger';
import { orders, refunds, type CommerceSchema, type Order } from '../../db/schema';
import type { PaymentProviders } from '../../payments/providers';
import { adminOrderView, loadOrderDetail } from '../orders/order-view';
import type { PaymentProcessor } from '../payments/payment-processor';
import type { PaymentSyncService } from '../payments/payment-sync.service';

export interface AdminOrderQuery {
  q?: string | undefined;
  status?: Order['status'] | undefined;
  userId?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  limit: number;
  offset: number;
}

/** Admin app → Orders: find orders, see every payment attempt, refund, cancel. */
export class AdminOrdersService {
  constructor(
    private readonly db: NodePgDatabase<CommerceSchema>,
    private readonly providers: PaymentProviders,
    private readonly processor: PaymentProcessor,
    private readonly syncer: PaymentSyncService,
    private readonly logger: Logger,
  ) {}

  async list(query: AdminOrderQuery) {
    const filters: (SQL | undefined)[] = [
      query.status ? eq(orders.status, query.status) : undefined,
      query.userId ? eq(orders.userId, query.userId) : undefined,
      query.from ? gte(orders.createdAt, new Date(query.from)) : undefined,
      query.to ? lt(orders.createdAt, new Date(query.to)) : undefined,
    ];
    if (query.q) {
      const like = `%${query.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      filters.push(or(ilike(orders.reference, like), ilike(orders.email, like)));
    }
    const where = and(...filters);
    const [rows, [total]] = await Promise.all([
      this.db
        .select({ id: orders.id })
        .from(orders)
        .where(where)
        .orderBy(desc(orders.createdAt))
        .limit(query.limit)
        .offset(query.offset),
      this.db.select({ value: count() }).from(orders).where(where),
    ]);
    const list = [];
    for (const row of rows) list.push(adminOrderView(await loadOrderDetail(this.db, row.id)));
    return { orders: list, total: total?.value ?? 0 };
  }

  async get(orderId: string) {
    return adminOrderView(await loadOrderDetail(this.db, orderId));
  }

  async sync(orderId: string) {
    await loadOrderDetail(this.db, orderId);
    await this.syncer.syncOrder(orderId);
    return this.get(orderId);
  }

  /**
   * Refunds all or part of one payment. The provider is asked first; the refund counts once
   * it confirms (at once for Stripe usually, by webhook for Paystack).
   */
  async refund(
    staffId: string,
    orderId: string,
    input: { paymentId: string; amount?: number | undefined; reason: string },
  ) {
    const detail = await loadOrderDetail(this.db, orderId);
    const payment = detail.payments.find((p) => p.id === input.paymentId);
    if (!payment) throw notFound('Payment not found on this order', 'payment_not_found');
    if (payment.status !== 'succeeded' || !payment.providerPaymentId) {
      throw conflict('Only completed payments can be refunded', 'payment_not_refundable');
    }
    const alreadyRefunded = detail.refunds
      .filter((r) => r.paymentId === payment.id && r.status !== 'failed')
      .reduce((sum, r) => sum + r.amount, 0);
    const refundable = payment.amount - alreadyRefunded;
    const amount = input.amount ?? refundable;
    if (amount <= 0 || amount > refundable) {
      throw new AppError(
        400,
        'refund_too_large',
        'That is more than is left to refund',
        undefined,
        {
          refundable,
        },
      );
    }

    const [refund] = await this.db
      .insert(refunds)
      .values({
        orderId,
        paymentId: payment.id,
        amount,
        reason: input.reason,
        requestedById: staffId,
      })
      .returning();
    const driver = this.providers.byProvider(payment.provider);
    if (!driver) throw badRequest(`The ${payment.provider} provider is not configured`);
    try {
      const result = await driver.refund({
        refundId: refund!.id,
        providerPaymentId: payment.providerPaymentId,
        reference: payment.reference,
        amount,
        currency: payment.currency,
      });
      await this.db
        .update(refunds)
        .set({ providerRefundId: result.providerRefundId })
        .where(eq(refunds.id, refund!.id));
      if (result.status === 'succeeded') {
        await this.processor.refundSucceeded({
          ...refund!,
          providerRefundId: result.providerRefundId,
        });
      }
    } catch (err) {
      this.logger.error({ err, refundId: refund!.id }, 'Refund request failed');
      await this.processor.refundFailed(refund!, err instanceof Error ? err.message : String(err));
      throw new AppError(
        502,
        'refund_failed',
        "The payment provider didn't accept the refund. Nothing was refunded.",
      );
    }
    return this.get(orderId);
  }

  /** Stops an order: unpaid installments are cancelled. Money already paid stays (refund it). */
  async cancel(orderId: string, reason: string) {
    const { order } = await loadOrderDetail(this.db, orderId);
    if (order.status === 'cancelled' || order.status === 'refunded' || order.status === 'paid') {
      throw conflict(
        `This order is ${order.status} and can't be cancelled`,
        'order_not_cancellable',
      );
    }
    await this.processor.cancel(orderId, `staff: ${reason}`);
    return this.get(orderId);
  }

  /** Totals for the admin dashboard, per currency. */
  async summary() {
    const rows = await this.db
      .select({
        currency: orders.currency,
        status: orders.status,
        orders: count(),
        amountPaid: sql<number>`coalesce(sum(${orders.amountPaid}), 0)::bigint`.mapWith(Number),
        amountRefunded: sql<number>`coalesce(sum(${orders.amountRefunded}), 0)::bigint`.mapWith(
          Number,
        ),
      })
      .from(orders)
      .where(ne(orders.status, 'pending_payment'))
      .groupBy(orders.currency, orders.status);
    return { byCurrencyAndStatus: rows };
  }
}
