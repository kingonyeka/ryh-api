import {
  base32Decode,
  base32Encode,
  currentStep,
  newRecoveryCodes,
  newTotpSecret,
  normaliseRecoveryCode,
  otpauthUrl,
  SecretBox,
  totpCode,
  verifyTotp,
} from './totp';

// RFC 6238 test secret: ASCII "12345678901234567890".
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('TOTP', () => {
  it('matches the RFC 6238 test vectors (last 6 digits)', () => {
    expect(RFC_SECRET).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(totpCode(RFC_SECRET, currentStep(59_000))).toBe('287082');
    expect(totpCode(RFC_SECRET, currentStep(1_111_111_109_000))).toBe('081804');
    expect(totpCode(RFC_SECRET, currentStep(2_000_000_000_000))).toBe('279037');
  });

  it('round-trips base32 and makes 160-bit secrets', () => {
    const bytes = Buffer.from('any bytes at all');
    expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
    expect(base32Decode(newTotpSecret())).toHaveLength(20);
    expect(() => base32Decode('not base32!')).toThrow();
  });

  it('accepts the current, previous and next code, and refuses reused steps', () => {
    const now = 1_800_000_000_000;
    const step = currentStep(now);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step), null, now)).toBe(step);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step - 1), null, now)).toBe(step - 1);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step + 1), null, now)).toBe(step + 1);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step - 2), null, now)).toBeUndefined();
    // Already used this step: the same code is refused.
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step), step, now)).toBeUndefined();
    expect(verifyTotp(RFC_SECRET, 'abcdef', null, now)).toBeUndefined();
    expect(
      verifyTotp(RFC_SECRET, ` ${totpCode(RFC_SECRET, step).replace(/(\d{3})/, '$1 ')}`, null, now),
    ).toBe(step);
  });

  it('builds the QR code link', () => {
    const url = otpauthUrl('ABC', 'lee@example.com');
    expect(url).toMatch(/^otpauth:\/\/totp\/Reclaim%20Your%20Health%3Alee%40example\.com\?/);
    expect(new URL(url).searchParams.get('secret')).toBe('ABC');
  });

  it('encrypts secrets and refuses tampered ones', () => {
    const box = new SecretBox('a-server-secret-that-is-long-enough-123');
    const sealed = box.seal('JBSWY3DPEHPK3PXP');
    expect(sealed).not.toContain('JBSWY3DPEHPK3PXP');
    expect(box.open(sealed)).toBe('JBSWY3DPEHPK3PXP');
    expect(() => new SecretBox('another-secret-another-secret-0000').open(sealed)).toThrow();
    expect(() => box.open('v2.x.y.z')).toThrow();
  });

  it('makes readable recovery codes and accepts any typing style', () => {
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) expect(code).toMatch(/^[A-Z2-7]{4}-[A-Z2-7]{4}$/);
    expect(normaliseRecoveryCode(' 7kq4 m2xd ')).toBe('7KQ4-M2XD');
  });
});
