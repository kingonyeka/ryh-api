import { and, asc, eq, isNull, lt, or, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { notFound } from '@ryh/http';
import type { Logger } from '@ryh/logger';
import {
  payments,
  refunds,
  webhookEvents,
  type CommerceSchema,
  type Payment,
  type Provider,
} from '../../db/schema';
import type { PaymentProviders } from '../../payments/providers';
import type { WebhookEvent } from '../../payments/types';
import type { PaymentProcessor } from './payment-processor';

/**
 * Where news about payments comes in: provider webhooks, and our own checks for webhooks that
 * are late or lost (when a member comes back from checkout, and every minute in the background).
 */
export class PaymentSyncService {
  constructor(
    private readonly db: NodePgDatabase<CommerceSchema>,
    private readonly providers: PaymentProviders,
    private readonly processor: PaymentProcessor,
    private readonly logger: Logger,
  ) {}

  /** POST /v1/webhooks/:provider. Returns quickly; repeats of the same event do nothing. */
  async handleWebhook(
    provider: Provider,
    rawBody: Buffer,
    headers: Record<string, string | undefined>,
  ) {
    const driver = this.providers.byProvider(provider);
    if (!driver) throw notFound('Unknown payment provider', 'provider_not_configured');
    const event = driver.parseWebhook(rawBody, headers);

    const seen = await this.db.query.webhookEvents.findFirst({
      where: and(eq(webhookEvents.provider, provider), eq(webhookEvents.eventId, event.eventId)),
      columns: { id: true },
    });
    if (seen) return { received: true, duplicate: true };

    await this.apply(provider, event);
    // Recorded after it was handled: if handling failed, the provider's retry runs it again.
    await this.db
      .insert(webhookEvents)
      .values({ provider, eventId: event.eventId, type: event.type })
      .onConflictDoNothing();
    return { received: true, duplicate: false };
  }

  private async apply(provider: Provider, event: WebhookEvent) {
    if (event.type === 'ignored') return;
    if (event.type === 'payment') {
      const { reference, providerCheckoutId } = event.match;
      const payment = await this.db.query.payments.findFirst({
        where: and(
          eq(payments.provider, provider),
          or(
            reference ? eq(payments.reference, reference) : undefined,
            providerCheckoutId ? eq(payments.providerCheckoutId, providerCheckoutId) : undefined,
          ),
        ),
      });
      if (!payment) {
        // Not ours (e.g. another app on the same provider account): acknowledge and move on.
        this.logger.warn({ provider, match: event.match }, 'Webhook for an unknown payment');
        return;
      }
      await this.processor.apply(payment, event.outcome);
      return;
    }

    // Refunds: by the provider's refund ID, or (Paystack) by the payment it belongs to.
    let refund = event.providerRefundId
      ? await this.db.query.refunds.findFirst({
          where: or(
            eq(refunds.providerRefundId, event.providerRefundId),
            sql`${refunds.id}::text = ${event.providerRefundId}`,
          ),
        })
      : undefined;
    if (!refund && event.providerPaymentReference) {
      const payment = await this.db.query.payments.findFirst({
        where: or(
          eq(payments.providerPaymentId, event.providerPaymentReference),
          eq(payments.reference, event.providerPaymentReference),
        ),
      });
      refund =
        payment &&
        (await this.db.query.refunds.findFirst({
          where: and(eq(refunds.paymentId, payment.id), eq(refunds.status, 'pending')),
          orderBy: asc(refunds.createdAt),
        }));
    }
    if (!refund) {
      this.logger.warn({ provider, event }, 'Refund webhook for an unknown refund');
      return;
    }
    if (event.status === 'succeeded') await this.processor.refundSucceeded(refund);
    else await this.processor.refundFailed(refund, event.reason ?? 'Refused by the provider');
  }

  /** Asks the provider about one payment and applies the answer. */
  async check(payment: Payment) {
    const driver = this.providers.byProvider(payment.provider);
    if (!driver) return 'unchanged' as const;
    await this.db
      .update(payments)
      .set({ lastCheckedAt: new Date() })
      .where(eq(payments.id, payment.id));
    try {
      const outcome = await driver.fetchOutcome(payment);
      return await this.processor.apply(payment, outcome);
    } catch (err) {
      this.logger.warn(
        { err, paymentId: payment.id },
        'Could not check a payment with the provider',
      );
      return 'unchanged' as const;
    }
  }

  /** "I've paid" / back from checkout: check this order's open payments right now. */
  async syncOrder(orderId: string) {
    const open = await this.db
      .select()
      .from(payments)
      .where(and(eq(payments.orderId, orderId), eq(payments.status, 'pending')));
    for (const payment of open) await this.check(payment);
  }

  /** Background: open payments not heard about for 2 minutes. */
  async reconcileStale(limit = 20) {
    const cutoff = new Date(Date.now() - 2 * 60_000);
    const stale = await this.db
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.status, 'pending'),
          lt(payments.createdAt, cutoff),
          or(isNull(payments.lastCheckedAt), lt(payments.lastCheckedAt, cutoff)),
        ),
      )
      .orderBy(asc(payments.createdAt))
      .limit(limit);
    for (const payment of stale) await this.check(payment);
    return stale.length;
  }

  /** Background: checkouts past their time. Paid after all? Then honoured; else expired. */
  async expireOverdueCheckouts(limit = 50) {
    const due = await this.db
      .select()
      .from(payments)
      .where(and(eq(payments.status, 'pending'), lt(payments.expiresAt, new Date())))
      .orderBy(asc(payments.expiresAt))
      .limit(limit);
    for (const payment of due) {
      const result = await this.check(payment);
      if (result === 'unchanged') await this.processor.apply(payment, { status: 'expired' });
    }
    return due.length;
  }
}
