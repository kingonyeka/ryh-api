import { z } from 'zod';

/**
 * Settings every service needs. Services extend this with their own keys:
 *
 *   const schema = baseConfigSchema.extend({ RESEND_API_KEY: z.string().min(1) });
 */
export const baseConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
  SERVICE_NAME: z.string().min(1),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  RABBITMQ_URL: z.string().url(),

  /** JWKS endpoint of the Identity service, used to verify access tokens. */
  AUTH_JWKS_URL: z.string().url(),
  AUTH_ISSUER: z.string().min(1),
  AUTH_AUDIENCE: z.string().min(1).default('ryh-api'),

  /** Graceful shutdown window before the process is killed (Kubernetes terminationGracePeriod). */
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
});

export type BaseConfig = z.infer<typeof baseConfigSchema>;
