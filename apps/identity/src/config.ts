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

/** Optional text: an empty value (e.g. `S3_ENDPOINT=` in .env) counts as not set. */
const optionalText = () =>
  z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined);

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
    /** The admin web app, used to build staff invite and reset-password links. */
    ADMIN_APP_URL: z.url(),
    /** Browser origins allowed to call this API, comma-separated (client and admin apps). */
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

    /**
     * First super admin, created at start-up only if there are no staff at all (an invite email
     * is sent). For hosts without a shell; elsewhere use `pnpm staff:create`. Set both or neither.
     */
    BOOTSTRAP_ADMIN_EMAIL: optionalText().pipe(z.email().optional()),
    BOOTSTRAP_ADMIN_NAME: optionalText(),

    /** Local development only: print sign-up codes and links in the logs. */
    DEV_LOG_AUTH_SECRETS: flag(false),

    /**
     * RabbitMQ (amqp://user:password@host:5672). When set, identity publishes its saved events
     * (the outbox) so the comms service sends the emails and texts. Empty = events wait in the
     * outbox until it is set (e.g. staging before RabbitMQ exists there).
     */
    /**
     * Health-check URLs pinged (at most once a minute) after events are published, to wake
     * services that sleep when idle (Render's free plan). Comma-separated; empty = off.
     */
    WAKE_URLS: originList,

    RABBITMQ_URL: optionalText().pipe(
      z
        .string()
        .regex(/^amqps?:\/\//, 'must start with amqp:// or amqps://')
        .optional(),
    ),

    /**
     * Where profile photos are saved. No default, so every environment says it explicitly:
     *   s3          your laptop (MinIO) and AWS (Amazon S3)
     *   cloudinary  Render staging
     *   memory      tests only (refused in production)
     */
    STORAGE_DRIVER: z.enum(['s3', 'cloudinary', 'memory']),

    /** Cloudinary: cloudinary://<api_key>:<api_secret>@<cloud_name>. A secret. */
    CLOUDINARY_URL: optionalText(),
    /** Keeps environments apart inside one Cloudinary account. */
    CLOUDINARY_FOLDER: z.string().trim().default('ryh'),

    /** S3 / MinIO bucket and region. */
    S3_BUCKET: optionalText(),
    S3_REGION: optionalText(),
    /** Base of public photo URLs: CloudFront on AWS, http://localhost:9000/<bucket> for MinIO. */
    S3_PUBLIC_BASE_URL: optionalText().pipe(z.url().optional()),
    /** MinIO only (http://localhost:9000). Leave empty on AWS. */
    S3_ENDPOINT: optionalText().pipe(z.url().optional()),
    /** MinIO only. On AWS leave both empty: the server's IAM role provides access. */
    S3_ACCESS_KEY_ID: optionalText(),
    S3_SECRET_ACCESS_KEY: optionalText(),
    /** Local MinIO only: create the bucket at startup. */
    S3_CREATE_BUCKET: flag(false),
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

    if (!env.BOOTSTRAP_ADMIN_EMAIL !== !env.BOOTSTRAP_ADMIN_NAME) {
      ctx.addIssue({
        code: 'custom',
        path: ['BOOTSTRAP_ADMIN_NAME'],
        message: 'set both BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_NAME, or neither',
      });
    }

    const required = (keys: (keyof typeof env)[], why: string) => {
      for (const key of keys) {
        if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: `is required ${why}` });
      }
    };
    if (env.STORAGE_DRIVER === 'cloudinary') {
      required(['CLOUDINARY_URL'], 'when STORAGE_DRIVER is cloudinary');
      if (env.CLOUDINARY_URL && !env.CLOUDINARY_URL.startsWith('cloudinary://')) {
        ctx.addIssue({
          code: 'custom',
          path: ['CLOUDINARY_URL'],
          message: 'must look like cloudinary://<api_key>:<api_secret>@<cloud_name>',
        });
      }
    }
    if (env.STORAGE_DRIVER === 's3') {
      required(['S3_BUCKET', 'S3_REGION', 'S3_PUBLIC_BASE_URL'], 'when STORAGE_DRIVER is s3');
      if (!env.S3_ACCESS_KEY_ID !== !env.S3_SECRET_ACCESS_KEY) {
        ctx.addIssue({
          code: 'custom',
          path: ['S3_SECRET_ACCESS_KEY'],
          message: 'set both S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY, or neither',
        });
      }
    }
    if (env.STORAGE_DRIVER === 'memory' && env.NODE_ENV === 'production') {
      ctx.addIssue({
        code: 'custom',
        path: ['STORAGE_DRIVER'],
        message: 'memory is for tests only; use s3 or cloudinary in production',
      });
    }
  });

export type IdentityConfig = z.infer<typeof identityEnvSchema>;

export const loadIdentityConfig = (env: NodeJS.ProcessEnv = process.env) =>
  loadConfig(identityEnvSchema, env);
