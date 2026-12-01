import express from 'express';
import request from 'supertest';
import { createLogger } from '@ryh/logger';
import { errorHandler } from './error-handler';
import { GATEWAY_SECRET_HEADER, requireGatewaySecret } from './gateway-secret';

const SECRET = 'a-gateway-secret-of-at-least-32-characters';

const app = express();
app.use(requireGatewaySecret({ secret: SECRET, exemptPaths: ['/health'] }));
app.get('/health/live', (_req, res) => {
  res.json({ status: 'ok' });
});
app.get('/healthy-looking', (_req, res) => {
  res.json({ ok: true });
});
app.get('/x', (_req, res) => {
  res.json({ ok: true });
});
app.use(errorHandler(createLogger({ service: 'test', level: 'silent' })));

describe('requireGatewaySecret', () => {
  it('lets requests from the gateway through', async () => {
    const res = await request(app).get('/x').set(GATEWAY_SECRET_HEADER, SECRET);
    expect(res.status).toBe(200);
  });

  it.each([
    ['no header', undefined],
    ['a wrong secret', 'a-gateway-secret-of-at-least-32-characterz'],
    ['a secret of another length', 'short'],
  ])('refuses requests with %s', async (_label, value) => {
    const req = request(app).get('/x');
    const res = await (value === undefined ? req : req.set(GATEWAY_SECRET_HEADER, value));
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'gateway_required' });
  });

  it('answers exempt paths without the secret, but only whole path segments', async () => {
    expect((await request(app).get('/health/live')).status).toBe(200);
    expect((await request(app).get('/healthy-looking')).status).toBe(403);
  });
});
