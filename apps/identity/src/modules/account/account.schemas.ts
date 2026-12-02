import { z } from 'zod';
import { emailSchema, phoneSchema } from '../../shared/fields';
import { passwordSchema } from '../../shared/password';

const nameSchema = (label: string) =>
  z.string().trim().min(1, `Enter your ${label}`).max(50, 'Use at most 50 characters');

const optionalLine = (max = 200) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters`)
    .nullable()
    .optional()
    .transform((value) => value || null);

/** True for IANA names such as America/New_York or Africa/Lagos. */
export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return value.includes('/') || value === 'UTC';
  } catch {
    return false;
  }
}

export const addressSchema = z.object({
  line1: optionalLine(),
  line2: optionalLine(),
  city: optionalLine(100),
  region: optionalLine(100),
  postalCode: optionalLine(20),
  country: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, 'Use a 2-letter country code, e.g. US')
    .nullable()
    .optional()
    .transform((value) => value || null),
});

export const emergencyContactSchema = z.object({
  name: z.string().trim().min(2, 'Enter their name').max(100),
  relationship: z.string().trim().min(2, 'Enter how you know them').max(50),
  phone: phoneSchema,
});

/**
 * PATCH /v1/account/profile. Every part is optional, so each section of the page
 * (Personal details, Address & time zone, Emergency contact) can save on its own.
 * null clears the address or emergency contact.
 */
export const updateProfileSchema = z
  .object({
    firstName: nameSchema('first name').optional(),
    lastName: nameSchema('last name').optional(),
    timeZone: z
      .string()
      .trim()
      .refine(isTimeZone, 'Choose a time zone, e.g. America/New_York')
      .optional(),
    address: addressSchema.nullable().optional(),
    emergencyContact: emergencyContactSchema.nullable().optional(),
  })
  .strict()
  .refine((input) => Object.keys(input).length > 0, 'Send at least one field to change');

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

/**
 * Security → Change password. currentPassword is required when the account has a password;
 * accounts made with Google or Apple can set their first password without one.
 */
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128).optional(),
  newPassword: passwordSchema,
});

export const changeEmailSchema = z.object({ email: emailSchema });
export const changePhoneSchema = z.object({ phone: phoneSchema });
export const verifyContactSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit code'),
});
