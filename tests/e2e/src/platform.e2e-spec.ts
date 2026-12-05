import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { type DynamicModule, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createTestTokens, TEST_AUDIENCE, TEST_ISSUER, type TestTokens } from '@ryh/testing';
import request from 'supertest';

/**
 * Platform contract, checked for all 19 microservices in one run: each one boots with the
 * shared stack, exposes probes, answers its gateway prefix, denies by default, returns
 * RFC 9457 errors and publishes an OpenAPI document. Runs without Docker.
 */
interface ServiceEntry {
  name: string;
  title: string;
  prefix: string;
  port: number;
  phase: number;
}

const root = join(__dirname, '..', '..', '..');
const { services } = JSON.parse(
  readFileSync(join(root, 'tools/generators/service/services.json'), 'utf8'),
) as {
  services: ServiceEntry[];
};

type AppModuleType = { forRoot(config: unknown, overrides: { tokenVerifier: unknown }): DynamicModule };
type Bootstrap = { configureApp(app: INestApplication, o: { swagger: boolean }): INestApplication };
type Config = { readConfig(env: Record<string, string>): unknown };

const testEnv = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgres://ryh:ryh@localhost:5432/ryh',
  REDIS_URL: 'redis://localhost:6379',
  RABBITMQ_URL: 'amqp://guest:guest@localhost:5672',
  AUTH_JWKS_URL: 'http://localhost:3001/.well-known/jwks.json',
  AUTH_ISSUER: TEST_ISSUER,
  AUTH_AUDIENCE: TEST_AUDIENCE,
};

describe.each(services)('platform contract: $title ($name-service)', (svc) => {
  let app: INestApplication;
  let tokens: TestTokens;

  beforeAll(async () => {
    const dir = join(root, 'apps', `${svc.name}-service`, 'src');
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { AppModule } = require(join(dir, 'app.module')) as { AppModule: AppModuleType };
    const { configureApp } = require(join(dir, 'bootstrap')) as Bootstrap;
    const { readConfig } = require(join(dir, 'config')) as Config;
    /* eslint-enable @typescript-eslint/no-require-imports */

    tokens = await createTestTokens();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.forRoot(readConfig(testEnv), { tokenVerifier: tokens.verifier })],
    }).compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }), { swagger: true });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('passes liveness and readiness probes', async () => {
    await request(app.getHttpServer()).get('/health/live').expect(200);
    await request(app.getHttpServer()).get('/health/ready').expect(200);
  });

  it(`answers its gateway prefix /v1/${svc.prefix}`, async () => {
    const res = await request(app.getHttpServer()).get(`/v1/${svc.prefix}/meta`).expect(200);
    expect(res.body).toMatchObject({ service: `${svc.name}-service`, phase: svc.phase });
  });

  it('denies by default with RFC 9457 problem details and a correlation ID', async () => {
    const res = await request(app.getHttpServer())
      .get(`/v1/${svc.prefix}/meta/whoami`)
      .set('x-request-id', 'e2e-contract-0001')
      .expect(401);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({ code: 'unauthenticated', correlationId: 'e2e-contract-0001' });
  });

  it('accepts a staff token and a patient token', async () => {
    for (const kind of ['staff', 'patient'] as const) {
      const token = await tokens.issue({ sub: `${kind}_1`, kind });
      await request(app.getHttpServer())
        .get(`/v1/${svc.prefix}/meta/whoami`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
    }
  });

  it('publishes its OpenAPI document', async () => {
    const res = await request(app.getHttpServer()).get('/docs/openapi.json').expect(200);
    expect(res.body.openapi).toMatch(/^3\./);
  });
});
