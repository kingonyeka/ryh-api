import request from 'supertest';
import { createTestContext, migrate } from './test/helpers';
import { createApp } from './app';
import { testSettings } from './test/helpers';
import { MemoryStorage } from './storage/memory.storage';

const { app, auth, database, logger } = createTestContext();

beforeAll(() => migrate(database));
afterAll(() => database.close());

describe('identity app', () => {
  it('reports ready when the database answers', async () => {
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', checks: { database: 'ok' } });
  });

  it('reports not ready when the database is down', async () => {
    const down = createApp({
      logger,
      database: { db: database.db, ping: () => Promise.reject(new Error('down')) },
      signer: auth.signer,
      verifier: auth.verifier,
      storage: new MemoryStorage(),
      settings: testSettings,
    });
    const res = await request(down).get('/health/ready');
    expect(res.status).toBe(503);
  });

  it('publishes its public signing key, cacheable for 5 minutes', async () => {
    const res = await request(app).get('/.well-known/jwks.json');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    expect(res.body.keys[0]).toMatchObject({ alg: 'ES256', use: 'sig', kid: 'test-key' });
    expect(res.body.keys[0]).not.toHaveProperty('d');
  });

  it('allows the frontend origin through CORS', async () => {
    const res = await request(app)
      .options('/v1/auth/register')
      .set('origin', 'http://localhost:3000');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('leaves CORS to Kong when CORS_VIA_GATEWAY is on, but still checks cookie origins', async () => {
    const behindKong = createTestContext({ settings: { corsViaGateway: true } });
    const res = await request(behindKong.app)
      .get('/.well-known/jwks.json')
      .set('origin', 'http://localhost:3000');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();

    const refresh = await request(behindKong.app)
      .post('/v1/auth/refresh')
      .set('origin', 'https://evil.example.com');
    expect(refresh.status).toBe(403);
    await behindKong.database.close();
  });

  it('serves only requests from Kong when GATEWAY_SECRET is set', async () => {
    const secret = 'a-gateway-secret-of-at-least-32-characters';
    const locked = createTestContext({ settings: { gatewaySecret: secret } });

    const direct = await request(locked.app).get('/v1/account/me');
    expect(direct.status).toBe(403);
    expect(direct.body.code).toBe('gateway_required');

    const viaKong = await request(locked.app).get('/v1/account/me').set('x-gateway-secret', secret);
    expect(viaKong.status).toBe(401); // through Kong, now it's just missing a token

    // Other services fetch the public keys directly, so that stays open.
    expect((await request(locked.app).get('/.well-known/jwks.json')).status).toBe(200);

    // Render's health checks call identity directly, without the secret.
    expect((await request(locked.app).get('/health/ready')).status).toBe(200);
    await locked.database.close();
  });

  it('created every table', async () => {
    const result = await database.pool.query<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema = 'public'`,
    );
    expect(result.rows.map((row) => row.table_name)).toEqual(
      expect.arrayContaining([
        'users',
        'registrations',
        'password_credentials',
        'one_time_tokens',
        'sessions',
        'oauth_accounts',
        'outbox_messages',
      ]),
    );
  });

  it('answers unknown routes with a 404 problem response', async () => {
    const res = await request(app).get('/nope');
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('route_not_found');
  });
});
