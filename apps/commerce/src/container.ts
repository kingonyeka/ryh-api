import { createTokenVerifier, remoteJwks, type TokenVerifier } from '@ryh/auth';
import { createDatabase, withDatabaseName, type Database } from '@ryh/db';
import { createLogger, type Logger } from '@ryh/logger';
import type { AppSettings } from './app';
import type { CommerceConfig } from './config';
import { schema, type CommerceSchema } from './db/schema';
import { createProviders, type PaymentProviders } from './payments/providers';

export interface Container {
  config: CommerceConfig;
  logger: Logger;
  database: Database<CommerceSchema>;
  verifier: TokenVerifier;
  providers: PaymentProviders;
  settings: AppSettings;
}

/** COMMERCE_DATABASE_URL, pointed at COMMERCE_DATABASE_NAME when that is set. */
export const commerceDatabaseUrl = (config: CommerceConfig) =>
  config.COMMERCE_DATABASE_NAME
    ? withDatabaseName(config.COMMERCE_DATABASE_URL, config.COMMERCE_DATABASE_NAME)
    : config.COMMERCE_DATABASE_URL;

/** Creates every long-lived object once, at startup. RabbitMQ is connected in main.ts. */
export function createContainer(config: CommerceConfig): Container {
  const logger = createLogger({ service: 'commerce', level: config.LOG_LEVEL });
  const database = createDatabase({
    url: commerceDatabaseUrl(config),
    ssl: config.COMMERCE_DATABASE_SSL,
    schema,
    logger,
    applicationName: 'commerce',
  });
  const verifier = createTokenVerifier({
    issuer: config.JWT_ISSUER,
    audience: config.JWT_AUDIENCE,
    keys: remoteJwks({ url: config.IDENTITY_JWKS_URL }),
  });
  const providers = createProviders(config);
  const settings: AppSettings = {
    corsOrigins: config.CORS_ORIGINS,
    corsViaGateway: config.CORS_VIA_GATEWAY,
    gatewaySecret: config.GATEWAY_SECRET,
    appUrl: config.APP_URL,
    checkoutExpiryMinutes: config.CHECKOUT_EXPIRY_MINUTES,
    installmentIntervalDays: config.INSTALLMENT_INTERVAL_DAYS,
    installmentReminderDays: config.INSTALLMENT_REMINDER_DAYS,
    installmentGraceDays: config.INSTALLMENT_GRACE_DAYS,
    jobsIntervalMs: config.JOBS_INTERVAL_MS,
    creditValidDays: config.CREDIT_VALID_DAYS,
  };
  return { config, logger, database, verifier, providers, settings };
}
