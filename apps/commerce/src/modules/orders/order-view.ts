import { createHash } from 'node:crypto';
import { asc, eq, inArray } from 'drizzle-orm';
import { notFound } from '@ryh/http';
import {
  installments,
  orderLines,
  orders,
  payments,
  refunds,
  type Installment,
  type Order,
  type OrderLine,
  type Payment,
  type Refund,
} from '../../db/schema';
import type { Db } from '../../shared/outbox';

export interface OrderDetail {
  order: Order;
  lines: OrderLine[];
  installments: Installment[];
  payments: Payment[];
  refunds: Refund[];
}

const orderNotFound = () => notFound('Order not found', 'order_not_found');

export async function loadOrderDetail(db: Db, orderId: string): Promise<OrderDetail> {
  const order = await db.query.orders.findFirst({ where: eq(orders.id, orderId) });
  if (!order) throw orderNotFound();
  const [lines, parts, attempts, refundRows] = await Promise.all([
    db.select().from(orderLines).where(eq(orderLines.orderId, orderId)),
    db
      .select()
      .from(installments)
      .where(eq(installments.orderId, orderId))
      .orderBy(asc(installments.number)),
    db
      .select()
      .from(payments)
      .where(eq(payments.orderId, orderId))
      .orderBy(asc(payments.createdAt)),
    db.select().from(refunds).where(eq(refunds.orderId, orderId)).orderBy(asc(refunds.createdAt)),
  ]);
  return { order, lines, installments: parts, payments: attempts, refunds: refundRows };
}

/** Who is asking: a signed-in member, or a guest with the token from checkout (or both). */
export interface OrderAccess {
  userId?: string | undefined;
  guestToken?: string | undefined;
}

export const hashGuestToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** The caller's order (someone else's looks like it doesn't exist). */
export async function loadOwnOrder(db: Db, orderId: string, access: string | OrderAccess) {
  const { userId, guestToken } =
    typeof access === 'string' ? { userId: access, guestToken: undefined } : access;
  const detail = await loadOrderDetail(db, orderId);
  const { order } = detail;
  const asMember = userId !== undefined && order.userId === userId;
  const asGuest =
    guestToken !== undefined &&
    order.guestTokenHash !== null &&
    order.guestTokenHash === hashGuestToken(guestToken);
  if (!asMember && !asGuest) throw orderNotFound();
  return detail;
}

const lineView = (line: OrderLine) => ({
  id: line.id,
  productId: line.productId,
  kind: line.kind,
  refId: line.refId,
  name: line.name,
  unitAmount: line.unitAmount,
  quantity: line.quantity,
  total: line.total,
  metadata: line.metadata,
});

const installmentView = (part: Installment) => ({
  number: part.number,
  amount: part.amount,
  dueAt: part.dueAt,
  status: part.status,
  paidAt: part.paidAt,
});

/**
 * The order as a member sees it ("My orders"). `nextInstallment` drives the "Pay now" button;
 * `pendingPayment` lets the app send the member back to an unfinished checkout.
 */
export function memberOrderView(detail: OrderDetail) {
  const { order } = detail;
  const pending = detail.payments.find(
    (p) => p.status === 'pending' && p.expiresAt > new Date() && (p.checkoutUrl || p.clientSecret),
  );
  const next = detail.installments.find((p) => p.status === 'pending' || p.status === 'overdue');
  return {
    id: order.id,
    reference: order.reference,
    status: order.status,
    currency: order.currency,
    country: order.country,
    subtotal: order.subtotal,
    creditApplied: order.creditApplied,
    total: order.total,
    amountPaid: order.amountPaid,
    amountRefunded: order.amountRefunded,
    amountDue: Math.max(order.total - order.amountPaid, 0),
    paymentPlan: order.paymentPlan,
    installmentCount: order.installmentCount,
    lines: detail.lines.map(lineView),
    installments: detail.installments.map(installmentView),
    nextInstallment:
      next && order.status !== 'cancelled' && order.status !== 'refunded'
        ? installmentView(next)
        : null,
    /** An unfinished checkout to go back to (embedded: mount it again with clientSecret). */
    pendingPayment: pending
      ? {
          id: pending.id,
          provider: pending.provider,
          mode:
            pending.provider === 'stripe' && !pending.checkoutUrl
              ? ('embedded' as const)
              : ('redirect' as const),
          checkoutUrl: pending.checkoutUrl,
          clientSecret: pending.clientSecret,
          expiresAt: pending.expiresAt,
        }
      : null,
    payments: detail.payments
      .filter((p) => p.status === 'succeeded')
      .map((p) => ({
        id: p.id,
        installmentNumber: detail.installments.find((i) => i.id === p.installmentId)?.number ?? 1,
        amount: p.amount,
        receiptNumber: p.receiptNumber,
        paidAt: p.succeededAt,
      })),
    refunds: detail.refunds
      .filter((r) => r.status === 'succeeded')
      .map((r) => ({
        id: r.id,
        paymentId: r.paymentId,
        amount: r.amount,
        refundedAt: r.completedAt,
      })),
    confirmedAt: order.confirmedAt,
    paidAt: order.paidAt,
    cancelledAt: order.cancelledAt,
    createdAt: order.createdAt,
  };
}

/** The same, plus what staff need: every payment attempt, provider IDs, refunds in progress. */
export function adminOrderView(detail: OrderDetail) {
  return {
    ...memberOrderView(detail),
    userId: detail.order.userId,
    email: detail.order.email,
    cancelReason: detail.order.cancelReason,
    payments: detail.payments.map((p) => ({
      id: p.id,
      installmentNumber: detail.installments.find((i) => i.id === p.installmentId)?.number ?? 1,
      provider: p.provider,
      reference: p.reference,
      providerPaymentId: p.providerPaymentId,
      amount: p.amount,
      status: p.status,
      failureReason: p.failureReason,
      receiptNumber: p.receiptNumber,
      refundable:
        p.status === 'succeeded'
          ? p.amount -
            detail.refunds
              .filter((r) => r.paymentId === p.id && r.status !== 'failed')
              .reduce((sum, r) => sum + r.amount, 0)
          : 0,
      createdAt: p.createdAt,
      succeededAt: p.succeededAt,
    })),
    refunds: detail.refunds.map((r) => ({
      id: r.id,
      paymentId: r.paymentId,
      amount: r.amount,
      reason: r.reason,
      status: r.status,
      failureReason: r.failureReason,
      requestedById: r.requestedById,
      createdAt: r.createdAt,
      completedAt: r.completedAt,
    })),
  };
}

/** What other services need about an order, in every commerce.order.* event. */
export function orderEventPayload(order: Order, lines: OrderLine[]) {
  return {
    orderId: order.id,
    reference: order.reference,
    userId: order.userId,
    /** For comms, in case it has no copy of this member's contact details yet. */
    email: order.email,
    /** Guest checkout (userId null): identity creates the account from these. */
    guest: order.userId ? null : { fullName: order.buyerName, phone: order.buyerPhone },
    status: order.status,
    currency: order.currency,
    country: order.country,
    subtotal: order.subtotal,
    creditApplied: order.creditApplied,
    total: order.total,
    amountPaid: order.amountPaid,
    paymentPlan: order.paymentPlan,
    installmentCount: order.installmentCount,
    lines: lines.map((line) => ({
      productId: line.productId,
      kind: line.kind,
      refId: line.refId,
      name: line.name,
      metadata: line.metadata,
    })),
  };
}

export async function linesOf(db: Db, orderIds: string[]) {
  if (orderIds.length === 0) return [];
  return db.select().from(orderLines).where(inArray(orderLines.orderId, orderIds));
}
