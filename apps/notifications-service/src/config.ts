import { baseConfigSchema, loadConfig } from '@ryh/config';
import { z } from 'zod';

/**
 * Notifications configuration. Provider keys are optional until the integration that uses
 * them is implemented; make each one required (remove .optional()) in the same pull
 * request that starts using it, so a missing secret fails the deploy on boot.
 */
export const configSchema = baseConfigSchema.extend({
  SERVICE_NAME: z.string().default('notifications-service'),
  PORT: z.coerce.number().int().default(3015),
  RESEND_API_KEY: z.string().min(1).optional(),
  RESEND_WEBHOOK_SECRET: z.string().min(1).optional(),
  EMAIL_FROM: z.string().min(1).optional(),
  TWILIO_ACCOUNT_SID: z.string().min(1).optional(),
  TWILIO_AUTH_TOKEN: z.string().min(1).optional(),
  TWILIO_MESSAGING_SERVICE_SID: z.string().min(1).optional(),
});

export type AppConfig = z.infer<typeof configSchema>;

export const readConfig = (env: Record<string, string | undefined> = process.env): AppConfig =>
  loadConfig(configSchema, env);
