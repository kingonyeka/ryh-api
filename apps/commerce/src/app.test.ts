import request from 'supertest';
import { checkout, createProduct, createTestContext, migrate, newKey } from './test/helpers';

const SECRET = 'test-gateway-secret-at-least-32-characters';
const ctx = createTestContext();
const { app, database } = ctx;
const gated = createTestContext({ settings: { gatewaySecret: SECRET, corsViaGateway: true } });

beforeAll(() => migrate(database));
afterAll(async () => {
  await database.close();
  await gated.database.close();
});

describe('commerce app', () => {
  it('reports ready and answers unknown routes with a problem', async () => {
    expect((await request(app).get('/health/ready')).body.checks).toEqual({ database: 'ok' });
    expect((await request(app).get('/v1/nope')).status).toBe(404);
  });

  it('only serves requests that come through Kong', async () => {
    expect((await request(gated.app).get('/v1/products')).body.code).toBe('gateway_required');
    expect((await request(gated.app).get('/health/live')).status).toBe(200);
    const ok = await request(gated.app).get('/v1/products').set('x-gateway-secret', SECRET);
    expect(ok.status).toBe(200);
  });

  it('serves the fake checkout page', async () => {
    expect((await request(app).get(`/v1/dev/checkout/${newKey()}`)).status).toBe(404);
    const product = await createProduct(ctx.db, { usd: 4500 });
    const { payment } = await checkout(app, ctx.member().headers, {
      currency: 'USD',
      items: [{ productId: product.id }],
    });
    const page = await request(app).get(new URL(payment.checkoutUrl).pathname);
    expect(page.text).toContain('Test checkout');
    expect(page.text).toContain('Pay $45.00');
  });
});
