export interface StoredResponse {
  statusCode: number;
  body: unknown;
}

export type BeginResult =
  | { state: 'new' }
  | { state: 'in_progress' }
  | { state: 'mismatch' }
  | { state: 'completed'; response: StoredResponse };

/**
 * Persists idempotency records. `begin` must be atomic: of two concurrent requests with
 * the same key, exactly one gets `new`.
 */
export interface IdempotencyStore {
  begin(key: string, requestHash: string, ttlMs: number): Promise<BeginResult>;
  complete(key: string, requestHash: string, response: StoredResponse, ttlMs: number): Promise<void>;
  /** Drop an in-progress record after a failure so the client can retry. */
  release(key: string): Promise<void>;
}

export const IDEMPOTENCY_STORE = Symbol('RYH_IDEMPOTENCY_STORE');

interface Record_ {
  hash: string;
  status: 'in_progress' | 'completed';
  response?: StoredResponse;
  expiresAt: number;
}

export function decide(
  existing: Pick<Record_, 'hash' | 'status' | 'response'>,
  requestHash: string,
): BeginResult {
  if (existing.hash !== requestHash) return { state: 'mismatch' };
  if (existing.status === 'in_progress' || !existing.response) return { state: 'in_progress' };
  return { state: 'completed', response: existing.response };
}

/** Single-process store for tests and local development. */
export class InMemoryIdempotencyStore implements IdempotencyStore {
  private readonly records = new Map<string, Record_>();

  constructor(private readonly now: () => number = Date.now) {}

  begin(key: string, requestHash: string, ttlMs: number): Promise<BeginResult> {
    const existing = this.records.get(key);
    if (existing && existing.expiresAt > this.now()) return Promise.resolve(decide(existing, requestHash));
    this.records.set(key, { hash: requestHash, status: 'in_progress', expiresAt: this.now() + ttlMs });
    return Promise.resolve({ state: 'new' });
  }

  complete(key: string, requestHash: string, response: StoredResponse, ttlMs: number): Promise<void> {
    this.records.set(key, {
      hash: requestHash,
      status: 'completed',
      response,
      expiresAt: this.now() + ttlMs,
    });
    return Promise.resolve();
  }

  release(key: string): Promise<void> {
    this.records.delete(key);
    return Promise.resolve();
  }
}
