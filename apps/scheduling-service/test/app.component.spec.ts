import 'reflect-metadata';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createTestTokens, TEST_AUDIENCE, TEST_ISSUER, type TestTokens } from '@ryh/testing';
import request from 'supertest';

import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { readConfig } from '../src/config';

const testEnv = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgres://ryh:ryh@localhost:5432/scheduling',
  REDIS_URL: 'redis://localhost:6379',
  RABBITMQ_URL: 'amqp://guest:guest@localhost:5672',
  AUTH_JWKS_URL: 'http://localhost:3001/.well-known/jwks.json',
  AUTH_ISSUER: TEST_ISSUER,
  AUTH_AUDIENCE: TEST_AUDIENCE,
};

describe('Scheduling & Booking service (component)', () => {
  let app: INestApplication;
  let tokens: TestTokens;

  beforeAll(async () => {
    tokens = await createTestTokens();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.forRoot(readConfig(testEnv), { tokenVerifier: tokens.verifier })],
    }).compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }), { swagger: true });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('defaults to its own service name and port', () => {
    const config = readConfig(testEnv);
    expect(config.SERVICE_NAME).toBe('scheduling-service');
    expect(config.PORT).toBe(3007);
  });

  it('GET /health/live answers 200 for the liveness probe', async () => {
    await request(app.getHttpServer()).get('/health/live').expect(200);
  });

  it('GET /health/ready answers 200 when dependencies are up', async () => {
    await request(app.getHttpServer()).get('/health/ready').expect(200);
  });

  it('GET /v1/scheduling/meta is public and reports the service', async () => {
    const res = await request(app.getHttpServer()).get('/v1/scheduling/meta').expect(200);
    expect(res.body).toEqual({ service: 'scheduling-service', title: 'Scheduling & Booking', phase: 1 });
  });

  it('denies by default: protected routes need a token', async () => {
    const res = await request(app.getHttpServer()).get('/v1/scheduling/meta/whoami').expect(401);
    expect(res.headers['content-type']).toContain('application/problem+json');
  });

  it('accepts a valid token', async () => {
    const token = await tokens.issue({ sub: 'usr_1', kind: 'patient' });
    const res = await request(app.getHttpServer())
      .get('/v1/scheduling/meta/whoami')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(res.body).toEqual({ sub: 'usr_1', kind: 'patient' });
  });

  it('sets security headers', async () => {
    const res = await request(app.getHttpServer()).get('/health/live');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('serves the OpenAPI document', async () => {
    const res = await request(app.getHttpServer()).get('/docs/openapi.json').expect(200);
    expect(res.body.info.title).toBe('Scheduling & Booking API');
  });

  it('does not expose API docs when swagger is off (production)', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.forRoot(readConfig(testEnv), { tokenVerifier: tokens.verifier })],
    }).compile();
    const prod = configureApp(moduleRef.createNestApplication({ logger: false }), { swagger: false });
    await prod.init();
    await request(prod.getHttpServer()).get('/docs/openapi.json').expect(404);
    await prod.close();
  });

  it('builds the production token verifier from config when no override is given', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.forRoot(readConfig(testEnv))],
    }).compile();
    const real = moduleRef.createNestApplication({ logger: false });
    await real.init();
    await request(real.getHttpServer()).get('/health/live').expect(200);
    await real.close();
  });
});
