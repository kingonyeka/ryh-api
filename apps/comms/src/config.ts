import { baseEnvSchema, loadConfig, z } from '@ryh/config';

const flag = (defaultValue: boolean) =>
  z
    .enum(['true', 'false'])
    .default(defaultValue ? 'true' : 'false')
    .transform((value) => value === 'true');

/** Empty (e.g. `SENDGRID_API_KEY=` in .env) counts as not set. */
const optionalText = () =>
  z
    .string()
    .optional()
    .transform((value) => value?.trim() || undefined);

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

/** Every setting the comms service reads. It refuses to start if any is missing or invalid. */
export const commsEnvSchema = baseEnvSchema
  .extend({
    PORT: z.coerce.number().int().min(1).max(65535).default(3005),

    COMMS_DATABASE_URL: z.url(),
    COMMS_DATABASE_SSL: flag(false),
    /**
     * Use this database name instead of the one in COMMS_DATABASE_URL. For hosts where services
     * share one Postgres server and the URL points at another service's database (Render's
     * free plan: one instance, so render.yaml passes identity's URL and COMMS_DATABASE_NAME=comms).
     */
    COMMS_DATABASE_NAME: optionalText(),
    /** Create that database at start-up if it's missing (Render's free plan only). */
    CREATE_DATABASE_IF_MISSING: flag(false),

    /** amqp://user:password@host:5672. comms receives every service's events from here. */
    RABBITMQ_URL: z.string().regex(/^amqps?:\/\//, 'must start with amqp:// or amqps://'),

    /** Must match identity's: used to check tokens on the inbox endpoints. */
    JWT_ISSUER: z.url(),
    JWT_AUDIENCE: z.string().min(1),
    IDENTITY_JWKS_URL: z.url(),

    CORS_ORIGINS: originList,
    CORS_VIA_GATEWAY: flag(false),
    GATEWAY_SECRET: z
      .string()
      .optional()
      .transform((value) => value || undefined)
      .pipe(z.string().min(32).optional()),
    MIGRATE_ON_START: flag(false),

    /** The client web app, for buttons in emails, e.g. "Review your security settings". */
    APP_URL: z.url(),

    /**
     * How emails are sent:
     *   smtp      local (Mailpit catches them: http://localhost:8025)
     *   resend    staging (Render's free plan blocks SMTP; Resend sends over HTTPS)
     *   sendgrid  production (Twilio SendGrid)
     *   log       print them in the logs only
     */
    EMAIL_DRIVER: z.enum(['smtp', 'resend', 'sendgrid', 'log']),
    /**
     * e.g. "Reclaim Your Health <hello@reclaimyourhealth.com>". Resend and SendGrid need the
     * domain verified. Resend's test sender, onboarding@resend.dev, only emails your own Resend
     * login address.
     */
    EMAIL_FROM: z.string().min(3),
    SMTP_URL: optionalText(),
    RESEND_API_KEY: optionalText(),
    SENDGRID_API_KEY: optionalText(),

    /** How SMS is sent: twilio (production), or log (printed in the logs: local and staging). */
    SMS_DRIVER: z.enum(['twilio', 'log']),
    TWILIO_ACCOUNT_SID: optionalText(),
    TWILIO_AUTH_TOKEN: optionalText(),
    /** A Twilio phone number (+1…) or a Messaging Service SID (MG…). */
    TWILIO_FROM: optionalText(),

    /** How often waiting messages are checked and sent. */
    DISPATCH_INTERVAL_MS: z.coerce.number().int().min(100).default(1000),
  })
  .superRefine((env, ctx) => {
    const required = (keys: (keyof typeof env)[], why: string) => {
      for (const key of keys) {
        if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: `is required ${why}` });
      }
    };
    if (env.EMAIL_DRIVER === 'smtp') required(['SMTP_URL'], 'when EMAIL_DRIVER is smtp');
    if (env.EMAIL_DRIVER === 'resend') required(['RESEND_API_KEY'], 'when EMAIL_DRIVER is resend');
    if (env.EMAIL_DRIVER === 'sendgrid') {
      required(['SENDGRID_API_KEY'], 'when EMAIL_DRIVER is sendgrid');
    }
    if (env.SMS_DRIVER === 'twilio') {
      required(
        ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM'],
        'when SMS_DRIVER is twilio',
      );
    }
  });

export type CommsConfig = z.infer<typeof commsEnvSchema>;

export const loadCommsConfig = (env: NodeJS.ProcessEnv = process.env) =>
  loadConfig(commsEnvSchema, env);
