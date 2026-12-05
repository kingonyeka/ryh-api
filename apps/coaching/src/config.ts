import { baseEnvSchema, loadConfig, z } from '@ryh/config';

const flag = (defaultValue: boolean) =>
  z
    .enum(['true', 'false'])
    .default(defaultValue ? 'true' : 'false')
    .transform((value) => value === 'true');

const list = (item: z.ZodType<string, string>) =>
  z
    .string()
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean),
    )
    .pipe(z.array(item));

const optionalText = () =>
  z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined);

/** Every setting the coaching service reads. It refuses to start if any is missing or invalid. */
export const coachingEnvSchema = baseEnvSchema
  .extend({
    PORT: z.coerce.number().int().min(1).max(65535).default(3004),

    COACHING_DATABASE_URL: z.url(),
    /** true on Render (managed Postgres); false locally. */
    COACHING_DATABASE_SSL: flag(false),
    /** Render: the "coaching" database inside the shared Postgres, made on first start. */
    COACHING_DATABASE_NAME: optionalText(),
    CREATE_DATABASE_IF_MISSING: flag(false),
    /** Apply migrations at start-up (single instance only, e.g. Render's free plan). */
    MIGRATE_ON_START: flag(false),

    /** Must match identity's JWT_ISSUER and JWT_AUDIENCE. */
    JWT_ISSUER: z.url(),
    JWT_AUDIENCE: z.string().min(1),
    IDENTITY_JWKS_URL: z.url(),

    CORS_ORIGINS: list(z.url()),
    CORS_VIA_GATEWAY: flag(false),
    GATEWAY_SECRET: z
      .string()
      .optional()
      .transform((value) => value || undefined)
      .pipe(z.string().min(32).optional()),

    /** Events in (payments, videos) and out (enrolments, reminders, replays). */
    RABBITMQ_URL: optionalText(),
    /** Services to wake after publishing events (Render free plan sleeps). */
    WAKE_URLS: list(z.url()),
    /** How often reminders, recordings and the waitlist are checked. */
    JOBS_INTERVAL_MS: z.coerce.number().int().min(1000).default(60_000),

    /** The client app (links in the calendar feed). */
    APP_URL: z.url(),
    /** The gateway's public URL (calendar links, the fake class room). */
    PUBLIC_API_URL: z.url().default('http://localhost:8000'),

    /** Live classes: daily (Daily.co, the same account as consultations) or fake. */
    CLASSES_PROVIDER: z.enum(['daily', 'fake']).default('fake'),
    DAILY_API_KEY: optionalText(),
    /** `fake` is refused in production unless this is true (staging before Daily is set up). */
    ALLOW_FAKE_CLASSES: flag(false),
    /** People in a class besides Dr. Dieter (a cohort is 15). */
    CLASS_MAX_PARTICIPANTS: z.coerce.number().int().min(2).max(200).default(25),
    /** Members can join this many minutes before a class ("Join opens 10 min before"). */
    CLASS_JOIN_MINUTES_BEFORE: z.coerce.number().int().min(0).max(120).default(10),

    /**
     * Private files (assignment uploads, slides, templates): s3 (MinIO locally, S3 on AWS),
     * cloudinary (Render staging) or memory (tests). The same settings as identity's photos.
     */
    STORAGE_DRIVER: z.enum(['s3', 'cloudinary', 'memory']).default('memory'),
    CLOUDINARY_URL: optionalText(),
    CLOUDINARY_FOLDER: z.string().trim().default('ryh'),
    S3_BUCKET: optionalText(),
    S3_REGION: optionalText(),
    S3_ENDPOINT: optionalText().pipe(z.url().optional()),
    S3_ACCESS_KEY_ID: optionalText(),
    S3_SECRET_ACCESS_KEY: optionalText(),
  })
  .superRefine((env, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message });
    if (env.CLASSES_PROVIDER === 'daily' && !env.DAILY_API_KEY) {
      issue('DAILY_API_KEY', 'is required when CLASSES_PROVIDER=daily');
    }
    if (
      env.CLASSES_PROVIDER === 'fake' &&
      env.NODE_ENV === 'production' &&
      !env.ALLOW_FAKE_CLASSES
    ) {
      issue(
        'CLASSES_PROVIDER',
        'fake in production: set CLASSES_PROVIDER=daily (or ALLOW_FAKE_CLASSES=true on staging)',
      );
    }
    if (env.STORAGE_DRIVER === 'cloudinary' && !env.CLOUDINARY_URL?.startsWith('cloudinary://')) {
      issue('CLOUDINARY_URL', 'cloudinary://<api_key>:<api_secret>@<cloud_name> is required');
    }
    if (env.STORAGE_DRIVER === 's3' && !(env.S3_BUCKET && env.S3_REGION)) {
      issue('S3_BUCKET', 'S3_BUCKET and S3_REGION are required when STORAGE_DRIVER=s3');
    }
    if (env.STORAGE_DRIVER === 'memory' && env.NODE_ENV === 'production') {
      issue('STORAGE_DRIVER', 'memory loses files on restart: use cloudinary or s3');
    }
  });

export type CoachingConfig = z.infer<typeof coachingEnvSchema>;

export const loadCoachingConfig = (env: NodeJS.ProcessEnv = process.env) =>
  loadConfig(coachingEnvSchema, env);
