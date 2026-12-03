import { createHmac, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import request from 'supertest';
import { and, desc, eq, sql } from 'drizzle-orm';
import { createDatabase, runMigrations } from '@ryh/db';
import type { Logger } from '@ryh/logger';
import { createTestAuth, silentLogger } from '@ryh/testing';
import { createApp, createServices, type AppSettings } from '../app';
import { outboxMessages, prices, products, schema } from '../db/schema';
import { createProviders, type PaymentProviders } from '../payments/providers';

export const TEST_DATABASE_URL =
  process.env.COMMERCE_TEST_DATABASE_URL ??
  'postgres://commerce_svc:commerce_dev@localhost:5432/commerce';

export const APP_URL = 'http://localhost:3000';

export const testSettings: AppSettings = {
  corsOrigins: [APP_URL],
  appUrl: APP_URL,
  checkoutExpiryMinutes: 30,
  installmentIntervalDays: 30,
  installmentReminderDays: 3,
  installmentGraceDays: 3,
  jobsIntervalMs: 60_000,
};

/** Commerce on the local Postgres. Both currencies use the fake provider unless given others. */
export function createTestContext(
  options: { providers?: PaymentProviders; settings?: Partial<AppSettings>; logger?: Logger } = {},
) {
  const logger = options.logger ?? silentLogger();
  const auth = createTestAuth();
  const database = createDatabase({
    url: TEST_DATABASE_URL,
    schema,
    logger,
    applicationName: 'commerce-test',
  });
  const providers =
    options.providers ??
    createProviders({
      PAYMENT_PROVIDER_USD: 'fake',
      PAYMENT_PROVIDER_NGN: 'fake',
      PUBLIC_API_URL: 'http://localhost:8000',
      STRIPE_SECRET_KEY: undefined,
      STRIPE_WEBHOOK_SECRET: undefined,
      PAYSTACK_SECRET_KEY: undefined,
    });
  const settings = { ...testSettings, ...options.settings };
  const deps = { logger, database, verifier: auth.verifier, providers, settings };
  const services = createServices(deps);
  const app = createApp(deps, services);

  const member = (email?: string) => {
    const id = randomUUID();
    const token = auth.signer.sign({
      id,
      type: 'client',
      permissions: ['account:read'],
      email: email ?? `m.${id.slice(0, 8)}@example.com`,
    }).token;
    return { id, headers: { authorization: `Bearer ${token}` } };
  };
  const staff = (permissions: string[]) => {
    const id = randomUUID();
    const token = auth.signer.sign({ id, type: 'staff', permissions }).token;
    return { id, headers: { authorization: `Bearer ${token}` } };
  };
  return { app, auth, database, db: database.db, providers, services, member, staff };
}

export const migrate = (database: Parameters<typeof runMigrations>[0]) =>
  runMigrations(database, { migrationsFolder: join(__dirname, '..', '..', 'drizzle') });

type Ctx = ReturnType<typeof createTestContext>;

/** A product with prices: by default $100.00 (3 installments allowed) and ₦50,000.00. */
export async function createProduct(
  db: Ctx['db'],
  options: {
    kind?: 'consultation' | 'video' | 'program';
    usd?: number;
    ngn?: number | null;
    maxInstallments?: number;
  } = {},
) {
  const slug = `p-${randomUUID().slice(0, 8)}`;
  const [product] = await db
    .insert(products)
    .values({ slug, kind: options.kind ?? 'program', refId: slug, name: `Product ${slug}` })
    .returning();
  await db.insert(prices).values([
    {
      productId: product!.id,
      currency: 'USD',
      unitAmount: options.usd ?? 10000,
      maxInstallments: options.maxInstallments ?? 3,
    },
    ...(options.ngn === null
      ? []
      : [
          {
            productId: product!.id,
            currency: 'NGN' as const,
            unitAmount: options.ngn ?? 5_000_000,
          },
        ]),
  ]);
  return product!;
}

export const newKey = () => `test-${randomUUID()}`;

/** Checks out through the API and returns the response body. */
export async function checkout(
  app: Ctx['app'],
  headers: Record<string, string>,
  body: Record<string, unknown>,
  key = newKey(),
) {
  const res = await request(app)
    .post('/v1/checkout')
    .set(headers)
    .set('idempotency-key', key)
    .send(body);
  if (res.status !== 201) throw new Error(`checkout ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as {
    order: { id: string; reference: string; status: string; installments: { number: number }[] };
    payment: { id: string; checkoutUrl: string; expiresAt: string; mode?: string };
  };
}

/** Clicks "Pay" (or "Card declined") on the fake checkout page. */
export async function payFake(
  app: Ctx['app'],
  checkoutUrl: string,
  action: 'pay' | 'fail' = 'pay',
): Promise<{ status: number; headers: Record<string, string> }> {
  const path = new URL(checkoutUrl).pathname;
  const res = await request(app).post(`${path}/${action}`);
  return { status: res.status, headers: res.headers };
}

/** The newest event of a type about an order (from the outbox). */
export async function latestEvent(db: Ctx['db'], type: string, orderId: string) {
  const [row] = await db
    .select()
    .from(outboxMessages)
    .where(
      and(eq(outboxMessages.type, type), sql`${outboxMessages.payload} ->> 'orderId' = ${orderId}`),
    )
    .orderBy(desc(outboxMessages.createdAt))
    .limit(1);
  return row?.payload as Record<string, unknown> | undefined;
}

export async function eventCount(db: Ctx['db'], type: string, orderId: string) {
  const rows = await db
    .select({ id: outboxMessages.id })
    .from(outboxMessages)
    .where(
      and(eq(outboxMessages.type, type), sql`${outboxMessages.payload} ->> 'orderId' = ${orderId}`),
    );
  return rows.length;
}

/** A fetch that answers each request with the next queued response, and records the calls. */
export function fakeFetch() {
  const calls: { url: string; init: RequestInit }[] = [];
  const queue: { status: number; body: unknown }[] = [];
  const fn = ((url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = queue.shift() ?? { status: 200, body: {} };
    return Promise.resolve(
      new Response(typeof next.body === 'string' ? next.body : JSON.stringify(next.body), {
        status: next.status,
      }),
    );
  }) as unknown as typeof fetch;
  return { fn, calls, reply: (status: number, body: unknown) => queue.push({ status, body }) };
}

/** A Stripe-Signature header for a body, as Stripe would send it. */
export function stripeSignatureAt(body: string, secret: string, t = Math.floor(Date.now() / 1000)) {
  const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return `t=${t},v1=${v1}`;
}

/** An x-paystack-signature header for a body. */
export const paystackSignature = (body: string, secret = 'sk_paystack') =>
  createHmac('sha512', secret).update(body).digest('hex');
