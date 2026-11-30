import { z } from 'zod';
import { emailSchema } from '../../shared/fields';

/** The "Log in" form. The password isn't checked against the rules here, only against the hash. */
export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Enter your password').max(128),
  /** "Keep me logged in" */
  rememberMe: z.boolean().default(false),
});
