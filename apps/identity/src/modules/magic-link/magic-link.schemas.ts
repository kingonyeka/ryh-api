import { z } from 'zod';
import { emailSchema } from '../../shared/fields';

/** "Email me a sign-in link" and "Resend link" */
export const requestMagicLinkSchema = z.object({
  email: emailSchema,
  rememberMe: z.boolean().default(false),
});

/** The frontend page the email links to sends the token from the URL. */
export const verifyMagicLinkSchema = z.object({
  token: z.string().min(1).max(200),
});
