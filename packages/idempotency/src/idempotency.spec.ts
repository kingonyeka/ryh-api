import 'reflect-metadata';
import { Body, Controller, type INestApplication, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ProblemDetailsFilter } from '@ryh/errors';
import request from 'supertest';

import { canonicalJson, requestFingerprint } from './hash';
import { Idempotent } from './idempotency.interceptor';
import { IdempotencyModule } from './idempotency.module';
import { RedisIdempotencyStore, type RedisLike } from './redis.store';
import { InMemoryIdempotencyStore } from './store';

const KEY = 'c0ffee00-1111-4222-8333-444455556666';

@Controller('orders')
class OrdersController {
  created = 0;
  failNext = false;

  @Post()
  @Idempotent()
  create(@Body() body: { productId: string }) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('payment provider timeout');
    }
    this.created += 1;
    return { orderId: `ord_${this.created}`, productId: body.productId };
  }

  @Post('free')
  notIdempotent() {
    return { ok: true };
  }
}

describe('IdempotencyInterceptor', () => {
  let app: INestApplication;
  let controller: OrdersController;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [IdempotencyModule.forRoot(new InMemoryIdempotencyStore())],
      controllers: [OrdersController],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new ProblemDetailsFilter());
    await app.init();
    controller = moduleRef.get(OrdersController);
  });

  afterEach(async () => {
    await app.close();
  });

  const post = (key: string | undefined, body: object = { productId: 'fit-30' }) => {
    const req = request(app.getHttpServer()).post('/orders').send(body);
    return key ? req.set('Idempotency-Key', key) : req;
  };

  it('rejects a request without an Idempotency-Key', async () => {
    const res = await post(undefined).expect(400);
    expect(res.body.code).toBe('validation_failed');
  });

  it('rejects a malformed key', async () => {
    await post('short').expect(400);
  });

  it('runs the handler once and replays the stored response for a retry', async () => {
    const first = await post(KEY).expect(201);
    const retry = await post(KEY).expect(201);

    expect(retry.body).toEqual(first.body);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(controller.created).toBe(1);
  });

  it('treats the same body with keys in a different order as the same request', async () => {
    await post(KEY, { productId: 'fit-30', currency: 'USD' }).expect(201);
    await post(KEY, { currency: 'USD', productId: 'fit-30' }).expect(201);
    expect(controller.created).toBe(1);
  });

  it('returns 422 when a key is reused with a different body', async () => {
    await post(KEY).expect(201);
    const res = await post(KEY, { productId: 'strategy-75' }).expect(422);
    expect(res.body.code).toBe('idempotency_key_reused');
  });

  it('releases the key when the handler fails, so the client can retry', async () => {
    controller.failNext = true;
    await post(KEY).expect(500);
    await post(KEY).expect(201);
    expect(controller.created).toBe(1);
  });

  it('leaves routes without @Idempotent() untouched', async () => {
    await request(app.getHttpServer()).post('/orders/free').expect(201);
  });
});

describe('InMemoryIdempotencyStore', () => {
  it('reports in_progress for a concurrent duplicate', async () => {
    const store = new InMemoryIdempotencyStore();
    await store.begin('k', 'h', 1000);
    await expect(store.begin('k', 'h', 1000)).resolves.toEqual({ state: 'in_progress' });
  });

  it('forgets records after their TTL', async () => {
    let now = 0;
    const store = new InMemoryIdempotencyStore(() => now);
    await store.complete('k', 'h', { statusCode: 201, body: {} }, 1000);
    now = 1001;
    await expect(store.begin('k', 'h', 1000)).resolves.toEqual({ state: 'new' });
  });
});

class FakeRedis implements RedisLike {
  data = new Map<string, string>();
  set(key: string, value: string, _px: 'PX', _ttl: number, nx?: 'NX'): Promise<'OK' | null> {
    if (nx && this.data.has(key)) return Promise.resolve(null);
    this.data.set(key, value);
    return Promise.resolve('OK');
  }
  get(key: string) {
    return Promise.resolve(this.data.get(key) ?? null);
  }
  del(key: string) {
    return Promise.resolve(this.data.delete(key) ? 1 : 0);
  }
}

describe('RedisIdempotencyStore', () => {
  it('lets exactly one first request win, then replays and detects mismatches', async () => {
    const store = new RedisIdempotencyStore(new FakeRedis());

    await expect(store.begin('k', 'h1', 1000)).resolves.toEqual({ state: 'new' });
    await expect(store.begin('k', 'h1', 1000)).resolves.toEqual({ state: 'in_progress' });

    await store.complete('k', 'h1', { statusCode: 201, body: { id: 1 } }, 1000);
    await expect(store.begin('k', 'h1', 1000)).resolves.toEqual({
      state: 'completed',
      response: { statusCode: 201, body: { id: 1 } },
    });
    await expect(store.begin('k', 'h2', 1000)).resolves.toEqual({ state: 'mismatch' });

    await store.release('k');
    await expect(store.begin('k', 'h2', 1000)).resolves.toEqual({ state: 'new' });
  });
});

describe('hashing', () => {
  it('sorts object keys and drops undefined values', () => {
    expect(canonicalJson({ b: 1, a: { d: undefined, c: [2, 1] } })).toBe('{"a":{"c":[2,1]},"b":1}');
  });

  it('includes method and path in the fingerprint', () => {
    expect(requestFingerprint('POST', '/a', {})).not.toBe(requestFingerprint('POST', '/b', {}));
  });
});
