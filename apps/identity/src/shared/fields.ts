import { z } from 'zod';

/** Trimmed and lowercased, so Tolu@Example.com and tolu@example.com are the same account. */
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email('Enter a valid email address'));

/**
 * Accepts what people type, e.g. "+1 (555) 014-2290", and stores E.164: +15550142290.
 * The country code is required so SMS reaches the right country.
 */
export const phoneSchema = z
  .string()
  .trim()
  .transform((value) => value.replace(/[\s().-]/g, ''))
  .pipe(
    z
      .string()
      .regex(
        /^\+[1-9]\d{7,14}$/,
        'Enter your mobile number with the country code, e.g. +1 555 014 2290',
      ),
  );

export const fullNameSchema = z
  .string()
  .trim()
  .min(2, 'Enter your full name')
  .max(100, 'Use at most 100 characters');

/** tolu.adebayo@example.com → t•••@example.com (as on the "No account found" screen). */
export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  return `${local.slice(0, 1)}•••@${domain}`;
}

/** +15550142290 → +1•••••••2290 */
export function maskPhone(phone: string): string {
  return `${phone.slice(0, 2)}${'•'.repeat(Math.max(phone.length - 6, 3))}${phone.slice(-4)}`;
}
