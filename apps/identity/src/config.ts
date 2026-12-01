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

/** "id-1, id-2" → ['id-1', 'id-2'] */
const idList = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean),
  );

/** Every setting the identity service reads. It refuses to start if any is missing or invalid. */
export const identityEnvSchema = baseEnvSchema
  .extend({
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),

    IDENTITY_DATABASE_URL: z.url(),
    /** true on Render (managed Postgres); false locally. */
    IDENTITY_DATABASE_SSL: flag(false),

    /** Who issues tokens and who they're for. Every service checks both. */
    JWT_ISSUER: z.url(),
    JWT_AUDIENCE: z.string().min(1),
    /** Key ID published in the JWKS; change it when rotating keys. */
    JWT_SIGNING_KEY_ID: z.string().min(1),
    /** The ES256 private key (PEM), base64-encoded so it fits on one line in env files and secrets. */
    JWT_SIGNING_KEY_BASE64: z
      .string()
      .min(1)
      .transform((value) => Buffer.from(value, 'base64').toString('utf8'))
      .refine(
        (pem) => pem.includes('BEGIN PRIVATE KEY'),
        'must be a base64-encoded PEM private key',
      ),

    /** Secret for hashing codes, links and refresh tokens before they are stored. 32+ characters. */
    TOKEN_HASH_SECRET: z.string().min(32),

    /** The client web app, used to build links in emails (sign-in, reset password). */
    APP_URL: z.url(),
    /** Browser origins allowed to call this API, comma-separated. */
    CORS_ORIGINS: originList,

    /**
     * true when Kong sits in front and adds the CORS headers (local with Kong, and on Render).
     * identity then skips its own CORS headers so browsers don't see them twice. The origin
     * check on cookie endpoints still uses CORS_ORIGINS either way.
     */
    CORS_VIA_GATEWAY: flag(false),

    /**
     * Shared secret Kong adds to every request (X-Gateway-Secret). When set, identity refuses
     * requests without it, except its health checks. Empty = off (e.g. tests, no Kong).
     */

    GATEWAY_SECRET: z
      .string()
      .optional()
      .transform((value) => value || undefined)
      .pipe(z.string().min(32).optional()),

    /** Refresh cookie: HTTPS only. Set false only for plain-http local development. */
    REFRESH_COOKIE_SECURE: flag(true),
    /** lax when frontend and API share a site; none when they are on different sites. */
    REFRESH_COOKIE_SAMESITE: z.enum(['lax', 'strict', 'none']).default('lax'),

    /**
     * Google OAuth client IDs (web, iOS, …), comma-separated. Empty = Google sign-in is off
     * and the endpoint answers 503 provider_not_configured.
     */
    GOOGLE_CLIENT_IDS: idList,
    /** Apple Services ID (web) and/or bundle IDs (iOS), comma-separated. Empty = Apple is off. */
    APPLE_CLIENT_IDS: idList,

    /**
     * Apply database migrations when the service starts. Only for a single instance, e.g.
     * Render's free plan, which has no pre-deploy step. Otherwise run migrate.js before deploys.
     */
    MIGRATE_ON_START: flag(false),

    /** Local development only: print sign-up codes and links in the logs. */
    DEV_LOG_AUTH_SECRETS: flag(false),
  })
  .superRefine((env, ctx) => {
    if (env.REFRESH_COOKIE_SAMESITE === 'none' && !env.REFRESH_COOKIE_SECURE) {
      ctx.addIssue({
        code: 'custom',
        path: ['REFRESH_COOKIE_SECURE'],
        message: 'must be true when REFRESH_COOKIE_SAMESITE is none',
      });
    }
    if (env.DEV_LOG_AUTH_SECRETS && env.NODE_ENV === 'production') {
      ctx.addIssue({
        code: 'custom',
        path: ['DEV_LOG_AUTH_SECRETS'],
        message: 'must never be true in production',
      });
    }
  });

export type IdentityConfig = z.infer<typeof identityEnvSchema>;

export const loadIdentityConfig = (env: NodeJS.ProcessEnv = process.env) =>
  loadConfig(identityEnvSchema, env);
