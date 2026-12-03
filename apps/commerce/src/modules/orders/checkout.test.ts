import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { installments, payments } from '../../db/schema';
import { CommerceEvents } from '../../shared/events';
import {
  APP_URL,
  checkout,
  createProduct,
  createTestContext,
  eventCount,
  latestEvent,
  migrate,
  newKey,
  payFake,
} from '../../test/helpers';

const ctx = createTestContext();
const { app, db } = ctx;

beforeAll(() => migrate(ctx.database));
afterAll(() => ctx.database.close());

describe('GET /v1/products', () => {
  it('lists active products with a price, per currency', async () => {
    const product = await createProduct(db, { ngn: null });
    const all = await request(app)
      .get('/v1/products')
      .query({ kind: 'program', refId: product.refId });
    expect(all.body.currencies).toEqual(['NGN', 'USD']);
    expect(all.body.products).toEqual([
      expect.objectContaining({
        id: product.id,
        prices: [
          expect.objectContaining({ currency: 'USD', unitAmount: 10000, maxInstallments: 3 }),
        ],
      }),
    ]);
    const naira = await request(app)
      .get('/v1/products')
      .query({ currency: 'NGN', refId: product.refId });
    expect(naira.body.products).toEqual([]);
    expect((await request(app).get(`/v1/products/${product.slug}`)).body.id).toBe(product.id);
    expect((await request(app).get(`/v1/products/${product.id}`)).body.slug).toBe(product.slug);
    expect((await request(app).get('/v1/products/nope')).status).toBe(404);
  });
});

describe('POST /v1/checkout (pay in full)', () => {
  it('creates the order, sends the member to checkout, and confirms on payment', async () => {
    const product = await createProduct(db, { kind: 'consultation' });
    const lee = ctx.member('lee@example.com');
    const body = {
      currency: 'USD',
      items: [{ productId: product.id, metadata: { bookingId: 'b-123' } }],
    };
    const key = newKey();
    const { order, payment } = await checkout(app, lee.headers, body, key);
    expect(order).toMatchObject({
      status: 'pending_payment',
      total: 10000,
      amountDue: 10000,
      paymentPlan: 'full',
      installments: [expect.objectContaining({ number: 1, amount: 10000, status: 'pending' })],
    });
    expect(order.reference).toMatch(/^ORD-[A-Z2-9]{8}$/);
    expect(payment.checkoutUrl).toMatch(/^http:\/\/localhost:8000\/v1\/dev\/checkout\/PAY-/);

    // The same click twice: same order, no second checkout.
    const again = await request(app)
      .post('/v1/checkout')
      .set(lee.headers)
      .set('idempotency-key', key)
      .send(body);
    expect(again.status).toBe(201);
    expect(again.body.order.id).toBe(order.id);
    const different = await request(app)
      .post('/v1/checkout')
      .set(lee.headers)
      .set('idempotency-key', key)
      .send({ ...body, currency: 'NGN' });
    expect(different.body.code).toBe('idempotency_key_reused');

    // The fake checkout page sends the member back to the app.
    const paid = await payFake(app, payment.checkoutUrl);
    expect(paid.status).toBe(303);
    expect(paid.headers.location).toBe(`${APP_URL}/checkout/complete?order=${order.id}`);

    const view = await request(app).get(`/v1/orders/${order.id}`).set(lee.headers);
    expect(view.body).toMatchObject({
      status: 'paid',
      amountPaid: 10000,
      amountDue: 0,
      nextInstallment: null,
      pendingPayment: null,
      payments: [expect.objectContaining({ amount: 10000, installmentNumber: 1 })],
    });
    expect(view.body.payments[0].receiptNumber).toMatch(/^RYH-\d{4}-\d{6}$/);
    expect(view.body.lines[0].metadata).toEqual({ bookingId: 'b-123' });

    const confirmed = await latestEvent(db, CommerceEvents.orderConfirmed, order.id);
    expect(confirmed).toMatchObject({
      userId: lee.id,
      status: 'paid',
      lines: [
        expect.objectContaining({
          kind: 'consultation',
          refId: product.refId,
          metadata: { bookingId: 'b-123' },
        }),
      ],
    });
    expect(await latestEvent(db, CommerceEvents.orderPaid, order.id)).toBeDefined();
    expect(await latestEvent(db, CommerceEvents.paymentSucceeded, order.id)).toMatchObject({
      amount: 10000,
      installmentNumber: 1,
      receiptNumber: view.body.payments[0].receiptNumber,
    });

    // Paying again (a repeated webhook) changes nothing.
    await payFake(app, payment.checkoutUrl);
    expect(await eventCount(db, CommerceEvents.paymentSucceeded, order.id)).toBe(1);

    // Receipt: JSON, and a printable page.
    const receiptPath = `/v1/orders/${order.id}/payments/${payment.id}/receipt`;
    const receipt = await request(app).get(receiptPath).set(lee.headers);
    expect(receipt.body).toMatchObject({
      orderReference: order.reference,
      billedTo: 'lee@example.com',
      amountFormatted: '$100.00',
      installment: null,
    });
    const html = await request(app).get(receiptPath).query({ format: 'html' }).set(lee.headers);
    expect(html.headers['content-type']).toMatch(/text\/html/);
    expect(html.text).toContain(view.body.payments[0].receiptNumber);

    // Someone else's order looks like it doesn't exist.
    const other = ctx.member();
    expect((await request(app).get(`/v1/orders/${order.id}`).set(other.headers)).status).toBe(404);
    expect((await request(app).get(receiptPath).set(other.headers)).status).toBe(404);

    const list = await request(app).get('/v1/orders').set(lee.headers);
    expect(list.body).toMatchObject({
      total: 1,
      orders: [expect.objectContaining({ id: order.id })],
    });
  });

  it('records a declined card and lets the member try again', async () => {
    const product = await createProduct(db);
    const member = ctx.member();
    const { order, payment } = await checkout(app, member.headers, {
      currency: 'NGN',
      items: [{ productId: product.id }],
    });
    await payFake(app, payment.checkoutUrl, 'fail');
    expect(await latestEvent(db, CommerceEvents.paymentFailed, order.id)).toMatchObject({
      reason: 'Card declined (test)',
    });
    const retry = await request(app)
      .post(`/v1/orders/${order.id}/installments/1/pay`)
      .set(member.headers)
      .set('idempotency-key', newKey());
    expect(retry.status).toBe(200);
    expect(retry.body.payment.checkoutUrl).not.toBe(payment.checkoutUrl);
    await payFake(app, retry.body.payment.checkoutUrl);
    const view = await request(app).get(`/v1/orders/${order.id}`).set(member.headers);
    expect(view.body).toMatchObject({ status: 'paid', currency: 'NGN', total: 5_000_000 });
  });

  it('cancels an unpaid order (member) and releases it', async () => {
    const product = await createProduct(db);
    const member = ctx.member();
    const { order, payment } = await checkout(app, member.headers, {
      currency: 'USD',
      items: [{ productId: product.id }],
    });
    const cancelled = await request(app).post(`/v1/orders/${order.id}/cancel`).set(member.headers);
    expect(cancelled.body.status).toBe('cancelled');
    expect(await latestEvent(db, CommerceEvents.orderCancelled, order.id)).toMatchObject({
      reason: 'cancelled_by_member',
    });
    const twice = await request(app).post(`/v1/orders/${order.id}/cancel`).set(member.headers);
    expect(twice.body.code).toBe('order_not_cancellable');

    // Money arriving after all (the member paid in another tab) is honoured: the order reopens.
    await payFake(app, payment.checkoutUrl);
    const view = await request(app).get(`/v1/orders/${order.id}`).set(member.headers);
    expect(view.body.status).toBe('paid');
  });

  it('validates the request', async () => {
    const product = await createProduct(db, { ngn: null, maxInstallments: 1 });
    const other = await createProduct(db);
    const member = ctx.member();
    const post = (
      body: object,
      headers: Record<string, string> = { 'idempotency-key': newKey() },
    ) => request(app).post('/v1/checkout').set(member.headers).set(headers).send(body);

    expect(
      (await post({ currency: 'USD', items: [{ productId: product.id }] }, {})).body.code,
    ).toBe('idempotency_key_required');
    expect((await post({ currency: 'USD', items: [] })).status).toBe(400);
    expect(
      (await post({ currency: 'NGN', items: [{ productId: product.id }] })).body,
    ).toMatchObject({
      code: 'product_unavailable',
      productIds: [product.id],
    });
    expect(
      (await post({ currency: 'USD', items: [{ productId: product.id }], installments: 3 })).body,
    ).toMatchObject({ code: 'installments_not_allowed', maxInstallments: 1 });
    expect(
      (
        await post({
          currency: 'USD',
          items: [{ productId: product.id }, { productId: other.id }],
          installments: 3,
        })
      ).body.code,
    ).toBe('installments_not_allowed');
    const two = await post({
      currency: 'USD',
      items: [{ productId: product.id }, { productId: other.id }],
    });
    expect(two.body.order).toMatchObject({ total: 20000 });
    expect(two.body.order.lines).toHaveLength(2);

    // Staff can't check out; tokens from before the email claim must sign in again.
    const staff = ctx.staff(['orders:read']);
    expect((await request(app).post('/v1/checkout').set(staff.headers)).status).toBe(403);
    expect((await request(app).post('/v1/checkout')).status).toBe(400);
    const noEmail = ctx.auth.signer.sign({ id: member.id, type: 'client', permissions: [] }).token;
    const outdated = await request(app)
      .post('/v1/checkout')
      .set('authorization', `Bearer ${noEmail}`)
      .set('idempotency-key', newKey())
      .send({ currency: 'USD', items: [{ productId: product.id }] });
    expect(outdated.body.code).toBe('token_outdated');
  });
});

describe('installments (pay in 3)', () => {
  it('confirms on the first part, schedules the rest, and completes on the last', async () => {
    const product = await createProduct(db, { usd: 10000 });
    const member = ctx.member();
    const { order, payment } = await checkout(app, member.headers, {
      currency: 'USD',
      items: [{ productId: product.id }],
      installments: 3,
    });
    expect(order).toMatchObject({ paymentPlan: 'installments', installmentCount: 3 });
    expect(order.installments).toEqual([
      expect.objectContaining({ number: 1, amount: 3334 }),
      expect.objectContaining({ number: 2, amount: 3333, dueAt: null }),
      expect.objectContaining({ number: 3, amount: 3333, dueAt: null }),
    ]);

    await payFake(app, payment.checkoutUrl);
    const after1 = await request(app).get(`/v1/orders/${order.id}`).set(member.headers);
    expect(after1.body).toMatchObject({
      status: 'active',
      amountPaid: 3334,
      amountDue: 6666,
      nextInstallment: expect.objectContaining({ number: 2, status: 'pending' }),
    });
    const due2 = new Date(after1.body.installments[1].dueAt).getTime();
    const due3 = new Date(after1.body.installments[2].dueAt).getTime();
    expect(due2 - Date.now()).toBeGreaterThan(29 * 86_400_000);
    expect(due3 - due2).toBeCloseTo(30 * 86_400_000, -4);
    expect(await latestEvent(db, CommerceEvents.orderConfirmed, order.id)).toMatchObject({
      status: 'active',
    });
    expect(await latestEvent(db, CommerceEvents.orderPaid, order.id)).toBeUndefined();

    // Can't skip ahead.
    const skip = await request(app)
      .post(`/v1/orders/${order.id}/installments/3/pay`)
      .set(member.headers)
      .set('idempotency-key', newKey());
    expect(skip.body.code).toBe('installment_out_of_order');
    const paidAlready = await request(app)
      .post(`/v1/orders/${order.id}/installments/1/pay`)
      .set(member.headers)
      .set('idempotency-key', newKey());
    expect(paidAlready.body.code).toBe('installment_paid');

    const pay2 = await request(app)
      .post(`/v1/orders/${order.id}/installments/2/pay`)
      .set(member.headers)
      .set('idempotency-key', newKey());
    // Asking again reuses the open checkout.
    const pay2again = await request(app)
      .post(`/v1/orders/${order.id}/installments/2/pay`)
      .set(member.headers)
      .set('idempotency-key', newKey());
    expect(pay2again.body.payment.id).toBe(pay2.body.payment.id);
    await payFake(app, pay2.body.payment.checkoutUrl);

    const pay3 = await request(app)
      .post(`/v1/orders/${order.id}/installments/3/pay`)
      .set(member.headers)
      .set('idempotency-key', newKey());
    await payFake(app, pay3.body.payment.checkoutUrl);

    const done = await request(app).get(`/v1/orders/${order.id}`).set(member.headers);
    expect(done.body).toMatchObject({ status: 'paid', amountPaid: 10000, nextInstallment: null });
    expect(done.body.payments).toHaveLength(3);
    expect(await latestEvent(db, CommerceEvents.orderPaid, order.id)).toBeDefined();
    expect(await eventCount(db, CommerceEvents.paymentSucceeded, order.id)).toBe(3);

    const receipt = await request(app)
      .get(`/v1/orders/${order.id}/payments/${pay2.body.payment.id}/receipt`)
      .set(member.headers);
    expect(receipt.body.installment).toEqual({ number: 2, count: 3 });
    const notPaid = await request(app)
      .get(`/v1/orders/${order.id}/payments/${order.id}/receipt`)
      .set(member.headers);
    expect(notPaid.status).toBe(404);
  });

  it('refuses installments on an order that was never paid', async () => {
    const product = await createProduct(db);
    const member = ctx.member();
    const { order } = await checkout(app, member.headers, {
      currency: 'USD',
      items: [{ productId: product.id }],
      installments: 3,
    });
    const early = await request(app)
      .post(`/v1/orders/${order.id}/installments/2/pay`)
      .set(member.headers)
      .set('idempotency-key', newKey());
    expect(early.body.code).toBe('order_not_payable');
    const missing = await request(app)
      .post(`/v1/orders/${order.id}/installments/9/pay`)
      .set(member.headers)
      .set('idempotency-key', newKey());
    expect(missing.status).toBe(404);
    const [part] = await db.select().from(installments).where(eq(installments.orderId, order.id));
    expect(part).toBeDefined();
    const [attempt] = await db.select().from(payments).where(eq(payments.orderId, order.id));
    expect(attempt?.status).toBe('pending');
  });
});

describe('guest checkout (no account yet)', () => {
  const guest = { fullName: 'Tolu Adebayo', email: 'Tolu@Example.com', phone: '+1 (555) 014-2290' };

  it('pays as a guest, follows the order with a token, then it moves to the new account', async () => {
    const product = await createProduct(db, { kind: 'consultation' });
    const body = {
      currency: 'USD',
      items: [{ productId: product.id, metadata: { bookingId: 'b-guest' } }],
    };
    const noDetails = await request(app)
      .post('/v1/checkout')
      .set('idempotency-key', newKey())
      .send(body);
    expect(noDetails.body.code).toBe('guest_details_required');
    const badPhone = await request(app)
      .post('/v1/checkout')
      .set('idempotency-key', newKey())
      .send({ ...body, guest: { ...guest, phone: '555' } });
    expect(badPhone.status).toBe(400);

    const key = newKey();
    const res = await request(app)
      .post('/v1/checkout')
      .set('idempotency-key', key)
      .send({ ...body, guest });
    expect(res.status).toBe(201);
    expect(res.body.guestToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const orderId = res.body.order.id as string;
    const headers = { 'x-order-token': res.body.guestToken as string };
    // The same click again: the same order (and token).
    const again = await request(app)
      .post('/v1/checkout')
      .set('idempotency-key', key)
      .send({ ...body, guest });
    expect(again.body).toMatchObject({ order: { id: orderId }, guestToken: res.body.guestToken });

    expect((await request(app).get(`/v1/orders/${orderId}`)).status).toBe(404);
    expect(
      (await request(app).get(`/v1/orders/${orderId}`).set({ 'x-order-token': 'nope' })).status,
    ).toBe(404);
    await payFake(app, res.body.payment.checkoutUrl, 'fail');
    const retry = await request(app)
      .post(`/v1/orders/${orderId}/installments/1/pay`)
      .set(headers)
      .set('idempotency-key', newKey());
    expect(retry.status).toBe(200);
    await payFake(app, retry.body.payment.checkoutUrl);
    const synced = await request(app).post(`/v1/orders/${orderId}/sync`).set(headers);
    expect(synced.body.status).toBe('paid');
    const receipt = await request(app)
      .get(`/v1/orders/${orderId}/payments/${synced.body.payments[0].id}/receipt`)
      .set(headers);
    expect(receipt.body.billedTo).toBe('tolu@example.com');

    // The events say it's a guest, with their details for the new account.
    const confirmed = await latestEvent(db, CommerceEvents.orderConfirmed, orderId);
    expect(confirmed).toMatchObject({
      userId: null,
      email: 'tolu@example.com',
      guest: { fullName: 'Tolu Adebayo', phone: '+15550142290' },
      lines: [expect.objectContaining({ metadata: { bookingId: 'b-guest' } })],
    });

    // identity created the account: the order is theirs now.
    const userId = randomUUID();
    const event = {
      id: randomUUID(),
      type: 'identity.guest.provisioned.v1',
      source: 'identity',
      occurredAt: new Date().toISOString(),
      payload: { userId, orderId },
    };
    expect(await ctx.services.events.handle(event)).toBe('handled');
    expect(await ctx.services.events.handle(event)).toBe('duplicate');
    expect(
      await ctx.services.events.handle({
        ...event,
        id: randomUUID(),
        type: 'identity.user.updated.v1',
      }),
    ).toBe('ignored');
    expect(await ctx.services.events.handle({ ...event, id: randomUUID(), payload: {} })).toBe(
      'ignored',
    );
    const member = ctx.auth.signer.sign({
      id: userId,
      type: 'client',
      permissions: [],
      email: 'tolu@example.com',
    }).token;
    const mine = await request(app).get('/v1/orders').set('authorization', `Bearer ${member}`);
    expect(mine.body.orders.map((o: { id: string }) => o.id)).toEqual([orderId]);
    // Members' events say so.
    const memberOrder = await checkout(app, { authorization: `Bearer ${member}` }, body);
    await payFake(app, memberOrder.payment.checkoutUrl);
    expect(
      await latestEvent(db, CommerceEvents.orderConfirmed, memberOrder.order.id),
    ).toMatchObject({
      userId,
      guest: null,
    });
  });

  it('staff tokens are refused', async () => {
    const admin = ctx.staff(['orders:read']);
    const res = await request(app)
      .post('/v1/checkout')
      .set(admin.headers)
      .set('idempotency-key', newKey())
      .send({});
    expect(res.status).toBe(403);
    expect((await request(app).get(`/v1/orders/${randomUUID()}`).set(admin.headers)).status).toBe(
      403,
    );
  });
});
