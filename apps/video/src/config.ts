import { baseEnvSchema, loadConfig, z } from '@ryh/config';

const flag = (defaultValue: boolean) =>
  z
    .enum(['true', 'false'])
    .default(defaultValue ? 'true' : 'false')
    .transform((value) => value === 'true');

/** "https://a.com, https://b.com" → ['https://a.com', 'https://b.com'] */
const originList = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  )
  .pipe(z.array(z.url()));

/** Every setting the video service reads. It refuses to start if any is missing or invalid. */
export const videoEnvSchema = baseEnvSchema.extend({
  PORT: z.coerce.number().int().min(1).max(65535).default(3007),

  VIDEO_DATABASE_URL: z.url(),
  /** true on Render (managed Postgres); false locally. */
  VIDEO_DATABASE_SSL: flag(false),

  /** Must match identity's JWT_ISSUER and JWT_AUDIENCE: tokens from anyone else are refused. */
  JWT_ISSUER: z.url(),
  JWT_AUDIENCE: z.string().min(1),
  /** identity's public keys, e.g. http://localhost:3001/.well-known/jwks.json. Cached. */
  IDENTITY_JWKS_URL: z.url(),

  /** Browser origins allowed to call this API (used when Kong isn't in front). */
  CORS_ORIGINS: originList,
  /** true when Kong adds the CORS headers (local with Kong, and on Render). */
  CORS_VIA_GATEWAY: flag(false),
  /** Shared secret Kong adds to every request. When set, requests without it are refused. */
  GATEWAY_SECRET: z
    .string()
    .optional()
    .transform((value) => value || undefined)
    .pipe(z.string().min(32).optional()),

  /** Apply migrations at start-up (single instance only, e.g. Render's free plan). */
  MIGRATE_ON_START: flag(false),
});

export type VideoConfig = z.infer<typeof videoEnvSchema>;

export const loadVideoConfig = (env: NodeJS.ProcessEnv = process.env) =>
  loadConfig(videoEnvSchema, env);
