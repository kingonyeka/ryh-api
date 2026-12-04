import { baseEnvSchema, loadConfig, z } from '@ryh/config';

const flag = (defaultValue: boolean) =>
  z
    .enum(['true', 'false'])
    .default(defaultValue ? 'true' : 'false')
    .transform((value) => value === 'true');

/** Empty (e.g. `CONSULTATION_DATABASE_NAME=` in .env) counts as not set. */
const optionalText = () =>
  z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined);

const urlList = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((url) => url.trim())
      .filter(Boolean),
  )
  .pipe(z.array(z.url()));

/** Every setting the consultation service reads. It refuses to start if any is wrong. */
export const consultationEnvSchema = baseEnvSchema
  .extend({
    PORT: z.coerce.number().int().min(1).max(65535).default(3002),

    CONSULTATION_DATABASE_URL: z.url(),
    CONSULTATION_DATABASE_SSL: flag(false),
    /** Render's free plan: use this database on the shared server (see comms). */
    CONSULTATION_DATABASE_NAME: optionalText(),
    CREATE_DATABASE_IF_MISSING: flag(false),
    MIGRATE_ON_START: flag(false),

    /** Must match identity's: used to check tokens. */
    JWT_ISSUER: z.url(),
    JWT_AUDIENCE: z.string().min(1),
    IDENTITY_JWKS_URL: z.url(),

    CORS_ORIGINS: urlList,
    CORS_VIA_GATEWAY: flag(false),
    GATEWAY_SECRET: z
      .string()
      .optional()
      .transform((value) => value || undefined)
      .pipe(z.string().min(32).optional()),

    /** The client web app, for links in emails. */
    APP_URL: z.url(),

    /** RabbitMQ. Empty = events wait in the outbox (like identity). */
    RABBITMQ_URL: optionalText().pipe(
      z
        .string()
        .regex(/^amqps?:\/\//, 'must start with amqp:// or amqps://')
        .optional(),
    ),
    /** Health URLs pinged after events are published (Render's sleeping comms). */
    WAKE_URLS: urlList,

    /** Assessments started by someone who never signed up or paid are deleted after this. */
    GUEST_ASSESSMENT_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    /** "Email my profile": at most this many emails per assessment per hour. */
    PROFILE_EMAILS_PER_HOUR: z.coerce.number().int().min(1).max(20).default(3),
    /** How often the housekeeping job runs (expire holds, clean up). */
    JOBS_INTERVAL_MS: z.coerce.number().int().min(1000).default(60_000),

    /** "We're holding this time for you for 10 minutes." */
    BOOKING_HOLD_MINUTES: z.coerce.number().int().min(2).max(60).default(10),
    /** Start times are on this grid inside working hours. */
    BOOKING_SLOT_STEP_MINUTES: z.coerce.number().int().min(5).max(120).default(30),
    /** No bookings sooner than this from now. */
    BOOKING_MIN_NOTICE_MINUTES: z.coerce.number().int().min(0).max(10_080).default(120),
    /** How far ahead members can book. */
    BOOKING_MAX_DAYS_AHEAD: z.coerce.number().int().min(1).max(365).default(60),

    /** No reschedule or cancel-with-refund inside this many hours (staff can override). */
    VISIT_CHANGE_CUTOFF_HOURS: z.coerce.number().int().min(0).max(336).default(24),
    /** How many times a member can move one booking. */
    VISIT_MAX_RESCHEDULES: z.coerce.number().int().min(0).max(10).default(2),
    /** The waiting room opens this many minutes before the visit. */
    VISIT_CHECK_IN_MINUTES: z.coerce.number().int().min(1).max(120).default(15),

    /** Video calls: daily (Daily.co) or fake (local and tests: a pretend room). */
    VIDEO_PROVIDER: z.enum(['daily', 'fake']).default('fake'),
    /** Daily dashboard → Developers → API key. */
    DAILY_API_KEY: optionalText(),
    /** `fake` is refused in production unless this is true (staging before Daily is set up). */
    ALLOW_FAKE_VIDEO: flag(false),
    /** Daily webhook secret (base64, the `hmac` given when creating the webhook). */
    DAILY_WEBHOOK_SECRET: optionalText(),

    /** Report drafts: anthropic (Claude) or fake (a plain test draft, no AI). */
    AI_PROVIDER: z.enum(['anthropic', 'fake']).default('fake'),
    /** Anthropic Console → API keys. */
    ANTHROPIC_API_KEY: optionalText(),
    /** Claude Haiku 5.5: fast and the cheapest. */
    AI_MODEL: z.string().trim().min(1).default('claude-haiku-5-5'),
    /** `fake` drafts in production only if this is true (staging). */
    ALLOW_FAKE_AI: flag(false),
    /** Call transcripts are deleted this many days after the report is published. */
    TRANSCRIPT_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),

    /** The gateway's public URL: the calendar feed link and the fake room. */
    PUBLIC_API_URL: z.url().default('http://localhost:8000'),
  })
  .superRefine((env, ctx) => {
    if (env.VIDEO_PROVIDER === 'daily' && !env.DAILY_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['DAILY_API_KEY'],
        message: 'is required when VIDEO_PROVIDER=daily',
      });
    }
    if (env.AI_PROVIDER === 'anthropic' && !env.ANTHROPIC_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['ANTHROPIC_API_KEY'],
        message: 'is required when AI_PROVIDER=anthropic',
      });
    }
    if (env.AI_PROVIDER === 'fake' && env.NODE_ENV === 'production' && !env.ALLOW_FAKE_AI) {
      ctx.addIssue({
        code: 'custom',
        path: ['AI_PROVIDER'],
        message:
          'fake drafts in production: set AI_PROVIDER=anthropic (or ALLOW_FAKE_AI=true on staging)',
      });
    }
    if (env.VIDEO_PROVIDER === 'fake' && env.NODE_ENV === 'production' && !env.ALLOW_FAKE_VIDEO) {
      ctx.addIssue({
        code: 'custom',
        path: ['VIDEO_PROVIDER'],
        message:
          'fake video in production: set VIDEO_PROVIDER=daily (or ALLOW_FAKE_VIDEO=true on staging)',
      });
    }
  });

export type ConsultationConfig = z.infer<typeof consultationEnvSchema>;

export const loadConsultationConfig = (env: NodeJS.ProcessEnv = process.env) =>
  loadConfig(consultationEnvSchema, env);
