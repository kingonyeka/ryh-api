import request from 'supertest';
import { CommerceEvents } from '../../shared/events';
import {
  checkout,
  createProduct,
  createTestContext,
  latestEvent,
  migrate,
  newKey,
  payFake,
} from '../../test/helpers';
import { seedSampleProducts } from '../products/sample-products';

const ctx = createTestContext();
const { app, db } = ctx;

beforeAll(() => migrate(ctx.database));
afterAll(() => ctx.database.close());

describe('admin products', () => {
  it('creates products, changes prices without touching past orders, and switches them off', async () => {
    const admin = ctx.staff(['products:manage']);
    const slug = `program-${newKey().slice(-8)}`;
    const created = await request(app)
      .post('/v1/admin/products')
      .set(admin.headers)
      .send({
        slug,
        kind: 'program',
        refId: 'twelve-week',
        name: '12-week program',
        prices: [
          { currency: 'USD', unitAmount: 30000, maxInstallments: 3 },
          { currency: 'NGN', unitAmount: 30_000_000, maxInstallments: 3 },
        ],
      });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ slug, active: true, prices: expect.any(Array) });
    const dupe = await request(app)
      .post('/v1/admin/products')
      .set(admin.headers)
      .send({ slug, kind: 'program', name: 'Again' });
    expect(dupe.body.code).toBe('slug_taken');
    const auto = await request(app)
      .post('/v1/admin/products')
      .set(admin.headers)
      .send({ kind: 'video', name: `Gut Health ${newKey().slice(-6)}!` });
    expect(auto.body.slug).toMatch(/^gut-health-/);

    // A member buys at $300…
    const member = ctx.member();
    const { order } = await checkout(app, member.headers, {
      currency: 'USD',
      items: [{ productId: created.body.id }],
    });
    // …then the price goes up.
    const repriced = await request(app)
      .put(`/v1/admin/products/${created.body.id}/prices/USD`)
      .set(admin.headers)
      .send({ unitAmount: 35000, maxInstallments: 1 });
    expect(repriced.body.prices).toContainEqual(
      expect.objectContaining({ currency: 'USD', unitAmount: 35000, maxInstallments: 1 }),
    );
    const theirs = await request(app).get(`/v1/orders/${order.id}`).set(member.headers);
    expect(theirs.body.total).toBe(30000);

    const noNaira = await request(app)
      .delete(`/v1/admin/products/${created.body.id}/prices/NGN`)
      .set(admin.headers);
    expect(noNaira.body.prices.map((p: { currency: string }) => p.currency)).toEqual(['USD']);

    const off = await request(app)
      .patch(`/v1/admin/products/${created.body.id}`)
      .set(admin.headers)
      .send({ active: false, description: 'Retired' });
    expect(off.body).toMatchObject({ active: false, description: 'Retired' });
    expect((await request(app).get(`/v1/products/${slug}`)).status).toBe(404);
    const all = await request(app).get('/v1/admin/products').set(admin.headers);
    expect(all.body.products.some((p: { id: string }) => p.id === created.body.id)).toBe(true);
    expect(
      (await request(app).get(`/v1/admin/products/${created.body.id}`).set(admin.headers)).body.id,
    ).toBe(created.body.id);
    expect(
      (
        await request(app)
          .patch(`/v1/admin/products/${order.id}`)
          .set(admin.headers)
          .send({ name: 'xx' })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .patch(`/v1/admin/products/${created.body.id}`)
          .set(admin.headers)
          .send({})
      ).status,
    ).toBe(400);
  });

  it('needs products:manage', async () => {
    const viewer = ctx.staff(['orders:read']);
    expect((await request(app).get('/v1/admin/products').set(viewer.headers)).status).toBe(403);
    expect((await request(app).get('/v1/admin/products').set(ctx.member().headers)).status).toBe(
      403,
    );
  });
});

describe('admin orders', () => {
  async function paidOrder(installments = 1) {
    const product = await createProduct(db, { usd: 12000 });
    const member = ctx.member(`buyer.${newKey().slice(-8)}@example.com`);
    const { order, payment } = await checkout(app, member.headers, {
      currency: 'USD',
      items: [{ productId: product.id }],
      installments,
    });
    await payFake(app, payment.checkoutUrl);
    return { member, order, payment };
  }

  it('finds orders and shows every payment attempt', async () => {
    const { member, order } = await paidOrder();
    const support = ctx.staff(['orders:read']);
    const byRef = await request(app)
      .get('/v1/admin/orders')
      .query({ q: order.reference })
      .set(support.headers);
    expect(byRef.body).toMatchObject({
      total: 1,
      orders: [expect.objectContaining({ id: order.id })],
    });
    const byUser = await request(app)
      .get('/v1/admin/orders')
      .query({
        userId: member.id,
        status: 'paid',
        from: '2020-01-01T00:00:00.000Z',
        to: '2999-01-01T00:00:00.000Z',
      })
      .set(support.headers);
    expect(byUser.body.total).toBe(1);
    const detail = await request(app).get(`/v1/admin/orders/${order.id}`).set(support.headers);
    expect(detail.body).toMatchObject({
      userId: member.id,
      email: expect.stringContaining('buyer.'),
    });
    expect(detail.body.payments[0]).toMatchObject({
      provider: 'fake',
      status: 'succeeded',
      refundable: 12000,
    });
    expect(
      (await request(app).post(`/v1/admin/orders/${order.id}/sync`).set(support.headers)).status,
    ).toBe(200);
    const summary = await request(app).get('/v1/admin/orders/summary').set(support.headers);
    expect(summary.body.byCurrencyAndStatus).toContainEqual(
      expect.objectContaining({ currency: 'USD', status: 'paid', amountPaid: expect.any(Number) }),
    );
    expect(
      (await request(app).get(`/v1/admin/orders/${member.id}`).set(support.headers)).status,
    ).toBe(404);
  });

  it('refunds part, then the rest (idempotently), and closes the order', async () => {
    const { order, payment } = await paidOrder();
    const finance = ctx.staff(['orders:read', 'orders:refund']);
    const key = newKey();
    const refund = (amount?: number, k = key) =>
      request(app)
        .post(`/v1/admin/orders/${order.id}/refunds`)
        .set(finance.headers)
        .set('idempotency-key', k)
        .send({ paymentId: payment.id, amount, reason: 'Goodwill' });

    const part = await refund(2000);
    expect(part.status).toBe(201);
    expect(part.body).toMatchObject({ status: 'paid', amountRefunded: 2000 });
    // A double click refunds once.
    expect((await refund(2000)).body.amountRefunded).toBe(2000);
    expect(
      ctx.providers.fake!.refunds.filter((r) => r.reference === part.body.payments[0].reference),
    ).toHaveLength(1);

    const tooMuch = await refund(999999, newKey());
    expect(tooMuch.body).toMatchObject({ code: 'refund_too_large', refundable: 10000 });
    const rest = await refund(undefined, newKey());
    expect(rest.body).toMatchObject({ status: 'refunded', amountRefunded: 12000 });
    expect(await latestEvent(db, CommerceEvents.orderRefunded, order.id)).toBeDefined();
    const nothingLeft = await refund(undefined, newKey());
    expect(nothingLeft.body.code).toBe('refund_too_large');

    const receipt = await request(app)
      .get(`/v1/orders/${order.id}/payments/${payment.id}/receipt`)
      .set(ctx.member().headers);
    expect(receipt.status).toBe(404);
  });

  it('cancels an installment plan and refuses what it must', async () => {
    const { member, order } = await paidOrder(3);
    const finance = ctx.staff(['orders:read', 'orders:refund']);
    const cancelled = await request(app)
      .post(`/v1/admin/orders/${order.id}/cancel`)
      .set(finance.headers)
      .send({ reason: 'Left the program' });
    expect(cancelled.body).toMatchObject({ status: 'cancelled', amountPaid: 4000 });
    expect(cancelled.body.installments.map((i: { status: string }) => i.status)).toEqual([
      'paid',
      'cancelled',
      'cancelled',
    ]);
    expect(await latestEvent(db, CommerceEvents.orderCancelled, order.id)).toMatchObject({
      reason: 'staff: Left the program',
    });
    const again = await request(app)
      .post(`/v1/admin/orders/${order.id}/cancel`)
      .set(finance.headers)
      .send({ reason: 'Again' });
    expect(again.body.code).toBe('order_not_cancellable');
    const pay = await request(app)
      .post(`/v1/orders/${order.id}/installments/2/pay`)
      .set(member.headers)
      .set('idempotency-key', newKey());
    expect(pay.body.code).toBe('order_not_payable');

    const unpaid = await checkout(app, member.headers, {
      currency: 'USD',
      items: [{ productId: (await createProduct(db)).id }],
    });
    const notPaid = await request(app)
      .post(`/v1/admin/orders/${unpaid.order.id}/refunds`)
      .set(finance.headers)
      .set('idempotency-key', newKey())
      .send({ paymentId: unpaid.payment.id, reason: 'Nothing to refund' });
    expect(notPaid.body.code).toBe('payment_not_refundable');
    const wrongPayment = await request(app)
      .post(`/v1/admin/orders/${unpaid.order.id}/refunds`)
      .set(finance.headers)
      .set('idempotency-key', newKey())
      .send({ paymentId: order.id, reason: 'Wrong one' });
    expect(wrongPayment.status).toBe(404);
  });

  it('checks permissions', async () => {
    const { order, payment } = await paidOrder();
    const readOnly = ctx.staff(['orders:read']);
    const res = await request(app)
      .post(`/v1/admin/orders/${order.id}/refunds`)
      .set(readOnly.headers)
      .set('idempotency-key', newKey())
      .send({ paymentId: payment.id, reason: 'Nope' });
    expect(res.status).toBe(403);
    expect((await request(app).get('/v1/admin/orders').set(ctx.staff([]).headers)).status).toBe(
      403,
    );
    expect((await request(app).get('/v1/admin/orders')).status).toBe(401);
  });
});

describe('sample products', () => {
  it('adds the examples once', async () => {
    await seedSampleProducts(db);
    expect(await seedSampleProducts(db)).toBe(0);
    const program = await request(app).get('/v1/products/12-week-reset');
    expect(program.body.prices).toContainEqual(
      expect.objectContaining({
        currency: 'USD',
        unitAmount: 149700,
        maxInstallments: 3,
        installmentAmount: 54900,
        plans: [
          { installments: 1, amount: 149700, total: 149700 },
          { installments: 3, amount: 54900, total: 164700 },
        ],
      }),
    );
    const fit = await request(app).get('/v1/products/fit-consultation');
    expect(fit.body.creditFor).toEqual(['12-week-reset']);
  });
});
