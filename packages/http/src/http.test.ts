import request from 'supertest';
import { z } from 'zod';
import { createLogger } from '@ryh/logger';
import {
  conflict,
  createBaseApp,
  errorHandler,
  healthRouter,
  notFoundHandler,
  parse,
  AppError,
} from './index';

const logger = createLogger({ service: 'test', level: 'silent' });

function buildApp() {
  const app = createBaseApp({ logger, bodyLimit: '1kb' });
  const schema = z.object({ email: z.email(), age: z.number().int().min(18) });

  app.post('/echo', (req, res) => {
    res.json(parse(schema, req.body));
  });
  app.get('/conflict', () => {
    throw conflict('Email already registered', 'email_taken');
  });
  app.get('/locked', () => {
    throw new AppError(423, 'account_locked', 'Try again later', undefined, {
      retryAfterSeconds: 899.2,
    });
  });
  app.get('/boom', async () => {
    await Promise.resolve();
    throw new Error('database password is xyz');
  });
  app.use(
    healthRouter({
      db: () => Promise.resolve(),
      queue: () => Promise.reject(new Error('down')),
    }),
  );
  app.use(notFoundHandler());
  app.use(errorHandler(logger));
  return app;
}

describe('@ryh/http', () => {
  const app = buildApp();

  it('returns validated data', async () => {
    const res = await request(app).post('/echo').send({ email: 'a@b.com', age: 30 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ email: 'a@b.com', age: 30 });
  });

  it('lists every invalid field as problem details', async () => {
    const res = await request(app).post('/echo').send({ email: 'nope', age: 12 });
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.body.code).toBe('validation_failed');
    expect(res.body.errors.map((e: { field: string }) => e.field)).toEqual(['email', 'age']);
  });

  it('returns stable error codes for known errors', async () => {
    const res = await request(app).get('/conflict');
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'email_taken', title: 'Email already registered' });
  });

  it('adds extension fields and a Retry-After header', async () => {
    const res = await request(app).get('/locked');
    expect(res.status).toBe(423);
    expect(res.body).toMatchObject({ code: 'account_locked', retryAfterSeconds: 899.2 });
    expect(res.headers['retry-after']).toBe('900');
  });

  it('hides internals on unexpected errors, including async ones', async () => {
    const res = await request(app).get('/boom');
    expect(res.status).toBe(500);
    expect(res.body.code).toBe('internal_error');
    expect(JSON.stringify(res.body)).not.toMatch(/password/);
  });

  it('rejects malformed and oversized JSON', async () => {
    const bad = await request(app).post('/echo').set('content-type', 'application/json').send('{');
    expect(bad.body.code).toBe('invalid_json');
    const big = await request(app)
      .post('/echo')
      .send({ email: 'x'.repeat(2000) });
    expect(big.status).toBe(413);
  });

  it('reuses a safe incoming request ID and replaces an unsafe one', async () => {
    const kept = await request(app).get('/health/live').set('x-request-id', 'req-12345678');
    expect(kept.headers['x-request-id']).toBe('req-12345678');
    const replaced = await request(app).get('/health/live').set('x-request-id', 'bad id <script>');
    expect(replaced.headers['x-request-id']).not.toBe('bad id <script>');
  });

  it('reports readiness per dependency', async () => {
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'down', checks: { db: 'ok', queue: 'down' } });
  });

  it('returns 404 problem details for unknown routes and hides x-powered-by', async () => {
    const res = await request(app).get('/nowhere');
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('route_not_found');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
