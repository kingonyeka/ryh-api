import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgSequence,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => timestamptz('created_at').notNull().defaultNow();
const updatedAt = () =>
  timestamptz('updated_at')
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
/** Money is always an integer in the currency's smallest unit: cents (USD) or kobo (NGN). */
const money = (name: string) => bigint(name, { mode: 'number' });

export const currency = pgEnum('currency', ['USD', 'NGN']);

/** What is being sold. The thing itself lives in its own service; refId points at it. */
export const productKind = pgEnum('product_kind', ['consultation', 'video', 'program', 'other']);

/**
 * pending_payment: waiting for the first payment
 * active:          first installment paid, more to come (access is on)
 * overdue:         an installment is late (services may pause access)
 * paid:            everything paid
 * cancelled:       never paid (checkout expired or abandoned), or stopped by staff
 * refunded:        all money returned
 */
export const orderStatus = pgEnum('order_status', [
  'pending_payment',
  'active',
  'overdue',
  'paid',
  'cancelled',
  'refunded',
]);

export const paymentPlan = pgEnum('payment_plan', ['full', 'installments']);

export const installmentStatus = pgEnum('installment_status', [
  'pending',
  'paid',
  'overdue',
  'cancelled',
]);

export const paymentProvider = pgEnum('payment_provider', ['stripe', 'paystack', 'fake']);

export const paymentStatus = pgEnum('payment_status', [
  'pending',
  'succeeded',
  'failed',
  'expired',
  'cancelled',
]);

export const refundStatus = pgEnum('refund_status', ['pending', 'succeeded', 'failed']);

export const idempotencyStatus = pgEnum('idempotency_status', ['in_progress', 'completed']);

export const products = pgTable(
  'products',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** URL-friendly name, e.g. "12-week-program". */
    slug: text('slug').notNull(),
    kind: productKind('kind').notNull(),
    /** The item in its own service (a consultation type, a video, the program). */
    refId: text('ref_id'),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('products_slug_key').on(table.slug),
    index('products_kind_ref_idx').on(table.kind, table.refId),
  ],
);

/**
 * A product's price in one currency. Changing a price adds a new row and switches the old one
 * off, so past orders keep the price they were sold at.
 */
export const prices = pgTable(
  'prices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    currency: currency('currency').notNull(),
    unitAmount: money('unit_amount').notNull(),
    /** The most installments allowed: 1 = pay in full only, 3 = may also pay in 3 parts. */
    maxInstallments: integer('max_installments').notNull().default(1),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('prices_one_active_per_currency')
      .on(table.productId, table.currency)
      .where(sql`${table.active}`),
  ],
);

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Shown to members and support, e.g. ORD-7KQ4M2XD. */
    reference: text('reference').notNull(),
    /** Null for a guest checkout until identity creates their account (then it's set). */
    userId: uuid('user_id'),
    /** For the payment provider and for staff searching orders. */
    email: text('email').notNull(),
    /** Guest checkout: the buyer's name and mobile (members' come from their account). */
    buyerName: text('buyer_name'),
    buyerPhone: text('buyer_phone'),
    /** Guests follow their order with a secret token (only its SHA-256 is kept). */
    guestTokenHash: text('guest_token_hash'),
    currency: currency('currency').notNull(),
    total: money('total').notNull(),
    amountPaid: money('amount_paid').notNull().default(0),
    amountRefunded: money('amount_refunded').notNull().default(0),
    status: orderStatus('status').notNull().default('pending_payment'),
    paymentPlan: paymentPlan('payment_plan').notNull().default('full'),
    installmentCount: integer('installment_count').notNull().default(1),
    /** When the first payment arrived (access starts). */
    confirmedAt: timestamptz('confirmed_at'),
    paidAt: timestamptz('paid_at'),
    cancelledAt: timestamptz('cancelled_at'),
    cancelReason: text('cancel_reason'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('orders_reference_key').on(table.reference),
    index('orders_user_idx').on(table.userId, table.createdAt),
    index('orders_status_idx').on(table.status),
    uniqueIndex('orders_guest_token_key').on(table.guestTokenHash),
  ],
);

/** What was bought, with the name and price as they were at the time. */
export const orderLines = pgTable(
  'order_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id),
    priceId: uuid('price_id')
      .notNull()
      .references(() => prices.id),
    kind: productKind('kind').notNull(),
    refId: text('ref_id'),
    name: text('name').notNull(),
    unitAmount: money('unit_amount').notNull(),
    quantity: integer('quantity').notNull().default(1),
    total: money('total').notNull(),
    /** From the service that sent the member here, e.g. { bookingId } for a consultation. */
    metadata: jsonb('metadata').notNull().default({}),
  },
  (table) => [index('order_lines_order_idx').on(table.orderId)],
);

/** One row per part of the price. A pay-in-full order has one installment. */
export const installments = pgTable(
  'installments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    amount: money('amount').notNull(),
    /** The first is due at checkout; the rest get dates when the first is paid. */
    dueAt: timestamptz('due_at'),
    status: installmentStatus('status').notNull().default('pending'),
    paidAt: timestamptz('paid_at'),
    reminderSentAt: timestamptz('reminder_sent_at'),
    overdueAt: timestamptz('overdue_at'),
  },
  (table) => [
    uniqueIndex('installments_order_number_key').on(table.orderId, table.number),
    index('installments_due_idx').on(table.status, table.dueAt),
  ],
);

export const receiptNumbers = pgSequence('receipt_number_seq', { startWith: 1 });

/** One attempt to pay one installment through a provider's checkout page. */
export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    installmentId: uuid('installment_id')
      .notNull()
      .references(() => installments.id, { onDelete: 'cascade' }),
    provider: paymentProvider('provider').notNull(),
    /** Our reference for this attempt, sent to the provider (Paystack's `reference`). */
    reference: text('reference').notNull(),
    /** The provider's checkout ID (Stripe session) once created. */
    providerCheckoutId: text('provider_checkout_id'),
    /** The provider's payment ID (Stripe payment intent, Paystack transaction), once paid. */
    providerPaymentId: text('provider_payment_id'),
    amount: money('amount').notNull(),
    currency: currency('currency').notNull(),
    status: paymentStatus('status').notNull().default('pending'),
    checkoutUrl: text('checkout_url'),
    expiresAt: timestamptz('expires_at').notNull(),
    failureReason: text('failure_reason'),
    /** e.g. RYH-2026-000042, given when the payment succeeds. */
    receiptNumber: text('receipt_number'),
    succeededAt: timestamptz('succeeded_at'),
    /** Last time we asked the provider directly (in case a webhook was missed). */
    lastCheckedAt: timestamptz('last_checked_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('payments_reference_key').on(table.reference),
    uniqueIndex('payments_provider_checkout_key').on(table.provider, table.providerCheckoutId),
    uniqueIndex('payments_receipt_number_key').on(table.receiptNumber),
    index('payments_order_idx').on(table.orderId),
    index('payments_pending_idx').on(table.status, table.createdAt),
  ],
);

export const refunds = pgTable(
  'refunds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => payments.id, { onDelete: 'cascade' }),
    amount: money('amount').notNull(),
    reason: text('reason').notNull(),
    status: refundStatus('status').notNull().default('pending'),
    providerRefundId: text('provider_refund_id'),
    /** The staff member who asked for it. */
    requestedById: uuid('requested_by_id').notNull(),
    failureReason: text('failure_reason'),
    completedAt: timestamptz('completed_at'),
    createdAt: createdAt(),
  },
  (table) => [
    index('refunds_order_idx').on(table.orderId),
    uniqueIndex('refunds_provider_refund_key').on(table.providerRefundId),
  ],
);

/**
 * Idempotency-Key handling: the first request with a key does the work and saves its answer;
 * repeats (a double click, a retry after a timeout) get the same answer and do nothing again.
 */
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Who and what, e.g. "checkout:<userId>", so keys never clash between people. */
    scope: text('scope').notNull(),
    key: text('key').notNull(),
    /** SHA-256 of the request body: the same key with a different body is refused. */
    requestHash: text('request_hash').notNull(),
    status: idempotencyStatus('status').notNull().default('in_progress'),
    responseStatus: integer('response_status'),
    responseBody: jsonb('response_body'),
    createdAt: createdAt(),
  },
  (table) => [uniqueIndex('idempotency_keys_scope_key').on(table.scope, table.key)],
);

/** Every provider webhook we handled, so a repeated delivery does nothing. */
export const webhookEvents = pgTable(
  'webhook_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    provider: paymentProvider('provider').notNull(),
    eventId: text('event_id').notNull(),
    type: text('type').notNull(),
    receivedAt: timestamptz('received_at').notNull().defaultNow(),
  },
  (table) => [uniqueIndex('webhook_events_provider_event_key').on(table.provider, table.eventId)],
);

/** Transactional outbox (same as identity): events saved with the change that caused them. */
/** Events already handled (RabbitMQ can deliver one twice). */
export const processedEvents = pgTable('processed_events', {
  eventId: text('event_id').primaryKey(),
  type: text('type').notNull(),
  processedAt: createdAt(),
});

export const outboxMessages = pgTable(
  'outbox_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: text('type').notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: createdAt(),
    publishedAt: timestamptz('published_at'),
    publishAttempts: integer('publish_attempts').notNull().default(0),
  },
  (table) => [index('outbox_messages_unpublished_idx').on(table.createdAt)],
);

export const schema = {
  products,
  prices,
  orders,
  orderLines,
  installments,
  payments,
  refunds,
  idempotencyKeys,
  webhookEvents,
  processedEvents,
  outboxMessages,
};
export type CommerceSchema = typeof schema;

export type Product = typeof products.$inferSelect;
export type Price = typeof prices.$inferSelect;
export type Order = typeof orders.$inferSelect;
export type OrderLine = typeof orderLines.$inferSelect;
export type Installment = typeof installments.$inferSelect;
export type Payment = typeof payments.$inferSelect;
export type Refund = typeof refunds.$inferSelect;
export type Currency = Order['currency'];
export type Provider = Payment['provider'];
