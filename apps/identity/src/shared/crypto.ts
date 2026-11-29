import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

/** Turns a secret value (code, link token, refresh token) into what we store in the database. */
export type TokenHasher = (value: string) => string;

/**
 * HMAC-SHA256 with a server-side secret. Unlike a plain hash, a stolen database can't be used
 * to brute-force 6-digit codes, because the attacker would also need the secret.
 */
export function createTokenHasher(secret: string): TokenHasher {
  return (value) => createHmac('sha256', secret).update(value).digest('base64url');
}

/** A URL-safe random token for links and refresh cookies (256 bits by default). */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** A random numeric code, e.g. "048216". Uses a cryptographic random source. */
export function randomCode(digits = 6): string {
  return randomInt(0, 10 ** digits)
    .toString()
    .padStart(digits, '0');
}

/** Compares two strings in constant time, so response timing can't reveal how close a guess was. */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
