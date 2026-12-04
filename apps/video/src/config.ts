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

const optionalText = () =>
  z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined);

/** "app.example.com, example.com" → hostnames (no scheme, no path). */
const domainList = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((d) =>
        d
          .trim()
          .replace(/^https?:\/\//, '')
          .replace(/\/.*$/, ''),
      )
      .filter(Boolean),
  )
  .pipe(z.array(z.string().regex(/^[a-z0-9.-]+(:\d+)?$/i, 'Use hostnames, e.g. app.example.com')));

/** Every setting the video service reads. It refuses to start if any is missing or invalid. */
export const videoEnvSchema = baseEnvSchema
  .extend({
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
    /** Render: the "video" database inside the shared Postgres, made on first start. */
    VIDEO_DATABASE_NAME: optionalText(),
    CREATE_DATABASE_IF_MISSING: flag(false),

    /** Events in (purchases) and out (access granted, completed). */
    RABBITMQ_URL: optionalText(),
    /** Services to wake after publishing events (Render free plan sleeps). */
    WAKE_URLS: z
      .string()
      .default('')
      .transform((value) =>
        value
          .split(',')
          .map((u) => u.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.url())),
    /** How often to ask Vimeo about videos still processing. */
    JOBS_INTERVAL_MS: z.coerce.number().int().min(1000).default(60_000),

    /** vimeo, or fake (local and tests: no Vimeo, a test player page). */
    VIDEO_PROVIDER: z.enum(['vimeo', 'fake']).default('fake'),
    /**
     * Vimeo → developer.vimeo.com/apps → your app → personal access token with the public,
     * private, edit, upload and video_files scopes.
     */
    VIMEO_ACCESS_TOKEN: optionalText(),
    /** Where the player may be embedded: the app's hostnames (Vimeo domain-level privacy). */
    VIMEO_EMBED_DOMAINS: domainList,
    /** `fake` in production only if this is true (staging before Vimeo is set up). */
    ALLOW_FAKE_VIDEO: flag(false),
    /** The gateway's public URL (the fake provider's test player). */
    PUBLIC_API_URL: z.url().default('http://localhost:8000'),
  })
  .superRefine((env, ctx) => {
    if (env.VIDEO_PROVIDER === 'vimeo') {
      if (!env.VIMEO_ACCESS_TOKEN) {
        ctx.addIssue({
          code: 'custom',
          path: ['VIMEO_ACCESS_TOKEN'],
          message: 'is required when VIDEO_PROVIDER=vimeo',
        });
      }
      if (env.VIMEO_EMBED_DOMAINS.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['VIMEO_EMBED_DOMAINS'],
          message: "is required when VIDEO_PROVIDER=vimeo (the app's hostnames)",
        });
      }
    }
    if (env.VIDEO_PROVIDER === 'fake' && env.NODE_ENV === 'production' && !env.ALLOW_FAKE_VIDEO) {
      ctx.addIssue({
        code: 'custom',
        path: ['VIDEO_PROVIDER'],
        message:
          'fake in production: set VIDEO_PROVIDER=vimeo (or ALLOW_FAKE_VIDEO=true on staging)',
      });
    }
  });

export type VideoConfig = z.infer<typeof videoEnvSchema>;

export const loadVideoConfig = (env: NodeJS.ProcessEnv = process.env) =>
  loadConfig(videoEnvSchema, env);
