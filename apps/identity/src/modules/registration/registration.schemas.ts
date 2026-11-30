import { z } from 'zod';
import { emailSchema, fullNameSchema, phoneSchema } from '../../shared/fields';
import { passwordSchema } from '../../shared/password';

/** Step 1 · Your details */
export const startRegistrationSchema = z.object({
  fullName: fullNameSchema,
  email: emailSchema,
  phone: phoneSchema,
});

/** Step 2 · Verify it's you */
export const verifyRegistrationSchema = z.object({
  registrationId: z.uuid('Invalid registration'),
  code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code'),
});

/** "Didn't get it? Resend code" */
export const resendRegistrationCodeSchema = z.object({
  registrationId: z.uuid('Invalid registration'),
});

/** Step 3 · Create a password */
export const completeRegistrationSchema = z.object({
  registrationToken: z.string().min(1),
  password: passwordSchema,
  rememberMe: z.boolean().default(true),
});

export type StartRegistrationInput = z.infer<typeof startRegistrationSchema>;
