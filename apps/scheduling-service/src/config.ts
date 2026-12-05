import { baseConfigSchema, loadConfig } from '@ryh/config';
import { z } from 'zod';

/**
 * Scheduling & Booking configuration. Provider keys are optional until the integration that uses
 * them is implemented; make each one required (remove .optional()) in the same pull
 * request that starts using it, so a missing secret fails the deploy on boot.
 */
export const configSchema = baseConfigSchema.extend({
  SERVICE_NAME: z.string().default('scheduling-service'),
  PORT: z.coerce.number().int().default(3007),
  HOLD_TTL_SECONDS: z.string().min(1).optional(),
  JOIN_WINDOW_MINUTES: z.string().min(1).optional(),
});

export type AppConfig = z.infer<typeof configSchema>;

export const readConfig = (env: Record<string, string | undefined> = process.env): AppConfig =>
  loadConfig(configSchema, env);
