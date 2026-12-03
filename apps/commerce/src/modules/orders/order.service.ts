import { randomBytes } from 'node:crypto';
import { and, count, desc, eq, inArray, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { AppError, badRequest, conflict } from '@ryh/http';
import type { Logger } from '@ryh/logger';
import {
  installments,
  orderLines,
  orders,
  payments,
  prices,
  products,
  type CommerceSchema,
  type Currency,
  type Installment,
  type Order,
  type Payment,
} from '../../db/schema';
import { randomCode } from '../../payments/crypto';
import type { PaymentProviders } from '../../payments/providers';
import { ProviderError } from '../../payments/types';
import { splitAmount } from '../../shared/money';
import {
  hashGuestToken,
  loadOrderDetail,
  loadOwnOrder,
  memberOrderView,
  type OrderAccess,
  type OrderDetail,
} from './order-view';
import type { PaymentProcessor } from '../payments/payment-processor';

export interface CheckoutInput {
  currency: Currency;
  items: { productId: string; metadata?: Record<string, string> | undefined }[];
  installments: number;
}

/** A signed-in member (id), or a guest (id null) who gave their name and mobile. */
export interface Buyer {
  id: string | null;
  email: string;
  fullName?: string | undefined;
  phone?: string | undefined;
}

export interface OrderSettings {
  /** The client app: `${appUrl}/checkout/complete?order=…` after paying. */
  appUrl: string;
  checkoutExpiryMinutes: number;
}

const providerDown = (err: unknown) =>
  new AppError(
    502,
    'payment_provider_unavailable',
    "We couldn't reach the payment provider. Please try again in a moment.",
    undefined,
    { retryable: err instanceof ProviderError ? err.retryable : true },
  );

/**
 * Checkout and "My orders". An order is created with its lines (prices frozen at that moment)
 * and its installments (1, or e.g. 3), then the first payment goes to the provider's page.
 */
export class OrderService {
  constructor(
    private readonly db: NodePgDatabase<CommerceSchema>,
    private readonly providers: PaymentProviders,
    private readonly processor: PaymentProcessor,
    private readonly logger: Logger,
    private readonly settings: OrderSettings,
  ) {}

  async checkout(buyer: Buyer, input: CheckoutInput) {
    const driver = this.providers.forCurrency(input.currency);
    const productIds = input.items.map((item) => item.productId);
    const rows = await this.db
      .select({ product: products, price: prices })
      .from(products)
      .innerJoin(
        prices,
        and(
          eq(prices.productId, products.id),
          eq(prices.currency, input.currency),
          eq(prices.active, true),
        ),
      )
      .where(and(inArray(products.id, productIds), eq(products.active, true)));
    const unavailable = productIds.filter((id) => !rows.some((row) => row.product.id === id));
    if (unavailable.length > 0) {
      throw new AppError(
        400,
        'product_unavailable',
        `Some items can't be bought in ${input.currency} right now`,
        undefined,
        { productIds: [...new Set(unavailable)] },
      );
    }

    if (input.installments > 1) {
      const [only] = rows;
      if (input.items.length !== 1 || !only || input.installments > only.price.maxInstallments) {
        throw new AppError(
          400,
          'installments_not_allowed',
          'Paying in installments is only possible for items that offer it, one at a time',
          undefined,
          { maxInstallments: input.items.length === 1 ? (only?.price.maxInstallments ?? 1) : 1 },
        );
      }
    }

    const lines = input.items.map((item) => {
      const { product, price } = rows.find((row) => row.product.id === item.productId)!;
      return { product, price, metadata: item.metadata ?? {} };
    });
    const total = lines.reduce((sum, line) => sum + line.price.unitAmount, 0);
    if (total <= 0) throw badRequest('The order total must be more than zero');
    const parts = splitAmount(total, input.installments);
    const now = new Date();

    const guestToken = buyer.id ? null : randomBytes(32).toString('base64url');
    const { order, payment } = await this.db.transaction(async (tx) => {
      const [order] = await tx
        .insert(orders)
        .values({
          reference: `ORD-${randomCode()}`,
          userId: buyer.id,
          email: buyer.email,
          buyerName: buyer.fullName ?? null,
          buyerPhone: buyer.phone ?? null,
          guestTokenHash: guestToken ? hashGuestToken(guestToken) : null,
          currency: input.currency,
          total,
          paymentPlan: input.installments > 1 ? 'installments' : 'full',
          installmentCount: input.installments,
        })
        .returning();
      await tx.insert(orderLines).values(
        lines.map(({ product, price, metadata }) => ({
          orderId: order!.id,
          productId: product.id,
          priceId: price.id,
          kind: product.kind,
          refId: product.refId,
          name: product.name,
          unitAmount: price.unitAmount,
          quantity: 1,
          total: price.unitAmount,
          metadata,
        })),
      );
      const created = await tx
        .insert(installments)
        .values(
          parts.map((amount, i) => ({
            orderId: order!.id,
            number: i + 1,
            amount,
            dueAt: i === 0 ? now : null,
          })),
        )
        .returning();
      const first = created.find((part) => part.number === 1)!;
      const payment = await this.newPayment(tx, order!, first, driver.name);
      return { order: order!, payment };
    });

    const description = this.describe(
      order,
      lines.map((l) => l.product.name),
      1,
    );
    const started = await this.startCheckout(order, payment, description).catch(async (err) => {
      // Nothing was charged: release the order so nothing waits on it.
      await this.processor.cancel(order.id, 'payment_provider_error');
      throw err;
    });
    return {
      order: memberOrderView(await loadOrderDetail(this.db, order.id)),
      payment: started,
      /** Guests: send it as X-Order-Token to follow the order ("Processing your payment"). */
      guestToken,
    };
  }

  /** "Pay now" for the next installment (or to retry the first one). */
  async payInstallment(access: string | OrderAccess, orderId: string, number: number) {
    const detail = await loadOwnOrder(this.db, orderId, access);
    const { order } = detail;
    const part = detail.installments.find((p) => p.number === number);
    if (!part) throw new AppError(404, 'installment_not_found', 'Installment not found');
    if (part.status === 'paid')
      throw conflict('This installment is already paid', 'installment_paid');
    const payable =
      order.status === 'active' ||
      order.status === 'overdue' ||
      (order.status === 'pending_payment' && number === 1);
    if (!payable || part.status === 'cancelled') {
      throw conflict(`This order can't be paid (it is ${order.status})`, 'order_not_payable');
    }
    const earlierUnpaid = detail.installments.some((p) => p.number < number && p.status !== 'paid');
    if (earlierUnpaid) {
      throw conflict('Pay the earlier installment first', 'installment_out_of_order');
    }

    // An unfinished checkout for this installment is reused, not duplicated.
    const open = detail.payments.find(
      (p) =>
        p.installmentId === part.id &&
        p.status === 'pending' &&
        p.checkoutUrl &&
        p.expiresAt > new Date(),
    );
    if (open) return { id: open.id, checkoutUrl: open.checkoutUrl!, expiresAt: open.expiresAt };

    const driver = this.providers.forCurrency(order.currency);
    const payment = await this.newPayment(this.db, order, part, driver.name);
    return this.startCheckout(
      order,
      payment,
      this.describe(
        order,
        detail.lines.map((l) => l.name),
        number,
      ),
    );
  }

  /** "Cancel" on an order that was never paid (e.g. the member changed their mind). */
  async cancelUnpaid(access: string | OrderAccess, orderId: string) {
    const { order } = await loadOwnOrder(this.db, orderId, access);
    if (order.status !== 'pending_payment') {
      throw conflict('Only unpaid orders can be cancelled here', 'order_not_cancellable');
    }
    await this.processor.cancel(orderId, 'cancelled_by_member');
    return memberOrderView(await loadOrderDetail(this.db, orderId));
  }

  async list(
    userId: string,
    query: { status?: Order['status'] | undefined; limit: number; offset: number },
  ) {
    const where: SQL | undefined = and(
      eq(orders.userId, userId),
      query.status ? eq(orders.status, query.status) : undefined,
    );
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
    const details: OrderDetail[] = [];
    for (const row of rows) details.push(await loadOrderDetail(this.db, row.id));
    return { orders: details.map(memberOrderView), total: total?.value ?? 0 };
  }

  async get(access: string | OrderAccess, orderId: string) {
    return memberOrderView(await loadOwnOrder(this.db, orderId, access));
  }

  private async newPayment(
    db: Pick<NodePgDatabase<CommerceSchema>, 'insert'>,
    order: Order,
    part: Installment,
    provider: Payment['provider'],
  ): Promise<Payment> {
    const [payment] = await db
      .insert(payments)
      .values({
        orderId: order.id,
        installmentId: part.id,
        provider,
        reference: `PAY-${randomCode(12)}`,
        amount: part.amount,
        currency: order.currency,
        expiresAt: new Date(Date.now() + this.settings.checkoutExpiryMinutes * 60_000),
      })
      .returning();
    return payment!;
  }

  /** Opens the provider's checkout page for one payment and saves its link. */
  private async startCheckout(order: Order, payment: Payment, description: string) {
    const driver = this.providers.forCurrency(order.currency);
    try {
      const session = await driver.createCheckout({
        reference: payment.reference,
        amount: payment.amount,
        currency: order.currency,
        email: order.email,
        description,
        successUrl: `${this.settings.appUrl}/checkout/complete?order=${order.id}`,
        cancelUrl: `${this.settings.appUrl}/checkout/cancelled?order=${order.id}`,
        expiresAt: payment.expiresAt,
        metadata: { orderId: order.id, paymentId: payment.id, orderReference: order.reference },
      });
      await this.db
        .update(payments)
        .set({ providerCheckoutId: session.providerCheckoutId, checkoutUrl: session.checkoutUrl })
        .where(eq(payments.id, payment.id));
      return { id: payment.id, checkoutUrl: session.checkoutUrl, expiresAt: payment.expiresAt };
    } catch (err) {
      this.logger.error({ err, paymentId: payment.id }, 'Could not start a checkout');
      await this.db
        .update(payments)
        .set({ status: 'failed', failureReason: 'Could not reach the payment provider' })
        .where(and(eq(payments.id, payment.id), eq(payments.status, 'pending')));
      throw providerDown(err);
    }
  }

  private describe(order: Order, names: string[], installment: number) {
    const what = names.length === 1 ? names[0]! : `${names[0]} and ${names.length - 1} more`;
    return order.installmentCount > 1
      ? `${what} · installment ${installment} of ${order.installmentCount}`
      : what;
  }
}
