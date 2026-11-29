import express from 'express';
import request from 'supertest';
import { createLogger } from '@ryh/logger';
import { errorHandler } from '@ryh/http';
import {
  authenticate,
  createTokenSigner,
  createTokenVerifier,
  generateSigningKey,
  getPrincipal,
  optionalAuthenticate,
  requireActorType,
  requirePermission,
  staticKeys,
} from './index';

const signer = createTokenSigner({
  privateKeyPem: generateSigningKey().privateKeyPem,
  kid: 'k1',
  issuer: 'i',
  audience: 'a',
});
const verifier = createTokenVerifier({
  issuer: 'i',
  audience: 'a',
  keys: staticKeys(signer.jwks()),
});

const clientToken = signer.sign({ id: 'c1', type: 'client', permissions: ['account:read'] }).token;
const staffToken = signer.sign({
  id: 's1',
  type: 'staff',
  permissions: ['orders:read', 'orders:refund'],
}).token;

function buildApp() {
  const app = express();
  app.use((req, _res, next) => {
    req.id = 'test-request';
    next();
  });
  app.get('/public', optionalAuthenticate(verifier), (req, res) => {
    res.json({ caller: req.auth?.id ?? null });
  });
  app.use(authenticate(verifier));
  app.get('/me', (req, res) => {
    res.json({ id: getPrincipal(req).id });
  });
  app.post(
    '/refunds',
    requireActorType('staff'),
    requirePermission('orders:refund'),
    (_req, res) => {
      res.status(201).json({ ok: true });
    },
  );
  app.get('/reports', requirePermission('reports:read'), (_req, res) => {
    res.json({ ok: true });
  });
  app.use(errorHandler(createLogger({ service: 'test', level: 'silent' })));
  return app;
}

describe('auth middleware', () => {
  const app = buildApp();
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

  it('lets anonymous and signed-in callers through optionalAuthenticate', async () => {
    expect((await request(app).get('/public')).body).toEqual({ caller: null });
    expect((await request(app).get('/public').set(bearer(clientToken))).body).toEqual({
      caller: 'c1',
    });
  });

  it('rejects a bad token even on optional routes', async () => {
    const res = await request(app).get('/public').set(bearer('garbage'));
    expect(res.status).toBe(401);
  });

  it('requires a bearer token on protected routes', async () => {
    const missing = await request(app).get('/me');
    expect(missing.status).toBe(401);
    expect(missing.body.code).toBe('token_missing');

    const wrongScheme = await request(app).get('/me').set('authorization', `Basic ${clientToken}`);
    expect(wrongScheme.body.code).toBe('token_missing');

    const ok = await request(app).get('/me').set(bearer(clientToken));
    expect(ok.body).toEqual({ id: 'c1' });
  });

  it('checks actor type and permissions', async () => {
    const asClient = await request(app).post('/refunds').set(bearer(clientToken));
    expect(asClient.status).toBe(403);

    const asStaff = await request(app).post('/refunds').set(bearer(staffToken));
    expect(asStaff.status).toBe(201);

    const missingPermission = await request(app).get('/reports').set(bearer(staffToken));
    expect(missingPermission.status).toBe(403);
    expect(missingPermission.body.code).toBe('forbidden');
  });

  it('getPrincipal fails closed when authenticate was not mounted', () => {
    expect(() => getPrincipal({} as express.Request)).toThrow(/Sign in/);
  });
});
