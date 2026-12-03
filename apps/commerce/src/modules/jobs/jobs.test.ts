import request from 'supertest';
import { eq } from 'drizzle-orm';
import { idempotencyKeys, installments, payments } from '../../db/schema';
import { CommerceEvents } from '../../shared/events';
import { addDays } from '../../shared/money';
import {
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
const { app, db, services } = ctx;
const { jobs } = services;

beforeAll(() => migrate(ctx.database));
afterAll(() => ctx.database.close());

async function planWithFirstPaid() {
  const product = await createProduct(db, { usd: 9000 });
  const member = ctx.member();
  const { order, payment } = await checkout(app, member.headers, {
    currency: 'USD',
    items: [{ productId: product.id }],
    installments: 3,
  });
  await payFake(app, payment.checkoutUrl);
  const parts = await db.select().from(installments).where(eq(installments.orderId, order.id));
  return { member, order, second: parts.find((p) => p.number === 2)! };
}

describe('commerce jobs', () => {
  it('reminds before an installment is due, once', async () => {
    const { order, second } = await planWithFirstPaid();
    const now = addDays(second.dueAt!, -2);
    await jobs.sendReminders(now);
    await jobs.sendReminders(now);
    expect(await eventCount(db, CommerceEvents.installmentDue, order.id)).toBe(1);
    expect(await latestEvent(db, CommerceEvents.installmentDue, order.id)).toMatchObject({
      installmentNumber: 2,
      amount: 3000,
      dueAt: second.dueAt!.toISOString(),
    });
  });

  it('marks late installments overdue, and reinstates when paid', async () => {
    const { member, order, second } = await planWithFirstPaid();
    await jobs.markOverdue(addDays(second.dueAt!, 2));
    expect(await latestEvent(db, CommerceEvents.installmentOverdue, order.id)).toBeUndefined();
    await jobs.markOverdue(addDays(second.dueAt!, 4));
    expect(await latestEvent(db, CommerceEvents.installmentOverdue, order.id)).toMatchObject({
      installmentNumber: 2,
      status: 'overdue',
    });
    const overdue = await request(app).get(`/v1/orders/${order.id}`).set(member.headers);
    expect(overdue.body).toMatchObject({
      status: 'overdue',
      nextInstallment: expect.objectContaining({ number: 2, status: 'overdue' }),
    });

    const pay = await request(app)
      .post(`/v1/orders/${order.id}/installments/2/pay`)
      .set(member.headers)
      .set('idempotency-key', newKey());
    await payFake(app, pay.body.payment.checkoutUrl);
    const back = await request(app).get(`/v1/orders/${order.id}`).set(member.headers);
    expect(back.body.status).toBe('active');
    expect(await latestEvent(db, CommerceEvents.orderReinstated, order.id)).toBeDefined();
  });

  it('expires abandoned checkouts and releases the order', async () => {
    const product = await createProduct(db);
    const member = ctx.member();
    const { order, payment } = await checkout(app, member.headers, {
      currency: 'USD',
      items: [{ productId: product.id }],
    });
    await db
      .update(payments)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(payments.id, payment.id));
    const result = await jobs.runOnce();
    expect(result.expired).toBeGreaterThanOrEqual(1);
    const view = await request(app).get(`/v1/orders/${order.id}`).set(member.headers);
    expect(view.body.status).toBe('cancelled');
    expect(await latestEvent(db, CommerceEvents.orderCancelled, order.id)).toMatchObject({
      reason: 'checkout_expired',
    });
  });

  it('finds payments whose webhook never came', async () => {
    const product = await createProduct(db);
    const member = ctx.member();
    const { order, payment } = await checkout(app, member.headers, {
      currency: 'USD',
      items: [{ productId: product.id }],
    });
    const row = (await db.query.payments.findFirst({ where: eq(payments.id, payment.id) }))!;
    // The provider took the money, but its webhook was lost.
    ctx.providers.fake!.outcomes.set(row.reference, {
      status: 'succeeded',
      amount: row.amount,
      currency: 'USD',
    });
    await db
      .update(payments)
      .set({ createdAt: new Date(Date.now() - 5 * 60_000) })
      .where(eq(payments.id, payment.id));
    expect(await services.sync.reconcileStale()).toBeGreaterThanOrEqual(1);
    const view = await request(app).get(`/v1/orders/${order.id}`).set(member.headers);
    expect(view.body.status).toBe('paid');

    // "I've paid" button: the member's app can ask straight away too.
    const synced = await request(app).post(`/v1/orders/${order.id}/sync`).set(member.headers);
    expect(synced.body.status).toBe('paid');
  });

  it('forgets idempotency keys after a day, and starts and stops cleanly', async () => {
    const [old] = await db
      .insert(idempotencyKeys)
      .values({
        scope: 'test',
        key: newKey(),
        requestHash: 'x',
        createdAt: addDays(new Date(), -2),
      })
      .returning();
    await jobs.runOnce();
    expect(
      await db.query.idempotencyKeys.findFirst({ where: eq(idempotencyKeys.id, old!.id) }),
    ).toBeUndefined();
    jobs.start();
    await jobs.stop();
  });
});
