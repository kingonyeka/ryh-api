import { baseEnvSchema, loadConfig, z } from '@ryh/config';

const flag = (defaultValue: boolean) =>
  z
    .enum(['true', 'false'])
    .default(defaultValue ? 'true' : 'false')
    .transform((value) => value === 'true');

/** Empty (e.g. `STRIPE_SECRET_KEY=` in .env) counts as not set. */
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

const PAYSTACK_CURRENCIES = ['NGN', 'GHS', 'KES', 'ZAR'] as const;

/** "NG:NGN,GH:GHS" → { NG: 'NGN', GH: 'GHS' }: who pays with Paystack, and in what currency. */
const countryCurrencies = z
  .string()
  .default('NG:NGN')
  .transform((value, ctx) => {
    const map: Record<string, (typeof PAYSTACK_CURRENCIES)[number]> = {};
    for (const pair of value
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean)) {
      const [country, currency] = pair.split(':').map((p) => p.trim().toUpperCase());
      if (
        !country ||
        !/^[A-Z]{2}$/.test(country) ||
        !PAYSTACK_CURRENCIES.includes(currency as never)
      ) {
        ctx.addIssue({
          code: 'custom',
          message: `"${pair}": use COUNTRY:CURRENCY, e.g. NG:NGN (currencies: ${PAYSTACK_CURRENCIES.join(', ')})`,
        });
        return z.NEVER;
      }
      map[country] = currency as (typeof PAYSTACK_CURRENCIES)[number];
    }
    return map;
  });

/** Every setting the commerce service reads. It refuses to start if any is missing or invalid. */
export const commerceEnvSchema = baseEnvSchema
  .extend({
    PORT: z.coerce.number().int().min(1).max(65535).default(3003),

    COMMERCE_DATABASE_URL: z.url(),
    COMMERCE_DATABASE_SSL: flag(false),
    /** Render's free plan: use this database on the shared server (see comms). */
    COMMERCE_DATABASE_NAME: optionalText(),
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

    /** The client web app: where members land after paying (`/checkout/complete?order=…`). */
    APP_URL: z.url(),
    /** The public API address (Kong). Only used for the fake checkout page's links. */
    PUBLIC_API_URL: z.url().default('http://localhost:8000'),

    /** RabbitMQ. Empty = events wait in the outbox (like identity). */
    RABBITMQ_URL: optionalText().pipe(
      z
        .string()
        .regex(/^amqps?:\/\//, 'must start with amqp:// or amqps://')
        .optional(),
    ),
    /** Health URLs pinged after events are published (Render's sleeping comms). */
    WAKE_URLS: urlList,

    /**
     * Which provider takes each currency:
     *   stripe    USD (and other card currencies)
     *   paystack  NGN
     *   fake      a pretend checkout page, for local work and tests (never real money)
     *   off       this currency can't be bought
     */
    PAYMENT_PROVIDER_USD: z.enum(['stripe', 'fake', 'off']).default('stripe'),
    /** The Paystack currencies (NGN, and GHS/KES/ZAR if listed in PAYSTACK_COUNTRIES). */
    PAYMENT_PROVIDER_NGN: z.enum(['paystack', 'fake', 'off']).default('paystack'),
    /**
     * African countries that pay with Paystack, in their own currency: `NG:NGN,GH:GHS,KE:KES,ZA:ZAR`.
     * Everyone else pays in USD with Stripe. A product without a price in that currency is sold
     * in USD.
     */
    PAYSTACK_COUNTRIES: countryCurrencies,
    /** Must be true to use the fake provider when NODE_ENV=production (e.g. staging). */
    ALLOW_FAKE_PAYMENTS: flag(false),

    /** Stripe: Developers → API keys (sk_test_… / sk_live_…). Secret. */
    STRIPE_SECRET_KEY: optionalText(),
    /** Stripe: Developers → Webhooks → your endpoint → Signing secret (whsec_…). Secret. */
    STRIPE_WEBHOOK_SECRET: optionalText(),
    /** Stripe: Developers → API keys (pk_test_… / pk_live_…). Not secret: the app mounts with it. */
    STRIPE_PUBLISHABLE_KEY: optionalText(),
    /** embedded_page: the card form inside our page (default); hosted_page: Stripe's own page. */
    STRIPE_CHECKOUT_UI: z.enum(['embedded_page', 'hosted_page']).default('embedded_page'),
    /** Paystack: Settings → API Keys & Webhooks (sk_test_… / sk_live_…). Also signs webhooks. */
    PAYSTACK_SECRET_KEY: optionalText(),

    /** How long a checkout link works before the order is released. Stripe's minimum is 30. */
    CHECKOUT_EXPIRY_MINUTES: z.coerce.number().int().min(30).max(1440).default(30),
    /** Installments: days between payments, reminder before, and grace before "overdue". */
    INSTALLMENT_INTERVAL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    INSTALLMENT_REMINDER_DAYS: z.coerce.number().int().min(0).max(30).default(3),
    INSTALLMENT_GRACE_DAYS: z.coerce.number().int().min(0).max(60).default(3),
    /** How long a credit (e.g. the consultation fee toward the program) can be used. */
    CREDIT_VALID_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
    /** Add the sample products at start-up if missing (staging, where you can't run `seed`). */
    SEED_SAMPLE_PRODUCTS: flag(false),
    /** How often background jobs run (expiry, reconciliation, reminders). */
    JOBS_INTERVAL_MS: z.coerce.number().int().min(1000).default(60_000),
  })
  .superRefine((env, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message });
    if (env.PAYMENT_PROVIDER_USD === 'stripe') {
      if (!env.STRIPE_SECRET_KEY) issue('STRIPE_SECRET_KEY', 'is required when USD uses stripe');
      if (!env.STRIPE_WEBHOOK_SECRET) {
        issue('STRIPE_WEBHOOK_SECRET', 'is required when USD uses stripe');
      }
      if (env.STRIPE_CHECKOUT_UI === 'embedded_page' && !env.STRIPE_PUBLISHABLE_KEY) {
        issue('STRIPE_PUBLISHABLE_KEY', 'is required for embedded checkout');
      }
    }
    if (env.PAYMENT_PROVIDER_NGN === 'paystack' && !env.PAYSTACK_SECRET_KEY) {
      issue('PAYSTACK_SECRET_KEY', 'is required when NGN uses paystack');
    }
    const usesFake = env.PAYMENT_PROVIDER_USD === 'fake' || env.PAYMENT_PROVIDER_NGN === 'fake';
    if (usesFake && env.NODE_ENV === 'production' && !env.ALLOW_FAKE_PAYMENTS) {
      issue('ALLOW_FAKE_PAYMENTS', 'must be true to use the fake provider in production');
    }
  });

export type CommerceConfig = z.infer<typeof commerceEnvSchema>;

export const loadCommerceConfig = (env: NodeJS.ProcessEnv = process.env) =>
  loadConfig(commerceEnvSchema, env);
