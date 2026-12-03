import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Compares two strings in constant time (signatures). */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** A short random code without look-alike characters (0/O, 1/I), e.g. 7KQ4M2XD. */
export function randomCode(length = 8): string {
  const bytes = randomBytes(length);
  return Array.from(bytes, (byte) => ALPHABET[byte % ALPHABET.length]).join('');
}
