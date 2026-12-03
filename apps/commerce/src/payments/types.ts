import type { Currency, Provider } from '../db/schema';

/** What we ask a provider for: a hosted checkout page for one payment. */
export interface CheckoutRequest {
  /** Our payment reference; the provider sends it back in webhooks. */
  reference: string;
  amount: number;
  currency: Currency;
  email: string;
  /** Shown on the checkout page, e.g. "12-week program · installment 1 of 3". */
  description: string;
  /** Where the member lands after paying (Stripe embedded: after the form completes). */
  successUrl: string;
  cancelUrl: string;
  expiresAt: Date;
  metadata: Record<string, string>;
}

export interface CheckoutSession {
  /** The provider's ID for the checkout (Stripe session ID; Paystack: our reference). */
  providerCheckoutId: string;
  /**
   * embedded: the app mounts the provider's form in its own page with `clientSecret`
   * (Stripe Embedded Checkout). redirect: the app sends the member to `checkoutUrl`.
   */
  mode: 'embedded' | 'redirect';
  checkoutUrl: string | null;
  /** Stripe's client secret (embedded), or Paystack's access code (Paystack Popup). */
  clientSecret: string | null;
}

/** What a provider says about a payment, from a webhook or when we ask directly. */
export type PaymentOutcome =
  | {
      status: 'succeeded';
      providerPaymentId?: string | undefined;
      amount?: number | undefined;
      currency?: string | undefined;
    }
  | { status: 'failed'; reason: string }
  | { status: 'expired' }
  | { status: 'pending' };

/** A verified webhook, translated into what we care about. */
export type WebhookEvent =
  | {
      eventId: string;
      type: 'payment';
      /** Our reference or the provider's checkout ID, whichever the provider sends. */
      match: { reference?: string | undefined; providerCheckoutId?: string | undefined };
      outcome: PaymentOutcome;
    }
  | {
      eventId: string;
      type: 'refund';
      providerRefundId?: string | undefined;
      /** Some providers only name the payment, not the refund. */
      providerPaymentReference?: string | undefined;
      status: 'succeeded' | 'failed';
      reason?: string | undefined;
    }
  | { eventId: string; type: 'ignored'; providerType: string };

export interface RefundRequest {
  /** Our refund ID: used as the provider's idempotency key. */
  refundId: string;
  /** Stripe payment intent / Paystack transaction reference. */
  providerPaymentId: string;
  reference: string;
  amount: number;
  currency: Currency;
}

/**
 * One payment provider. Commerce never handles card details: members pay on the provider's
 * page, and we learn the result from a signed webhook (or by asking, if a webhook is late).
 */
export interface PaymentDriver {
  readonly name: Provider;
  createCheckout(request: CheckoutRequest): Promise<CheckoutSession>;
  /** Checks the signature and parses the body. Throws 400 webhook_signature_invalid. */
  parseWebhook(rawBody: Buffer, headers: Record<string, string | undefined>): WebhookEvent;
  /** Asks the provider directly (for webhooks that are late or lost). */
  fetchOutcome(payment: {
    reference: string;
    providerCheckoutId: string | null;
  }): Promise<PaymentOutcome & { providerPaymentId?: string | undefined }>;
  refund(
    request: RefundRequest,
  ): Promise<{ providerRefundId: string; status: 'pending' | 'succeeded' }>;
}

/** A provider said no, or couldn't be reached. `retryable` = worth trying again later. */
export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly retryable: boolean,
    /** The provider's HTTP status, when it answered. */
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export const retryableStatus = (status: number) => status === 429 || status >= 500;
