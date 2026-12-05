import { baseConfigSchema, loadConfig } from '@ryh/config';
import { z } from 'zod';

/**
 * Video Streaming configuration (Vimeo).
 * Provider secrets remain optional at boot until configured in the target environment
 * so liveness/readiness probes and container smoke tests can start cleanly; runtime
 * calls to Vimeo or signed payment webhooks validate their required secret on use.
 */
export const configSchema = baseConfigSchema.extend({
  SERVICE_NAME: z.string().default('video-service'),
  PORT: z.coerce.number().int().default(3009),
  VIMEO_API_BASE_URL: z.string().url().default('https://api.vimeo.com'),
  VIMEO_ACCESS_TOKEN: z.string().min(1).optional(),
  VIMEO_WEBHOOK_SECRET: z.string().min(1).optional(),
  PAYMENT_WEBHOOK_SECRET: z.string().min(1).optional(),
});

export type AppConfig = z.infer<typeof configSchema>;

export const readConfig = (env: Record<string, string | undefined> = process.env): AppConfig =>
  loadConfig(configSchema, env);
