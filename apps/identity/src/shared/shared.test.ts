import { createTokenHasher, randomCode, randomToken, safeEqual } from './crypto';
import { maskEmail, maskPhone } from './fields';
import { hashPassword, verifyPassword } from './password';

describe('crypto helpers', () => {
  it('hashes deterministically with the secret', () => {
    const hashA = createTokenHasher('secret-a');
    const hashB = createTokenHasher('secret-b');
    expect(hashA('123456')).toBe(hashA('123456'));
    expect(hashA('123456')).not.toBe(hashB('123456'));
  });

  it('makes 6-digit codes and long random tokens', () => {
    expect(randomCode()).toMatch(/^\d{6}$/);
    expect(randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('compares in constant time, including different lengths', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('masking', () => {
  it('masks emails and phone numbers like the screens do', () => {
    expect(maskEmail('tolu.adebayo@example.com')).toBe('t•••@example.com');
    expect(maskEmail('broken')).toBe('b•••@');
    expect(maskPhone('+15550142290')).toBe('+1••••••2290');
    expect(maskPhone('+1234567')).toBe('+1•••4567');
  });
});

describe('passwords', () => {
  it('verifies the right password and rejects the wrong one or a broken hash', async () => {
    const stored = await hashPassword('Reclaim2026');
    expect(await verifyPassword(stored, 'Reclaim2026')).toBe(true);
    expect(await verifyPassword(stored, 'reclaim2026')).toBe(false);
    expect(await verifyPassword('not-a-hash', 'Reclaim2026')).toBe(false);
  });
});
