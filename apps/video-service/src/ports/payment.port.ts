export interface CreateVideoCheckoutInput {
  purchaseId: string;
  userId: string;
  videoId: string;
  videoTitle: string;
  amountCents: number;
  currency: string;
}

export interface CreateVideoCheckoutResult {
  providerReference: string;
  checkoutUrl: string;
}

export interface VerifyVideoPaymentResult {
  paid: boolean;
  providerReference: string;
}

export interface PaymentGateway {
  createCheckout(input: CreateVideoCheckoutInput): Promise<CreateVideoCheckoutResult>;
  verifyPayment(providerReference: string): Promise<VerifyVideoPaymentResult>;
  verifyWebhookSignature(rawBody: string, signatureHeader: string | undefined): boolean;
}

export const PAYMENT_GATEWAY = Symbol('PAYMENT_GATEWAY');
