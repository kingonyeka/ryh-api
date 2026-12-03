import { randomUUID } from 'node:crypto';
import { createTestContext, migrate } from '../test/helpers';
import { randomCode, safeEqual } from '../payments/crypto';
import { withIdempotency } from './idempotency';
import { addDays, formatMoney, splitAmount } from './money';

describe('money', () => {
  it('splits totals exactly, leftovers on the first part', () => {
    expect(splitAmount(10000, 3)).toEqual([3334, 3333, 3333]);
    expect(splitAmount(9000, 3)).toEqual([3000, 3000, 3000]);
    expect(splitAmount(1, 3)).toEqual([1, 0, 0]);
    expect(splitAmount(500, 1)).toEqual([500]);
    expect(() => splitAmount(1.5, 2)).toThrow();
    expect(() => splitAmount(100, 0)).toThrow();
  });

  it('formats money', () => {
    expect(formatMoney(123456, 'USD')).toBe('$1,234.56');
    expect(formatMoney(500000, 'NGN')).toBe('₦5,000.00');
    expect(addDays(new Date('2026-01-01T00:00:00Z'), 30).toISOString()).toBe(
      '2026-01-31T00:00:00.000Z',
    );
  });

  it('makes readable codes and compares safely', () => {
    expect(randomCode()).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'ab')).toBe(false);
  });
});

describe('withIdempotency', () => {
  const ctx = createTestContext();
  beforeAll(() => migrate(ctx.database));
  afterAll(() => ctx.database.close());

  it('runs once, replays the answer, and refuses a different body', async () => {
    const scope = `t:${randomUUID()}`;
    let runs = 0;
    const work = () => Promise.resolve({ status: 201, body: { run: ++runs } });
    const first = await withIdempotency(ctx.db, { scope, key: 'k1', body: { a: 1, b: 2 } }, work);
    const again = await withIdempotency(ctx.db, { scope, key: 'k1', body: { b: 2, a: 1 } }, work);
    expect([first, again]).toEqual([
      { status: 201, body: { run: 1 } },
      { status: 201, body: { run: 1 } },
    ]);
    await expect(
      withIdempotency(ctx.db, { scope, key: 'k1', body: { a: 2 } }, work),
    ).rejects.toMatchObject({ code: 'idempotency_key_reused' });
  });

  it('releases the key when the work fails, and refuses a parallel repeat', async () => {
    const scope = `t:${randomUUID()}`;
    await expect(
      withIdempotency(ctx.db, { scope, key: 'k2', body: {} }, () =>
        Promise.reject(new Error('boom')),
      ),
    ).rejects.toThrow('boom');
    let release!: () => void;
    const slow = withIdempotency(ctx.db, { scope, key: 'k2', body: {} }, async () => {
      await new Promise<void>((resolve) => (release = resolve));
      return { status: 200, body: { ok: true } };
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect(
      withIdempotency(ctx.db, { scope, key: 'k2', body: {} }, () =>
        Promise.resolve({ status: 200, body: {} }),
      ),
    ).rejects.toMatchObject({ code: 'request_in_progress' });
    release();
    expect((await slow).body).toEqual({ ok: true });
  });
});
