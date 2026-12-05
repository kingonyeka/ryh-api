import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

import {
  type CreateVideoCheckoutInput,
  type CreateVideoCheckoutResult,
  type PaymentGateway,
  type VerifyVideoPaymentResult,
} from '../ports/payment.port';

export interface DefaultPaymentGatewayOptions {
  webhookSecret?: string;
  autoVerifyInNonProd?: boolean;
}

export class DefaultPaymentGateway implements PaymentGateway {
  private readonly webhookSecret: string | undefined;
  private readonly autoVerifyInNonProd: boolean;
  private readonly settledRefs = new Set<string>();

  constructor(options: DefaultPaymentGatewayOptions = {}) {
    this.webhookSecret = options.webhookSecret;
    this.autoVerifyInNonProd = options.autoVerifyInNonProd ?? false;
  }

  markSettled(providerReference: string): void {
    this.settledRefs.add(providerReference);
  }

  createCheckout(input: CreateVideoCheckoutInput): Promise<CreateVideoCheckoutResult> {
    const providerReference = `pay_vid_${randomUUID()}`;
    return Promise.resolve({
      providerReference,
      checkoutUrl: `/checkout/videos/${input.videoId}?purchaseId=${input.purchaseId}&ref=${providerReference}`,
    });
  }

  verifyPayment(providerReference: string): Promise<VerifyVideoPaymentResult> {
    const paid = this.settledRefs.has(providerReference) || this.autoVerifyInNonProd;
    return Promise.resolve({ paid, providerReference });
  }

  verifyWebhookSignature(rawBody: string, signatureHeader: string | undefined): boolean {
    if (!this.webhookSecret || !signatureHeader) return false;
    const provided = signatureHeader.startsWith('sha256=')
      ? signatureHeader.slice(7).trim()
      : signatureHeader.trim();
    const expected = createHmac('sha256', this.webhookSecret).update(rawBody).digest('hex');
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }
}
