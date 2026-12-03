import request from 'supertest';
import { eq } from 'drizzle-orm';
import { payments, webhookEvents } from '../../db/schema';
import { PaystackDriver } from '../../payments/paystack';
import { PaymentProviders } from '../../payments/providers';
import { StripeDriver } from '../../payments/stripe';
import { CommerceEvents } from '../../shared/events';
import {
  checkout,
  createProduct,
  createTestContext,
  eventCount,
  fakeFetch,
  latestEvent,
  migrate,
  newKey,
  paystackSignature,
  stripeSignatureAt,
} from '../../test/helpers';

/** Paystack transaction IDs are unique; tests share a database across runs. */
const uniqueId = () => Math.floor(Math.random() * 1e12);

// Real Stripe and Paystack drivers; only their HTTP calls are faked.
const http = fakeFetch();
const stripe = new StripeDriver('sk_test', 'whsec_test', http.fn);
const paystack = new PaystackDriver('sk_paystack', http.fn);
const ctx = createTestContext({
  providers: new PaymentProviders({ USD: stripe, NGN: paystack }, { stripe, paystack }),
});
const { app, db } = ctx;

beforeAll(() => migrate(ctx.database));
afterAll(() => ctx.database.close());

const stripeWebhook = (payload: object) => {
  const body = JSON.stringify(payload);
  return request(app)
    .post('/v1/webhooks/stripe')
    .set('content-type', 'application/json')
    .set('stripe-signature', stripeSignatureAt(body, 'whsec_test'))
    .send(body);
};
const paystackWebhook = (payload: object) => {
  const body = JSON.stringify(payload);
  return request(app)
    .post('/v1/webhooks/paystack')
    .set('content-type', 'application/json')
    .set('x-paystack-signature', paystackSignature(body))
    .send(body);
};

async function stripeOrder(installments = 1) {
  const product = await createProduct(db, { usd: 9000 });
  const member = ctx.member();
  // Embedded Checkout (the default): Stripe answers with a client secret, no URL.
  http.reply(200, { id: `cs_${newKey()}`, client_secret: `cs_secret_${newKey()}` });
  const { order, payment } = await checkout(app, member.headers, {
    currency: 'USD',
    items: [{ productId: product.id }],
    installments,
  });
  expect(payment).toMatchObject({ mode: 'embedded', checkoutUrl: null });
  const row = await db.query.payments.findFirst({ where: eq(payments.id, payment.id) });
  return { member, order, payment: row! };
}

describe('Stripe webhooks', () => {
  it('confirms the order on checkout.session.completed, once', async () => {
    const { member, order, payment } = await stripeOrder();
    expect(payment).toMatchObject({
      provider: 'stripe',
      checkoutUrl: null,
      clientSecret: expect.stringMatching(/^cs_secret_/),
    });
    const event = {
      id: `evt_${newKey()}`,
      type: 'checkout.session.completed',
      data: {
        object: {
          id: payment.providerCheckoutId,
          client_reference_id: payment.reference,
          payment_status: 'paid',
          payment_intent: 'pi_123',
          amount_total: 9000,
          currency: 'usd',
        },
      },
    };
    const first = await stripeWebhook(event);
    expect(first.body).toEqual({ received: true, duplicate: false });
    const repeat = await stripeWebhook(event);
    expect(repeat.body).toEqual({ received: true, duplicate: true });

    const view = await request(app).get(`/v1/orders/${order.id}`).set(member.headers);
    expect(view.body.status).toBe('paid');
    expect(await eventCount(db, CommerceEvents.orderConfirmed, order.id)).toBe(1);
    const saved = await db.query.payments.findFirst({ where: eq(payments.id, payment.id) });
    expect(saved?.providerPaymentId).toBe('pi_123');
  });

  it('refuses forged webhooks and acknowledges unknown payments', async () => {
    const forged = await request(app)
      .post('/v1/webhooks/stripe')
      .set('content-type', 'application/json')
      .set('stripe-signature', 't=1,v1=00')
      .send('{"id":"evt_x"}');
    expect(forged.status).toBe(400);
    expect(forged.body.code).toBe('webhook_signature_invalid');
    expect((await request(app).post('/v1/webhooks/square').send({})).body.code).toBe(
      'webhook_invalid',
    );
    expect((await request(app).post('/v1/webhooks/fake').send({})).status).toBe(404);

    const stranger = await stripeWebhook({
      id: `evt_${newKey()}`,
      type: 'checkout.session.completed',
      data: { object: { id: 'cs_unknown', payment_status: 'paid' } },
    });
    expect(stranger.status).toBe(200);
  });

  it('marks a payment for the wrong amount as failed, not paid', async () => {
    const { order, payment } = await stripeOrder();
    await stripeWebhook({
      id: `evt_${newKey()}`,
      type: 'checkout.session.completed',
      data: {
        object: {
          id: payment.providerCheckoutId,
          payment_status: 'paid',
          amount_total: 1,
          currency: 'usd',
        },
      },
    });
    const saved = await db.query.payments.findFirst({ where: eq(payments.id, payment.id) });
    expect(saved).toMatchObject({
      status: 'failed',
      failureReason: expect.stringContaining('Amount mismatch'),
    });
    expect(await latestEvent(db, CommerceEvents.orderConfirmed, order.id)).toBeUndefined();
  });

  it('expires and cancels on checkout.session.expired', async () => {
    const { order, payment } = await stripeOrder();
    await stripeWebhook({
      id: `evt_${newKey()}`,
      type: 'checkout.session.expired',
      data: { object: { id: payment.providerCheckoutId } },
    });
    expect(await latestEvent(db, CommerceEvents.orderCancelled, order.id)).toMatchObject({
      reason: 'checkout_expired',
    });
  });

  it('lets a webhook be retried when handling it failed', async () => {
    const { payment } = await stripeOrder();
    const event = {
      id: `evt_${newKey()}`,
      type: 'checkout.session.completed',
      data: {
        object: {
          id: payment.providerCheckoutId,
          payment_status: 'paid',
          amount_total: 9000,
          currency: 'usd',
        },
      },
    };
    const spy = jest
      .spyOn(ctx.services.processor, 'apply')
      .mockRejectedValueOnce(new Error('database blip'));
    expect((await stripeWebhook(event)).status).toBe(500);
    spy.mockRestore();
    expect(
      await db.query.webhookEvents.findFirst({ where: eq(webhookEvents.eventId, event.id) }),
    ).toBeUndefined();
    expect((await stripeWebhook(event)).body.duplicate).toBe(false);
  });
});

describe('Paystack (NGN)', () => {
  it('confirms on charge.success, refunds by webhook', async () => {
    const product = await createProduct(db, { ngn: 2_500_000 });
    const member = ctx.member();
    http.reply(200, {
      status: true,
      data: { authorization_url: 'https://checkout.paystack.com/x' },
    });
    const { order, payment } = await checkout(app, member.headers, {
      currency: 'NGN',
      items: [{ productId: product.id }],
    });
    const row = (await db.query.payments.findFirst({ where: eq(payments.id, payment.id) }))!;
    expect(row).toMatchObject({ provider: 'paystack', providerCheckoutId: row.reference });

    await paystackWebhook({
      event: 'charge.success',
      data: {
        id: uniqueId(),
        reference: row.reference,
        amount: 2_500_000,
        currency: 'NGN',
        status: 'success',
      },
    });
    expect((await request(app).get(`/v1/orders/${order.id}`).set(member.headers)).body.status).toBe(
      'paid',
    );

    // Staff refund: Paystack queues it, the webhook completes it.
    const staff = ctx.staff(['orders:read', 'orders:refund']);
    http.reply(200, { status: true, data: { id: 5, status: 'pending' } });
    const refund = await request(app)
      .post(`/v1/admin/orders/${order.id}/refunds`)
      .set(staff.headers)
      .set('idempotency-key', newKey())
      .send({ paymentId: payment.id, reason: 'Member asked' });
    expect(refund.status).toBe(201);
    expect(refund.body.refunds[0]).toMatchObject({ status: 'pending', amount: 2_500_000 });
    expect(refund.body.status).toBe('paid');

    await paystackWebhook({
      event: 'refund.processed',
      data: {
        refund_reference: refund.body.refunds[0].id,
        transaction_reference: row.reference,
        status: 'processed',
      },
    });
    const after = await request(app).get(`/v1/admin/orders/${order.id}`).set(staff.headers);
    expect(after.body).toMatchObject({ status: 'refunded', amountRefunded: 2_500_000 });
    expect(await latestEvent(db, CommerceEvents.orderRefunded, order.id)).toBeDefined();
    expect(await latestEvent(db, CommerceEvents.refundSucceeded, order.id)).toMatchObject({
      fullyRefunded: true,
    });
  });

  it('matches a refund by its payment when the refund reference is missing', async () => {
    const product = await createProduct(db, { ngn: 1_000_000 });
    const member = ctx.member();
    http.reply(200, {
      status: true,
      data: { authorization_url: 'https://checkout.paystack.com/y' },
    });
    const { order, payment } = await checkout(app, member.headers, {
      currency: 'NGN',
      items: [{ productId: product.id }],
    });
    const row = (await db.query.payments.findFirst({ where: eq(payments.id, payment.id) }))!;
    await paystackWebhook({
      event: 'charge.success',
      data: {
        id: uniqueId(),
        reference: row.reference,
        amount: 1_000_000,
        currency: 'NGN',
        status: 'success',
      },
    });
    const staff = ctx.staff(['orders:read', 'orders:refund']);
    http.reply(200, { status: true, data: { id: 6, status: 'pending' } });
    await request(app)
      .post(`/v1/admin/orders/${order.id}/refunds`)
      .set(staff.headers)
      .set('idempotency-key', newKey())
      .send({ paymentId: payment.id, amount: 400_000, reason: 'Partial goodwill' });
    await paystackWebhook({
      event: 'refund.failed',
      data: { id: uniqueId(), transaction_reference: row.reference, status: 'failed' },
    });
    const after = await request(app).get(`/v1/admin/orders/${order.id}`).set(staff.headers);
    expect(after.body.refunds[0]).toMatchObject({ status: 'failed', amount: 400_000 });
    expect(after.body.status).toBe('paid');
    // Unknown refunds are acknowledged without changing anything.
    expect(
      (
        await paystackWebhook({
          event: 'refund.processed',
          data: { refund_reference: `nope-${uniqueId()}`, status: 'processed' },
        })
      ).status,
    ).toBe(200);
  });

  it('cancels the order if the provider is down at checkout', async () => {
    const product = await createProduct(db);
    const member = ctx.member();
    http.reply(503, 'unavailable');
    const res = await request(app)
      .post('/v1/checkout')
      .set(member.headers)
      .set('idempotency-key', newKey())
      .send({ currency: 'NGN', items: [{ productId: product.id }] });
    expect(res.status).toBe(502);
    expect(res.body).toMatchObject({ code: 'payment_provider_unavailable', retryable: true });
    const orders = await request(app).get('/v1/orders').set(member.headers);
    expect(orders.body.orders[0]).toMatchObject({ status: 'cancelled' });
  });
});
