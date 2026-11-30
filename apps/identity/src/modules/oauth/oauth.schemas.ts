import { z } from 'zod';
import { fullNameSchema } from '../../shared/fields';

/** "Continue with Google" / "Sign up with Google" */
export const googleSignInSchema = z.object({
  idToken: z.string().min(1).max(4096),
  /** Optional: the nonce the frontend gave Google, to stop a token being replayed. */
  nonce: z.string().min(1).max(256).optional(),
  rememberMe: z.boolean().default(false),
});

/** "Continue with Apple". Apple only shares the name the first time, so the frontend passes it on. */
export const appleSignInSchema = googleSignInSchema.extend({
  fullName: fullNameSchema.optional(),
});
