import { createHmac } from 'node:crypto';
import { badRequest } from '@ryh/http';
import { safeEqual } from './crypto';
import type {
  CheckoutRequest,
  PaymentDriver,
  PaymentOutcome,
  RefundRequest,
  WebhookEvent,
} from './types';

/** Signs fake webhooks (tests and the e2e scripts). Not a secret: the fake moves no money. */
export const FAKE_WEBHOOK_SECRET = 'fake-provider-webhook-secret';

export const signFakeWebhook = (body: string) =>
  createHmac('sha256', FAKE_WEBHOOK_SECRET).update(body).digest('hex');

/**
 * A pretend provider for local work, tests and staging before real keys exist. Its "checkout
 * page" is served by commerce itself (/v1/dev/checkout/:reference) with Pay and Fail buttons.
 * Never moves money. Refused in production unless ALLOW_FAKE_PAYMENTS=true.
 */
export class FakeDriver implements PaymentDriver {
  readonly name = 'fake' as const;
  /** What the pretend page decided, by payment reference (for fetchOutcome). */
  readonly outcomes = new Map<string, PaymentOutcome>();
  readonly refunds: RefundRequest[] = [];

  constructor(private readonly publicApiUrl: string) {}

  createCheckout(request: CheckoutRequest) {
    return Promise.resolve({
      providerCheckoutId: `fake_${request.reference}`,
      mode: 'redirect' as const,
      clientSecret: null,
      checkoutUrl: `${this.publicApiUrl}/v1/dev/checkout/${encodeURIComponent(request.reference)}`,
    });
  }

  parseWebhook(rawBody: Buffer, headers: Record<string, string | undefined>): WebhookEvent {
    const signature = headers['x-fake-signature'];
    if (!signature || !safeEqual(signature, signFakeWebhook(rawBody.toString('utf8')))) {
      throw badRequest('Webhook signature is not valid', undefined, 'webhook_signature_invalid');
    }
    return JSON.parse(rawBody.toString('utf8')) as WebhookEvent;
  }

  fetchOutcome(payment: { reference: string }) {
    return Promise.resolve(this.outcomes.get(payment.reference) ?? { status: 'pending' as const });
  }

  refund(request: RefundRequest) {
    this.refunds.push(request);
    return Promise.resolve({
      providerRefundId: `fake_refund_${request.refundId}`,
      status: 'succeeded' as const,
    });
  }
}
