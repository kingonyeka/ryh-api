import request from 'supertest';
import { createTestContext, migrate } from './test/helpers';

const SECRET = 'test-gateway-secret-at-least-32-characters';
const { app, database } = createTestContext();
const gated = createTestContext({ settings: { gatewaySecret: SECRET, corsViaGateway: true } });

beforeAll(() => migrate(database));
afterAll(async () => {
  await database.close();
  await gated.database.close();
});

describe('video app', () => {
  it('reports live and ready (database reachable)', async () => {
    expect((await request(app).get('/health/live')).body).toEqual({ status: 'ok' });
    const ready = await request(app).get('/health/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.checks).toEqual({ database: 'ok' });
  });

  it('answers unknown routes with a problem response', async () => {
    const res = await request(app).get('/v1/nope');
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('route_not_found');
  });

  it('adds CORS headers itself unless Kong does', async () => {
    const res = await request(app).get('/health/live').set('Origin', 'http://localhost:3000');
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    const viaKong = await request(gated.app)
      .get('/health/live')
      .set('Origin', 'http://localhost:3000');
    expect(viaKong.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('only serves requests that come through Kong, health checks excepted', async () => {
    expect((await request(gated.app).get('/v1/videos')).body.code).toBe('gateway_required');
    expect(
      (await request(gated.app).get('/v1/videos').set('X-Gateway-Secret', SECRET)).status,
    ).toBe(200);
    expect((await request(gated.app).get('/health/live')).status).toBe(200);
  });
});
