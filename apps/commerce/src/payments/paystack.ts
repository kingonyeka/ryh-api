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

const API = 'https://api.paystack.co';

interface PaystackTransaction {
  id?: number;
  reference?: string;
  status?: string;
  amount?: number;
  currency?: string;
  gateway_response?: string;
  authorization_url?: string;
  access_code?: string;
  /** Refund events */
  refund_reference?: string;
  transaction_reference?: string;
}

/** Paystack "status" for a transaction → our outcome. */
function outcomeOf(tx: PaystackTransaction): PaymentOutcome {
  switch (tx.status) {
    case 'success':
      return {
        status: 'succeeded',
        providerPaymentId: tx.reference,
        amount: tx.amount,
        currency: tx.currency,
      };
    case 'failed':
    case 'reversed':
      return { status: 'failed', reason: tx.gateway_response ?? 'The payment did not go through' };
    default:
      // abandoned / ongoing / pending / queued: not finished yet. We expire it ourselves.
      return { status: 'pending' };
  }
}

/**
 * Paystack Checkout (hosted page, or Popup with the access code) for NGN, GHS, KES and ZAR. Uses Paystack's REST API directly (no SDK):
 * transaction initialize/verify, refunds, and signed webhooks (x-paystack-signature,
 * HMAC-SHA512 with the secret key).
 */
export class PaystackDriver implements PaymentDriver {
  readonly name = 'paystack' as const;

  constructor(
    private readonly secretKey: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const res = await this.fetchFn(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.secretKey}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => ({}))) as {
      status?: boolean;
      message?: string;
      data?: T;
    };
    if (!res.ok || json.status === false || !json.data) {
      throw new ProviderError(
        `Paystack answered ${res.status}: ${json.message ?? 'no details'}`,
        retryableStatus(res.status),
        res.status,
      );
    }
    return json.data;
  }

  async createCheckout(request: CheckoutRequest) {
    const data = await this.call<PaystackTransaction>('POST', '/transaction/initialize', {
      email: request.email,
      amount: request.amount,
      currency: request.currency,
      // Our reference: Paystack refuses a second transaction with the same one (idempotent).
      reference: request.reference,
      callback_url: request.successUrl,
      metadata: {
        ...request.metadata,
        cancel_action: request.cancelUrl,
        custom_fields: [
          { display_name: 'For', variable_name: 'description', value: request.description },
        ],
      },
    });
    if (!data.authorization_url) throw new ProviderError('Paystack returned no checkout URL', true);
    return {
      providerCheckoutId: request.reference,
      mode: 'redirect' as const,
      checkoutUrl: data.authorization_url,
      // For Paystack Popup (`resumeTransaction(accessCode)`), if the app prefers it.
      clientSecret: data.access_code ?? null,
    };
  }

  parseWebhook(rawBody: Buffer, headers: Record<string, string | undefined>): WebhookEvent {
    const signature = headers['x-paystack-signature'];
    const expected = createHmac('sha512', this.secretKey).update(rawBody).digest('hex');
    if (!signature || !safeEqual(signature, expected)) {
      throw badRequest('Webhook signature is not valid', undefined, 'webhook_signature_invalid');
    }
    const event = JSON.parse(rawBody.toString('utf8')) as {
      event: string;
      data: PaystackTransaction;
    };
    const data = event.data;
    // Paystack events have no ID of their own: this combination identifies one delivery.
    const eventId = `${event.event}:${data.id ?? data.reference ?? data.refund_reference}:${data.status}`;

    switch (event.event) {
      case 'charge.success':
        return {
          eventId,
          type: 'payment',
          match: { reference: data.reference },
          outcome: outcomeOf({ ...data, status: 'success' }),
        };
      case 'refund.processed':
      case 'refund.failed':
        return {
          eventId,
          type: 'refund',
          // We send our refund ID as Paystack's refund reference.
          providerRefundId: data.refund_reference,
          providerPaymentReference: data.transaction_reference,
          status: event.event === 'refund.processed' ? 'succeeded' : 'failed',
        };
      default:
        return { eventId, type: 'ignored', providerType: event.event };
    }
  }

  async fetchOutcome(payment: { reference: string }) {
    try {
      const tx = await this.call<PaystackTransaction>(
        'GET',
        `/transaction/verify/${encodeURIComponent(payment.reference)}`,
      );
      return outcomeOf(tx);
    } catch (err) {
      // "Transaction reference not found": the member never reached the page.
      if (err instanceof ProviderError && !err.retryable) return { status: 'pending' as const };
      throw err;
    }
  }

  async refund(request: RefundRequest) {
    try {
      await this.call<{ id?: number; status?: string }>('POST', '/refund', {
        transaction: request.providerPaymentId,
        amount: request.amount,
        // Our refund ID: Paystack refuses a repeat (409), so a retry never refunds twice.
        reference: request.refundId,
      });
    } catch (err) {
      // 409 = this refund already exists (an earlier attempt got through): nothing to do.
      if (!(err instanceof ProviderError && err.status === 409)) throw err;
    }
    // Paystack always queues refunds; refund.processed confirms them.
    return { providerRefundId: request.refundId, status: 'pending' as const };
  }
}
