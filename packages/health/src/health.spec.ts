import 'reflect-metadata';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { type DependencyCheck } from './dependency-check';
import { HealthModule } from './health.module';

class FakeCheck implements DependencyCheck {
  constructor(
    public readonly name: string,
    public healthy = true,
  ) {}
  check() {
    return this.healthy ? Promise.resolve() : Promise.reject(new Error('connection refused'));
  }
}

describe('HealthModule', () => {
  let app: INestApplication;
  const postgres = new FakeCheck('postgres');
  const redis = new FakeCheck('redis');

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        HealthModule.forRoot({
          checks: [
            { provide: 'pg', useValue: postgres },
            { provide: 'redis', useValue: redis },
          ],
          inject: ['pg', 'redis'],
        }),
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  });

  afterEach(() => {
    postgres.healthy = true;
    redis.healthy = true;
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /health/live is 200 even when a dependency is down', async () => {
    postgres.healthy = false;
    await request(app.getHttpServer()).get('/health/live').expect(200);
  });

  it('GET /health/ready is 200 when every dependency is up', async () => {
    const res = await request(app.getHttpServer()).get('/health/ready').expect(200);
    expect(res.body).toMatchObject({
      status: 'ok',
      info: { postgres: { status: 'up' }, redis: { status: 'up' } },
    });
  });

  it('GET /health/ready is 503 and names the failing dependency', async () => {
    redis.healthy = false;
    const res = await request(app.getHttpServer()).get('/health/ready').expect(503);
    expect(res.body).toMatchObject({
      status: 'error',
      error: { redis: { status: 'down', reason: 'connection refused' } },
    });
  });
});

describe('HealthModule edge cases', () => {
  it('reports a check that hangs as down after the timeout, and non-Error rejections as unavailable', async () => {
    const hanging: DependencyCheck = { name: 'rabbitmq', check: () => new Promise<void>(() => undefined) };
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    const weird: DependencyCheck = { name: 'minio', check: () => Promise.reject('nope') };
    const moduleRef = await Test.createTestingModule({
      imports: [
        HealthModule.forRoot({
          checks: [
            { provide: 'mq', useValue: hanging },
            { provide: 's3', useValue: weird },
          ],
          inject: ['mq', 's3'],
        }),
      ],
    }).compile();
    const app = moduleRef.createNestApplication({ logger: false });
    await app.init();

    // Real timers: the check timeout is 1 s, so this test takes about a second.
    const res = await request(app.getHttpServer()).get('/health/ready');

    expect(res.status).toBe(503);
    expect(res.body.error).toMatchObject({
      rabbitmq: { status: 'down', reason: 'timed out after 1000 ms' },
      minio: { status: 'down', reason: 'unavailable' },
    });
    await app.close();
  });

  it('works with no dependency checks', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [HealthModule.forRoot()] }).compile();
    const app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    await request(app.getHttpServer()).get('/health/ready').expect(200);
    await app.close();
  });
});
