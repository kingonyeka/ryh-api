import { createHmac } from 'node:crypto';
import { badRequest } from '@ryh/http';
import { safeEqual } from './crypto';
import {
  ProviderError,
  retryableStatus,
  type CheckoutRequest,
  type PaymentDriver,
  type PaymentOutcome,
  type RefundRequest,
  type WebhookEvent,
} from './types';

const API = 'https://api.stripe.com/v1';
/**
 * The API version we're written against, so the account's default doesn't matter. This version
 * names the checkout modes `embedded_page` / `hosted_page`.
 */
export const STRIPE_API_VERSION = '2026-03-25.dahlia';

export type StripeCheckoutUi = 'embedded_page' | 'hosted_page';
/** Webhooks older than this are refused, so a captured one can't be replayed later. */
const SIGNATURE_TOLERANCE_SECONDS = 300;

/** Stripe's form encoding: { a: { b: 1 } } → a[b]=1 */
function formEncode(values: Record<string, unknown>, prefix = '', form = new URLSearchParams()) {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined || value === null) continue;
    const name = prefix ? `${prefix}[${key}]` : key;
    if (typeof value === 'object') formEncode(value as Record<string, unknown>, name, form);
    else form.append(name, typeof value === 'string' ? value : JSON.stringify(value));
  }
  return form;
}

interface StripeObject {
  id: string;
  status?: string;
  payment_status?: string;
  payment_intent?: string | null;
  client_reference_id?: string | null;
  amount_total?: number;
  currency?: string;
  failure_reason?: string | null;
  url?: string | null;
  client_secret?: string | null;
}

/**
 * Stripe Checkout for USD: Embedded Checkout (the card form inside our page, mounted with the
 * session's client secret) or Stripe's hosted page. Uses Stripe's REST API directly (no SDK):
 * checkout sessions, refunds, and signed webhooks (Stripe-Signature, HMAC-SHA256).
 */
export class StripeDriver implements PaymentDriver {
  readonly name = 'stripe' as const;

  constructor(
    private readonly secretKey: string,
    private readonly webhookSecret: string,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
    private readonly ui: StripeCheckoutUi = 'embedded_page',
  ) {}

  private async call<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<T> {
    const res = await this.fetchFn(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.secretKey}`,
        'Stripe-Version': STRIPE_API_VERSION,
        ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      ...(body ? { body: formEncode(body).toString() } : {}),
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
    if (!res.ok) {
      throw new ProviderError(
        `Stripe answered ${res.status}: ${json.error?.message ?? 'no details'}`,
        retryableStatus(res.status),
        res.status,
      );
    }
    return json;
  }

  async createCheckout(request: CheckoutRequest) {
    // Stripe needs at least 30 minutes; a little extra avoids clock-edge refusals.
    const minimum = Math.ceil(this.now() / 1000) + 31 * 60;
    const session = await this.call<StripeObject>(
      'POST',
      '/checkout/sessions',
      {
        mode: 'payment',
        ui_mode: this.ui,
        // Embedded: one return URL (no cancel: the member just leaves our page).
        ...(this.ui === 'embedded_page'
          ? { return_url: request.successUrl }
          : { success_url: request.successUrl, cancel_url: request.cancelUrl }),
        customer_email: request.email,
        client_reference_id: request.reference,
        expires_at: Math.max(Math.ceil(request.expiresAt.getTime() / 1000), minimum),
        line_items: {
          0: {
            quantity: 1,
            price_data: {
              currency: request.currency.toLowerCase(),
              unit_amount: request.amount,
              product_data: { name: request.description },
            },
          },
        },
        metadata: { ...request.metadata, reference: request.reference },
        payment_intent_data: { metadata: { ...request.metadata, reference: request.reference } },
      },
      // The same payment never creates two Stripe sessions, even if we retry.
      `checkout-${request.reference}`,
    );
    if (this.ui === 'embedded_page') {
      if (!session.client_secret) throw new ProviderError('Stripe returned no client secret', true);
      return {
        providerCheckoutId: session.id,
        mode: 'embedded' as const,
        checkoutUrl: null,
        clientSecret: session.client_secret,
      };
    }
    if (!session.url) throw new ProviderError('Stripe returned no checkout URL', true);
    return {
      providerCheckoutId: session.id,
      mode: 'redirect' as const,
      checkoutUrl: session.url,
      clientSecret: null,
    };
  }

  parseWebhook(rawBody: Buffer, headers: Record<string, string | undefined>): WebhookEvent {
    const invalid = () =>
      badRequest('Webhook signature is not valid', undefined, 'webhook_signature_invalid');
    const header = headers['stripe-signature'];
    if (!header) throw invalid();
    const parts = header.split(',').map((part) => part.trim().split('='));
    const timestamp = Number(parts.find(([k]) => k === 't')?.[1]);
    const signatures = parts.filter(([k]) => k === 'v1').map(([, v]) => v ?? '');
    if (!Number.isFinite(timestamp) || signatures.length === 0) throw invalid();
    if (Math.abs(this.now() / 1000 - timestamp) > SIGNATURE_TOLERANCE_SECONDS) throw invalid();
    const expected = createHmac('sha256', this.webhookSecret)
      .update(`${timestamp}.`)
      .update(rawBody)
      .digest('hex');
    if (!signatures.some((signature) => safeEqual(signature, expected))) throw invalid();

    const event = JSON.parse(rawBody.toString('utf8')) as {
      id: string;
      type: string;
      data: { object: StripeObject };
    };
    const object = event.data.object;
    const match = {
      providerCheckoutId: object.id,
      reference: object.client_reference_id ?? undefined,
    };
    const payment = (outcome: PaymentOutcome): WebhookEvent => ({
      eventId: event.id,
      type: 'payment',
      match,
      outcome,
    });

    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
        return payment(this.sessionOutcome(object));
      case 'checkout.session.async_payment_failed':
        return payment({ status: 'failed', reason: 'The payment did not go through' });
      case 'checkout.session.expired':
        return payment({ status: 'expired' });
      case 'refund.created':
      case 'refund.updated':
      case 'refund.failed':
        if (
          object.status === 'succeeded' ||
          object.status === 'failed' ||
          object.status === 'canceled'
        ) {
          return {
            eventId: event.id,
            type: 'refund',
            providerRefundId: object.id,
            status: object.status === 'succeeded' ? 'succeeded' : 'failed',
            reason: object.failure_reason ?? undefined,
          };
        }
        return { eventId: event.id, type: 'ignored', providerType: event.type };
      default:
        return { eventId: event.id, type: 'ignored', providerType: event.type };
    }
  }

  private sessionOutcome(session: StripeObject): PaymentOutcome {
    if (session.payment_status === 'paid') {
      return {
        status: 'succeeded',
        providerPaymentId: session.payment_intent ?? undefined,
        amount: session.amount_total,
        currency: session.currency?.toUpperCase(),
      };
    }
    if (session.status === 'expired') return { status: 'expired' };
    // "complete" but unpaid: a delayed method (bank debit); the async events follow.
    return { status: 'pending' };
  }

  async fetchOutcome(payment: { reference: string; providerCheckoutId: string | null }) {
    if (!payment.providerCheckoutId) return { status: 'pending' as const };
    const session = await this.call<StripeObject>(
      'GET',
      `/checkout/sessions/${encodeURIComponent(payment.providerCheckoutId)}`,
    );
    return this.sessionOutcome(session);
  }

  async refund(request: RefundRequest) {
    const refund = await this.call<StripeObject>(
      'POST',
      '/refunds',
      {
        payment_intent: request.providerPaymentId,
        amount: request.amount,
        metadata: { refundId: request.refundId, reference: request.reference },
      },
      `refund-${request.refundId}`,
    );
    return {
      providerRefundId: refund.id,
      status: refund.status === 'succeeded' ? ('succeeded' as const) : ('pending' as const),
    };
  }
}
