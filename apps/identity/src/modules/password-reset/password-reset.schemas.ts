import { z } from 'zod';
import { emailSchema } from '../../shared/fields';
import { passwordSchema } from '../../shared/password';

/** "Reset your password" → "Email me a reset link" (and "Send a new reset link"). */
export const forgotPasswordSchema = z.object({ email: emailSchema });

/** Opening the link: decides between "Choose a new password" and "This link has expired". */
export const checkResetTokenSchema = z.object({ token: z.string().min(1).max(200) });

/** "Choose a new password" → "Update password" */
export const resetPasswordSchema = z.object({
  token: z.string().min(1).max(200),
  password: passwordSchema,
});
