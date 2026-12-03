import { fakeFetch, paystackSignature, stripeSignatureAt } from '../test/helpers';
import { FakeDriver, signFakeWebhook } from './fake';
import { PaystackDriver } from './paystack';
import { createProviders } from './providers';
import { STRIPE_API_VERSION, StripeDriver } from './stripe';
import { ProviderError } from './types';

const NOW = 1_800_000_000_000;
const request = {
  reference: 'PAY-ABC',
  amount: 3334,
  currency: 'USD' as const,
  email: 'lee@example.com',
  description: 'Program · installment 1 of 3',
  successUrl: 'https://app.test/checkout/complete?order=o1',
  cancelUrl: 'https://app.test/checkout/cancelled?order=o1',
  expiresAt: new Date(NOW + 30 * 60_000),
  metadata: { orderId: 'o1', paymentId: 'p1' },
};

const stripeSignature = (body: string, secret = 'whsec_test', t = NOW / 1000) =>
  stripeSignatureAt(body, secret, t);

describe('Stripe', () => {
  const make = () => {
    const fetch = fakeFetch();
    return {
      fetch,
      stripe: new StripeDriver('sk_test', 'whsec_test', fetch.fn, () => NOW, 'hosted_page'),
    };
  };

  it('creates a hosted checkout session (form-encoded, idempotent)', async () => {
    const { fetch, stripe } = make();
    fetch.reply(200, { id: 'cs_1', url: 'https://checkout.stripe.com/c/cs_1' });
    expect(await stripe.createCheckout(request)).toEqual({
      providerCheckoutId: 'cs_1',
      mode: 'redirect',
      checkoutUrl: 'https://checkout.stripe.com/c/cs_1',
      clientSecret: null,
    });
    const { url, init } = fetch.calls[0]!;
    expect(url).toBe('https://api.stripe.com/v1/checkout/sessions');
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer sk_test');
    expect(headers['Idempotency-Key']).toBe('checkout-PAY-ABC');
    expect(headers['Stripe-Version']).toBe(STRIPE_API_VERSION);
    const form = new URLSearchParams(init.body as string);
    expect(Object.fromEntries(form)).toMatchObject({
      mode: 'payment',
      ui_mode: 'hosted_page',
      success_url: 'https://app.test/checkout/complete?order=o1',
      customer_email: 'lee@example.com',
      client_reference_id: 'PAY-ABC',
      'line_items[0][price_data][currency]': 'usd',
      'line_items[0][price_data][unit_amount]': '3334',
      'metadata[orderId]': 'o1',
      'payment_intent_data[metadata][reference]': 'PAY-ABC',
    });
    // At least 31 minutes ahead (Stripe's minimum is 30).
    expect(Number(form.get('expires_at'))).toBe(NOW / 1000 + 31 * 60);
  });

  it('creates an embedded checkout session (client secret, return URL)', async () => {
    const fetch = fakeFetch();
    const stripe = new StripeDriver('sk_test', 'whsec_test', fetch.fn, () => NOW);
    fetch.reply(200, { id: 'cs_2', client_secret: 'cs_2_secret_x', url: null });
    expect(await stripe.createCheckout(request)).toEqual({
      providerCheckoutId: 'cs_2',
      mode: 'embedded',
      checkoutUrl: null,
      clientSecret: 'cs_2_secret_x',
    });
    const form = Object.fromEntries(new URLSearchParams(fetch.calls[0]!.init.body as string));
    expect(form).toMatchObject({
      ui_mode: 'embedded_page',
      return_url: 'https://app.test/checkout/complete?order=o1',
    });
    expect(form.success_url).toBeUndefined();
    expect(form.cancel_url).toBeUndefined();
    fetch.reply(200, { id: 'cs_3', client_secret: null });
    await expect(stripe.createCheckout(request)).rejects.toThrow(/client secret/);
  });

  it('reports errors, and whether to retry', async () => {
    const { fetch, stripe } = make();
    fetch.reply(400, { error: { message: 'bad amount' } });
    await expect(stripe.createCheckout(request)).rejects.toMatchObject({
      message: 'Stripe answered 400: bad amount',
      retryable: false,
      status: 400,
    });
    fetch.reply(503, 'down');
    await expect(stripe.createCheckout(request)).rejects.toMatchObject({ retryable: true });
    fetch.reply(200, { id: 'cs_2' });
    await expect(stripe.createCheckout(request)).rejects.toBeInstanceOf(ProviderError);
  });

  it('checks webhook signatures and their age', () => {
    const { stripe } = make();
    const body = JSON.stringify({
      id: 'evt_1',
      type: 'customer.created',
      data: { object: { id: 'x' } },
    });
    const ok = stripe.parseWebhook(Buffer.from(body), {
      'stripe-signature': stripeSignature(body),
    });
    expect(ok).toEqual({ eventId: 'evt_1', type: 'ignored', providerType: 'customer.created' });
    const bad = [
      undefined,
      'nonsense',
      stripeSignature(body, 'whsec_other'),
      stripeSignature(body, 'whsec_test', NOW / 1000 - 301),
      stripeSignature(`${body} `),
    ];
    for (const header of bad) {
      expect(() => stripe.parseWebhook(Buffer.from(body), { 'stripe-signature': header })).toThrow(
        expect.objectContaining({ code: 'webhook_signature_invalid' }),
      );
    }
  });

  it('turns events into payment and refund outcomes', () => {
    const { stripe } = make();
    const parse = (type: string, object: object) => {
      const body = JSON.stringify({ id: `evt_${type}`, type, data: { object } });
      return stripe.parseWebhook(Buffer.from(body), { 'stripe-signature': stripeSignature(body) });
    };
    const session = {
      id: 'cs_1',
      client_reference_id: 'PAY-ABC',
      amount_total: 3334,
      currency: 'usd',
    };
    expect(
      parse('checkout.session.completed', {
        ...session,
        payment_status: 'paid',
        payment_intent: 'pi_1',
      }),
    ).toEqual({
      eventId: 'evt_checkout.session.completed',
      type: 'payment',
      match: { providerCheckoutId: 'cs_1', reference: 'PAY-ABC' },
      outcome: { status: 'succeeded', providerPaymentId: 'pi_1', amount: 3334, currency: 'USD' },
    });
    expect(
      parse('checkout.session.completed', { ...session, payment_status: 'unpaid' }),
    ).toMatchObject({
      outcome: { status: 'pending' },
    });
    expect(parse('checkout.session.async_payment_failed', session)).toMatchObject({
      outcome: { status: 'failed' },
    });
    expect(parse('checkout.session.expired', session)).toMatchObject({
      outcome: { status: 'expired' },
    });
    expect(parse('refund.updated', { id: 're_1', status: 'succeeded' })).toMatchObject({
      type: 'refund',
      providerRefundId: 're_1',
      status: 'succeeded',
    });
    expect(
      parse('refund.failed', {
        id: 're_1',
        status: 'failed',
        failure_reason: 'expired_or_canceled_card',
      }),
    ).toMatchObject({
      status: 'failed',
      reason: 'expired_or_canceled_card',
    });
    expect(parse('refund.created', { id: 're_1', status: 'pending' })).toMatchObject({
      type: 'ignored',
    });
  });

  it('asks for a session and makes refunds', async () => {
    const { fetch, stripe } = make();
    expect(await stripe.fetchOutcome({ reference: 'x', providerCheckoutId: null })).toEqual({
      status: 'pending',
    });
    fetch.reply(200, { id: 'cs_1', status: 'expired', payment_status: 'unpaid' });
    expect(await stripe.fetchOutcome({ reference: 'x', providerCheckoutId: 'cs_1' })).toEqual({
      status: 'expired',
    });
    expect(fetch.calls[0]!.url).toBe('https://api.stripe.com/v1/checkout/sessions/cs_1');
    fetch.reply(200, { id: 'cs_1', status: 'open', payment_status: 'unpaid' });
    expect(await stripe.fetchOutcome({ reference: 'x', providerCheckoutId: 'cs_1' })).toEqual({
      status: 'pending',
    });

    fetch.reply(200, { id: 're_1', status: 'succeeded' });
    expect(
      await stripe.refund({
        refundId: 'r1',
        providerPaymentId: 'pi_1',
        reference: 'PAY-ABC',
        amount: 100,
        currency: 'USD',
      }),
    ).toEqual({ providerRefundId: 're_1', status: 'succeeded' });
    const call = fetch.calls.at(-1)!;
    expect((call.init.headers as Record<string, string>)['Idempotency-Key']).toBe('refund-r1');
    expect(new URLSearchParams(call.init.body as string).get('payment_intent')).toBe('pi_1');
    fetch.reply(200, { id: 're_2', status: 'pending' });
    expect(
      (
        await stripe.refund({
          refundId: 'r2',
          providerPaymentId: 'pi_1',
          reference: 'x',
          amount: 1,
          currency: 'USD',
        })
      ).status,
    ).toBe('pending');
  });
});

describe('Paystack', () => {
  const make = () => {
    const fetch = fakeFetch();
    return { fetch, paystack: new PaystackDriver('sk_paystack', fetch.fn) };
  };

  it('initializes a transaction with our reference', async () => {
    const { fetch, paystack } = make();
    fetch.reply(200, {
      status: true,
      data: { authorization_url: 'https://checkout.paystack.com/abc', reference: 'PAY-ABC' },
    });
    expect(await paystack.createCheckout({ ...request, currency: 'NGN' })).toEqual({
      providerCheckoutId: 'PAY-ABC',
      mode: 'redirect',
      clientSecret: null,
      checkoutUrl: 'https://checkout.paystack.com/abc',
    });
    const { url, init } = fetch.calls[0]!;
    expect(url).toBe('https://api.paystack.co/transaction/initialize');
    expect(JSON.parse(init.body as string)).toMatchObject({
      email: 'lee@example.com',
      amount: 3334,
      currency: 'NGN',
      reference: 'PAY-ABC',
      callback_url: request.successUrl,
      metadata: { orderId: 'o1', cancel_action: request.cancelUrl },
    });
    fetch.reply(400, { status: false, message: 'Duplicate Transaction Reference' });
    await expect(paystack.createCheckout({ ...request, currency: 'NGN' })).rejects.toMatchObject({
      retryable: false,
    });
    fetch.reply(200, { status: true, data: {} });
    await expect(paystack.createCheckout({ ...request, currency: 'NGN' })).rejects.toBeInstanceOf(
      ProviderError,
    );
  });

  it('checks signatures and reads charge and refund events', () => {
    const { paystack } = make();
    const parse = (payload: object, signature?: string) => {
      const body = JSON.stringify(payload);
      return paystack.parseWebhook(Buffer.from(body), {
        'x-paystack-signature': signature ?? paystackSignature(body),
      });
    };
    expect(
      parse({
        event: 'charge.success',
        data: { id: 9, reference: 'PAY-ABC', amount: 3334, currency: 'NGN', status: 'success' },
      }),
    ).toEqual({
      eventId: 'charge.success:9:success',
      type: 'payment',
      match: { reference: 'PAY-ABC' },
      outcome: { status: 'succeeded', providerPaymentId: 'PAY-ABC', amount: 3334, currency: 'NGN' },
    });
    expect(
      parse({
        event: 'refund.processed',
        data: { refund_reference: 'r1', transaction_reference: 'PAY-ABC', status: 'processed' },
      }),
    ).toMatchObject({
      type: 'refund',
      providerRefundId: 'r1',
      providerPaymentReference: 'PAY-ABC',
      status: 'succeeded',
    });
    expect(
      parse({ event: 'refund.failed', data: { refund_reference: 'r1', status: 'failed' } }),
    ).toMatchObject({
      status: 'failed',
    });
    expect(parse({ event: 'transfer.success', data: { id: 1 } })).toMatchObject({
      type: 'ignored',
    });
    expect(() => parse({ event: 'charge.success', data: {} }, 'forged')).toThrow(
      expect.objectContaining({ code: 'webhook_signature_invalid' }),
    );
  });

  it('verifies transactions and queues refunds (409 = already queued)', async () => {
    const { fetch, paystack } = make();
    fetch.reply(200, {
      status: true,
      data: { status: 'success', reference: 'PAY-ABC', amount: 10, currency: 'NGN' },
    });
    expect(await paystack.fetchOutcome({ reference: 'PAY-ABC' })).toMatchObject({
      status: 'succeeded',
    });
    expect(fetch.calls[0]!.url).toBe('https://api.paystack.co/transaction/verify/PAY-ABC');
    fetch.reply(200, { status: true, data: { status: 'failed', gateway_response: 'Declined' } });
    expect(await paystack.fetchOutcome({ reference: 'x' })).toEqual({
      status: 'failed',
      reason: 'Declined',
    });
    fetch.reply(200, { status: true, data: { status: 'abandoned' } });
    expect(await paystack.fetchOutcome({ reference: 'x' })).toEqual({ status: 'pending' });
    fetch.reply(400, { status: false, message: 'Transaction reference not found' });
    expect(await paystack.fetchOutcome({ reference: 'x' })).toEqual({ status: 'pending' });
    fetch.reply(502, 'gateway');
    await expect(paystack.fetchOutcome({ reference: 'x' })).rejects.toMatchObject({
      retryable: true,
    });

    const refund = {
      refundId: 'r1',
      providerPaymentId: 'PAY-ABC',
      reference: 'PAY-ABC',
      amount: 5,
      currency: 'NGN' as const,
    };
    fetch.reply(200, { status: true, data: { id: 1, status: 'pending' } });
    expect(await paystack.refund(refund)).toEqual({ providerRefundId: 'r1', status: 'pending' });
    expect(JSON.parse(fetch.calls.at(-1)!.init.body as string)).toEqual({
      transaction: 'PAY-ABC',
      amount: 5,
      reference: 'r1',
    });
    fetch.reply(409, { status: false, message: 'Duplicate reference' });
    expect(await paystack.refund(refund)).toMatchObject({ status: 'pending' });
    fetch.reply(400, { status: false, message: 'Amount too large' });
    await expect(paystack.refund(refund)).rejects.toMatchObject({ status: 400 });
  });
});

describe('fake provider and wiring', () => {
  it('signs its own webhooks and remembers outcomes', async () => {
    const fake = new FakeDriver('http://localhost:8000');
    const body = JSON.stringify({ eventId: 'e1', type: 'ignored', providerType: 'x' });
    expect(
      fake.parseWebhook(Buffer.from(body), { 'x-fake-signature': signFakeWebhook(body) }),
    ).toMatchObject({
      eventId: 'e1',
    });
    expect(() => fake.parseWebhook(Buffer.from(body), {})).toThrow();
    expect(await fake.fetchOutcome({ reference: 'r' })).toEqual({ status: 'pending' });
    expect(
      await fake.refund({
        refundId: 'r1',
        providerPaymentId: 'p',
        reference: 'r',
        amount: 1,
        currency: 'USD',
      }),
    ).toEqual({
      providerRefundId: 'fake_refund_r1',
      status: 'succeeded',
    });
  });

  it('routes African countries to Paystack in their currency, everyone else to USD', () => {
    const providers = createProviders({
      PAYMENT_PROVIDER_USD: 'stripe',
      PAYMENT_PROVIDER_NGN: 'paystack',
      STRIPE_SECRET_KEY: 'sk',
      STRIPE_WEBHOOK_SECRET: 'wh',
      STRIPE_PUBLISHABLE_KEY: 'pk_test',
      PAYSTACK_SECRET_KEY: 'sk_ps',
      PAYSTACK_COUNTRIES: { NG: 'NGN', GH: 'GHS' },
      PUBLIC_API_URL: 'http://localhost:8000',
    });
    expect(providers.currencies()).toEqual(['GHS', 'NGN', 'USD']);
    expect(providers.currenciesFor('ng')).toEqual(['NGN', 'USD']);
    expect(providers.currenciesFor('GH')).toEqual(['GHS', 'USD']);
    expect(providers.currenciesFor('KE')).toEqual(['USD']);
    expect(providers.currenciesFor(undefined)).toEqual(['USD']);
    expect(providers.route('gh', 'GHS')).toEqual({
      country: 'GH',
      currency: 'GHS',
      provider: 'paystack',
    });
    expect(providers.stripePublishableKey).toBe('pk_test');
  });

  it('picks a driver per currency', () => {
    const providers = createProviders({
      PAYMENT_PROVIDER_USD: 'stripe',
      PAYMENT_PROVIDER_NGN: 'off',
      STRIPE_SECRET_KEY: 'sk',
      STRIPE_WEBHOOK_SECRET: 'wh',
      PAYSTACK_SECRET_KEY: undefined,
      PUBLIC_API_URL: 'http://localhost:8000',
    });
    expect(providers.currencies()).toEqual(['USD']);
    expect(providers.forCurrency('USD').name).toBe('stripe');
    expect(() => providers.forCurrency('NGN')).toThrow(
      expect.objectContaining({ code: 'currency_not_supported' }),
    );
    expect(providers.byProvider('paystack')).toBeUndefined();
    expect(providers.fake).toBeUndefined();
  });
});
