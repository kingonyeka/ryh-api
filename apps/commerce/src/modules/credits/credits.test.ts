import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { credits, installments, prices, products } from '../../db/schema';
import { createProviders } from '../../payments/providers';
import {
  checkout,
  createProduct,
  createTestContext,
  migrate,
  newKey,
  payFake,
} from '../../test/helpers';

const ctx = createTestContext({
  providers: createProviders({
    PAYMENT_PROVIDER_USD: 'fake',
    PAYMENT_PROVIDER_NGN: 'fake',
    PAYSTACK_COUNTRIES: { NG: 'NGN', GH: 'GHS' },
    PUBLIC_API_URL: 'http://localhost:8000',
    STRIPE_SECRET_KEY: undefined,
    STRIPE_WEBHOOK_SECRET: undefined,
    PAYSTACK_SECRET_KEY: undefined,
  }),
});
const { app, db } = ctx;

beforeAll(() => migrate(ctx.database));
afterAll(() => ctx.database.close());

/** A program at $1,497 or 3 × $549, and a $149 consultation whose fee counts toward it. */
async function programAndConsultation() {
  const program = await createProduct(db, { usd: 149700, ngn: 75_000_000 });
  await db.update(prices).set({ installmentAmount: 54900 }).where(eq(prices.productId, program.id));
  const consultation = await createProduct(db, { kind: 'consultation', usd: 14900 });
  await db
    .update(products)
    .set({ creditFor: [program.slug] })
    .where(eq(products.id, consultation.id));
  await db.update(prices).set({ maxInstallments: 1 }).where(eq(prices.productId, consultation.id));
  return { program, consultation };
}

const quote = (headers: Record<string, string>, query: Record<string, string | number>) =>
  request(app).get('/v1/checkout/quote').set(headers).query(query);

async function payConsultation(member: { headers: Record<string, string> }, productId: string) {
  const { order, payment } = await checkout(app, member.headers, {
    currency: 'USD',
    items: [{ productId }],
  });
  await payFake(app, payment.checkoutUrl);
  return order;
}

describe('prices by country', () => {
  it('Nigeria pays in naira (Paystack), Ghana and Kenya in USD (Stripe) without a local price', async () => {
    const { program } = await programAndConsultation();
    const anon = {};
    const ng = await quote(anon, { productId: program.id, country: 'ng' });
    expect(ng.body).toMatchObject({
      currency: 'NGN',
      country: 'NG',
      provider: 'fake',
      checkoutMode: 'redirect',
      total: 75_000_000,
      dueToday: 75_000_000,
    });
    // Ghana is a Paystack country, but this product has no cedi price: USD.
    expect((await quote(anon, { productId: program.id, country: 'GH' })).body.currency).toBe('USD');
    expect((await quote(anon, { productId: program.id, country: 'KE' })).body.currency).toBe('USD');
    expect((await quote(anon, { productId: program.id })).body.currency).toBe('USD');
    // With a cedi price, Ghana pays in cedis.
    await db.insert(prices).values({
      productId: program.id,
      currency: 'GHS',
      unitAmount: 2_000_000,
      maxInstallments: 1,
    });
    expect((await quote(anon, { productId: program.id, country: 'GH' })).body).toMatchObject({
      currency: 'GHS',
      total: 2_000_000,
    });
    // Asking for a currency still works.
    expect(
      (await quote(anon, { productId: program.id, country: 'NG', currency: 'USD' })).body.currency,
    ).toBe('USD');
    expect((await quote(anon, { productId: randomUUID() })).body.code).toBe('product_unavailable');

    const member = ctx.member();
    const { order } = await checkout(app, member.headers, {
      country: 'NG',
      items: [{ productId: program.id }],
    });
    expect(order).toMatchObject({ currency: 'NGN', country: 'NG' });
  });

  it('"3 payments of $549": a fixed installment price, more than paying in full', async () => {
    const { program } = await programAndConsultation();
    const three = await quote({}, { productId: program.id, installments: 3 });
    expect(three.body).toMatchObject({
      currency: 'USD',
      installments: 3,
      subtotal: 164700,
      total: 164700,
      dueToday: 54900,
      schedule: [
        { number: 1, amount: 54900 },
        { number: 2, amount: 54900 },
        { number: 3, amount: 54900 },
      ],
    });
    const two = await quote({}, { productId: program.id, installments: 2 });
    expect(two.status).toBe(400);
    expect(two.body.code).toBe('installments_not_allowed');

    const member = ctx.member();
    const { order } = await checkout(app, member.headers, {
      currency: 'USD',
      installments: 3,
      items: [{ productId: program.id }],
    });
    expect(order).toMatchObject({ subtotal: 164700, total: 164700, creditApplied: 0 });
    expect(order.installments.map((p) => (p as unknown as { amount: number }).amount)).toEqual([
      54900, 54900, 54900,
    ]);
  });
});

describe('credits', () => {
  it('the consultation fee becomes a credit toward the program, used on the first payment', async () => {
    const { program, consultation } = await programAndConsultation();
    const member = ctx.member();
    expect((await request(app).get('/v1/credits').set(member.headers)).body.credits).toEqual([]);

    const consultationOrder = await payConsultation(member, consultation.id);
    const wallet = await request(app).get('/v1/credits').set(member.headers);
    expect(wallet.body.credits).toEqual([
      expect.objectContaining({
        currency: 'USD',
        amount: 14900,
        remaining: 14900,
        status: 'active',
        appliesTo: [{ slug: program.slug, name: program.name }],
      }),
    ]);
    // Paying again for the same order grants nothing more.
    const order = await ctx.services.orders.get(member.id, consultationOrder.id);
    expect(order.status).toBe('paid');

    // Not for other products, not for guests, not in another currency.
    const other = await createProduct(db);
    expect((await quote(member.headers, { productId: other.id })).body.credit).toEqual({
      available: 0,
      applied: 0,
    });
    expect((await quote({}, { productId: program.id })).body.credit.applied).toBe(0);
    expect(
      (await quote(member.headers, { productId: program.id, country: 'NG' })).body.credit.applied,
    ).toBe(0);

    const q = await quote(member.headers, { productId: program.id, installments: 3 });
    expect(q.body).toMatchObject({
      credit: { available: 14900, applied: 14900 },
      subtotal: 164700,
      total: 149800,
      dueToday: 40000,
    });
    expect(
      (await quote(member.headers, { productId: program.id, useCredit: 'false' })).body.credit,
    ).toEqual({ available: 14900, applied: 0 });

    // Checkout reserves it; cancelling gives it back.
    const first = await checkout(app, member.headers, {
      currency: 'USD',
      installments: 3,
      items: [{ productId: program.id }],
    });
    expect(first.order).toMatchObject({ subtotal: 164700, creditApplied: 14900, total: 149800 });
    expect((await request(app).get('/v1/credits').set(member.headers)).body.credits).toEqual([]);
    await request(app).post(`/v1/orders/${first.order.id}/cancel`).set(member.headers).expect(200);
    expect(
      (await request(app).get('/v1/credits').set(member.headers)).body.credits[0].remaining,
    ).toBe(14900);

    // Pay in full this time: $1,497 − $149.
    const second = await checkout(app, member.headers, {
      currency: 'USD',
      items: [{ productId: program.id }],
    });
    expect(second.order).toMatchObject({ creditApplied: 14900, total: 134800 });
    const parts = await db
      .select()
      .from(installments)
      .where(eq(installments.orderId, second.order.id));
    expect(parts.map((p) => p.amount)).toEqual([134800]);
    await payFake(app, second.payment.checkoutUrl);
    const paid = await request(app).get(`/v1/orders/${second.order.id}`).set(member.headers);
    expect(paid.body).toMatchObject({ status: 'paid', amountPaid: 134800, creditApplied: 14900 });
    const receipt = await request(app)
      .get(`/v1/orders/${second.order.id}/payments/${paid.body.payments[0].id}/receipt`)
      .set(member.headers)
      .query({ format: 'html' });
    expect(receipt.text).toContain('Credit applied');
    const [used] = await db.select().from(credits).where(eq(credits.userId, member.id));
    expect(used).toMatchObject({ status: 'used', remaining: 0 });

    // A full refund of the program gives the credit back; refunding the consultation takes it.
    const finance = ctx.staff(['orders:read', 'orders:refund']);
    const refund = (orderId: string, paymentId: string) =>
      request(app)
        .post(`/v1/admin/orders/${orderId}/refunds`)
        .set(finance.headers)
        .set('idempotency-key', newKey())
        .send({ paymentId, reason: 'Changed their mind' });
    expect((await refund(second.order.id, paid.body.payments[0].id)).body.status).toBe('refunded');
    expect(
      (await request(app).get('/v1/credits').set(member.headers)).body.credits[0].remaining,
    ).toBe(14900);
    const consultationPaid = await ctx.services.orders.get(member.id, consultationOrder.id);
    await refund(consultationOrder.id, consultationPaid.payments[0]!.id);
    expect((await request(app).get('/v1/credits').set(member.headers)).body.credits).toEqual([]);
  });

  it('never brings a payment below the minimum charge', async () => {
    const cheap = await createProduct(db, { usd: 10000, maxInstallments: 1 });
    const member = ctx.member();
    const staff = ctx.staff(['orders:read', 'orders:refund']);
    await request(app)
      .post('/v1/admin/credits')
      .set(staff.headers)
      .send({
        userId: member.id,
        amount: 50000,
        appliesTo: [cheap.slug],
        reason: 'Missed call',
      })
      .expect(201);
    const q = await quote(member.headers, { productId: cheap.id });
    expect(q.body).toMatchObject({ credit: { available: 50000, applied: 9950 }, dueToday: 50 });
  });

  it("a guest's consultation earns its credit once their account exists", async () => {
    const { consultation } = await programAndConsultation();
    const res = await request(app)
      .post('/v1/checkout')
      .set('idempotency-key', newKey())
      .send({
        currency: 'USD',
        items: [{ productId: consultation.id }],
        guest: {
          fullName: 'Tolu Adebayo',
          email: 'tolu.credit@example.com',
          phone: '+15550142290',
        },
      })
      .expect(201);
    await payFake(app, res.body.payment.checkoutUrl);
    const userId = randomUUID();
    expect(await db.select().from(credits).where(eq(credits.userId, userId))).toEqual([]);
    await ctx.services.events.handle({
      id: randomUUID(),
      type: 'identity.guest.provisioned.v1',
      source: 'identity',
      occurredAt: new Date().toISOString(),
      payload: { userId, orderId: res.body.order.id },
    });
    const [credit] = await db.select().from(credits).where(eq(credits.userId, userId));
    expect(credit).toMatchObject({ amount: 14900, status: 'active' });
  });

  it('staff can list, give and take back credits; old ones expire', async () => {
    const member = ctx.member();
    const support = ctx.staff(['orders:read']);
    const finance = ctx.staff(['orders:read', 'orders:refund']);
    const give = (headers: Record<string, string>, body: Record<string, unknown>) =>
      request(app).post('/v1/admin/credits').set(headers).send(body);
    const body = { userId: member.id, amount: 5000, appliesTo: ['anything'], reason: 'Goodwill' };
    expect((await give(support.headers, body)).status).toBe(403);
    expect((await give(finance.headers, { ...body, appliesTo: [] })).status).toBe(400);
    const given = await give(finance.headers, { ...body, validDays: 30 });
    expect(given.body.credit).toMatchObject({ amount: 5000, remaining: 5000, currency: 'USD' });

    const listed = await request(app)
      .get('/v1/admin/credits')
      .set(support.headers)
      .query({ userId: member.id });
    expect(listed.body.credits).toHaveLength(1);
    const revoked = await request(app)
      .delete(`/v1/admin/credits/${given.body.credit.id}`)
      .set(finance.headers);
    expect(revoked.body.credit).toMatchObject({ status: 'revoked', remaining: 0 });
    expect(
      (await request(app).delete(`/v1/admin/credits/${randomUUID()}`).set(finance.headers)).body
        .code,
    ).toBe('credit_not_found');

    await give(finance.headers, body);
    await db
      .update(credits)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(credits.userId, member.id));
    expect(await ctx.services.credits.expireOld()).toBeGreaterThanOrEqual(1);
    expect((await request(app).get('/v1/credits').set(member.headers)).body.credits).toEqual([]);
  });
});

describe('checkout config', () => {
  it('tells the app how to take payments', async () => {
    const res = await request(app).get('/v1/checkout/config');
    expect(res.body).toEqual({
      stripePublishableKey: null,
      currencies: ['GHS', 'NGN', 'USD'],
    });
  });
});

describe('a cancelled consultation', () => {
  it('is refunded in full when consultation says so (once)', async () => {
    const { consultation } = await programAndConsultation();
    const member = ctx.member();
    const order = await payConsultation(member, consultation.id);
    const event = (refund: boolean) => ({
      id: randomUUID(),
      type: 'consultation.booking.cancelled.v1',
      source: 'consultation',
      occurredAt: new Date().toISOString(),
      payload: { orderId: order.id, reference: 'BK-ABC123', refund },
    });
    expect(await ctx.services.events.handle(event(false))).toBe('ignored');
    const cancel = event(true);
    expect(await ctx.services.events.handle(cancel)).toBe('handled');
    expect(await ctx.services.events.handle(cancel)).toBe('duplicate');
    const refunded = await ctx.services.orders.get(member.id, order.id);
    expect(refunded).toMatchObject({ status: 'refunded', amountRefunded: 14900 });
    // A second cancel event (say, from staff) finds nothing left to refund.
    expect(await ctx.services.events.handle(event(true))).toBe('ignored');
    // The credit it earned is gone.
    expect((await request(app).get('/v1/credits').set(member.headers)).body.credits).toEqual([]);
  });
});
