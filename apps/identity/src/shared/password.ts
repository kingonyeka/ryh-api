import { hash, verify } from '@node-rs/argon2';
import { z } from 'zod';

/**
 * Argon2id (the library's default algorithm) with OWASP's recommended minimum settings:
 * 19 MiB of memory, 2 iterations, 1 thread. The settings are stored inside each hash.
 */
const ARGON2_OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export const hashPassword = (password: string): Promise<string> => hash(password, ARGON2_OPTIONS);

/** Never throws: a malformed stored hash simply doesn't match. */
export async function verifyPassword(storedHash: string, password: string): Promise<boolean> {
  try {
    return await verify(storedHash, password);
  } catch {
    return false;
  }
}

/** The rules shown under the password field: 8+ characters, a number, an uppercase letter. */
export const passwordSchema = z
  .string()
  .min(8, 'Use at least 8 characters')
  // An upper limit stops someone sending a huge "password" to make hashing slow.
  .max(128, 'Use at most 128 characters')
  .regex(/[0-9]/, 'Include a number')
  .regex(/[A-Z]/, 'Include an uppercase letter');
