import { baseConfigSchema, loadConfig } from '@ryh/config';
import { z } from 'zod';

/**
 * Identity & Access configuration. Provider keys are optional until the integration that uses
 * them is implemented; make each one required (remove .optional()) in the same pull
 * request that starts using it, so a missing secret fails the deploy on boot.
 */
export const configSchema = baseConfigSchema.extend({
  SERVICE_NAME: z.string().default('identity-service'),
  PORT: z.coerce.number().int().default(3001),
  JWT_PRIVATE_KEY_PEM: z.string().min(1).optional(),
  JWT_KEY_ID: z.string().min(1).optional(),
  MAGIC_LINK_BASE_URL: z.string().min(1).optional(),
  TWILIO_VERIFY_SERVICE_SID: z.string().min(1).optional(),
});

export type AppConfig = z.infer<typeof configSchema>;

export const readConfig = (env: Record<string, string | undefined> = process.env): AppConfig =>
  loadConfig(configSchema, env);
