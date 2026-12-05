import { type BeginResult, decide, type IdempotencyStore, type StoredResponse } from './store';

/** The subset of ioredis this store uses (keeps the store testable without a server). */
export interface RedisLike {
  set(key: string, value: string, px: 'PX', ttl: number, nx: 'NX'): Promise<'OK' | null>;
  set(key: string, value: string, px: 'PX', ttl: number): Promise<'OK' | null>;
  get(key: string): Promise<string | null>;
  del(key: string): Promise<number>;
}

const PREFIX = 'ryh:idem:';

/**
 * Production store. `SET key value PX ttl NX` is atomic in Redis, so only one of two
 * concurrent first requests wins. Payment routes also keep a PostgreSQL copy (see
 * docs/architecture/idempotency.md); this store is the fast path.
 */
export class RedisIdempotencyStore implements IdempotencyStore {
  constructor(private readonly redis: RedisLike) {}

  async begin(key: string, requestHash: string, ttlMs: number): Promise<BeginResult> {
    const record = JSON.stringify({ hash: requestHash, status: 'in_progress' });
    const created = await this.redis.set(PREFIX + key, record, 'PX', ttlMs, 'NX');
    if (created === 'OK') return { state: 'new' };

    const raw = await this.redis.get(PREFIX + key);
    if (!raw) return this.begin(key, requestHash, ttlMs); // expired between SET and GET
    return decide(JSON.parse(raw) as Parameters<typeof decide>[0], requestHash);
  }

  async complete(key: string, requestHash: string, response: StoredResponse, ttlMs: number): Promise<void> {
    const record = JSON.stringify({ hash: requestHash, status: 'completed', response });
    await this.redis.set(PREFIX + key, record, 'PX', ttlMs);
  }

  async release(key: string): Promise<void> {
    await this.redis.del(PREFIX + key);
  }
}
