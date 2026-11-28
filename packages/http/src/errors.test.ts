import request from 'supertest';
import { createLogger } from '@ryh/logger';
import { createBaseApp } from './app';
import { badRequest, forbidden, notFound, tooManyRequests, unauthorized } from './errors';
import { healthRouter } from './health';

describe('error helpers', () => {
  it.each([
    [badRequest('Bad'), 400, 'bad_request'],
    [unauthorized(), 401, 'unauthorized'],
    [forbidden(), 403, 'forbidden'],
    [notFound(), 404, 'not_found'],
    [tooManyRequests(), 429, 'rate_limited'],
  ])('maps to the right status and default code', (error, status, code) => {
    expect(error).toMatchObject({ status, code, name: 'AppError' });
  });
});

describe('healthRouter', () => {
  it('is ready when there are no dependencies to check', async () => {
    const app = createBaseApp({ logger: createLogger({ service: 'test', level: 'silent' }) });
    app.use(healthRouter());
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', checks: {} });
  });
});
