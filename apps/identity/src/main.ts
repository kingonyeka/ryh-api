// Must stay the first import: monitoring has to start before anything else loads.
import './instrument';
import { runMigrations } from '@ryh/db';
import { connectEventBus, createWaker, OutboxRelay } from '@ryh/events';
import { startServer } from '@ryh/http';
import { productAnalytics, reportFatalError, shutdownObservability } from '@ryh/observability';
import { createApp } from './app';
import { loadIdentityConfig } from './config';
import { createContainer } from './container';
import { MIGRATIONS_FOLDER } from './migrations-folder';
import {
  GuestAccountService,
  IdentityConsumedEvents,
} from './modules/guest-access/guest-account.service';
import { bootstrapSuperAdmin } from './modules/staff/bootstrap';
import { StaffAdminService } from './modules/staff/staff-admin.service';
import { StaffSessionService } from './modules/staff/staff-session.service';
import { StaffTokens } from './modules/staff/staff-tokens';
import { createTokenHasher } from './shared/crypto';
import { OneTimeTokens } from './shared/one-time-tokens';

async function main() {
  const config = loadIdentityConfig();
  const { logger, database, signer, verifier, storage, settings } = createContainer(config);

  if (config.MIGRATE_ON_START) {
    // Only for a single instance (Render's free plan has no pre-deploy step).
    await runMigrations(database, { migrationsFolder: MIGRATIONS_FOLDER });
    logger.info('Migrations applied');
  }

  if (settings.exposeSecretsInLogs) {
    logger.warn('DEV_LOG_AUTH_SECRETS is on: sign-up codes and links will appear in the logs');
  }

  if (config.BOOTSTRAP_ADMIN_EMAIL && config.BOOTSTRAP_ADMIN_NAME) {
    const hashToken = createTokenHasher(settings.tokenHashSecret);
    const admin = new StaffAdminService({
      db: database.db,
      sessions: new StaffSessionService(database.db, signer, hashToken),
      tokens: new StaffTokens(database.db, hashToken),
      logger,
      adminAppUrl: settings.adminAppUrl,
      exposeSecretsInLogs: settings.exposeSecretsInLogs,
    });
    await bootstrapSuperAdmin(database.db, admin, logger, {
      email: config.BOOTSTRAP_ADMIN_EMAIL.toLowerCase(),
      fullName: config.BOOTSTRAP_ADMIN_NAME,
    });
  }

  // Local MinIO: creates the bucket on first run. Other drivers need nothing.
  await storage.prepare?.();
  logger.info({ storage: storage.driver }, 'Profile photo storage ready');

  // Publishes saved events to RabbitMQ, for the comms service (emails, texts, in-app).
  const bus = config.RABBITMQ_URL
    ? await connectEventBus({ url: config.RABBITMQ_URL, logger })
    : undefined;
  const wake = createWaker(config.WAKE_URLS, logger);
  const relay =
    bus &&
    new OutboxRelay({
      pool: database.pool,
      bus,
      logger,
      source: 'identity',
      onPublished: wake,
      onEvent: productAnalytics().track,
    });
  relay?.start();
  if (!bus) logger.warn('RABBITMQ_URL is not set: events stay in the outbox until it is');

  // Events in: a guest paid (commerce) → create their account and the "You're booked" link.
  if (bus) {
    const guests = new GuestAccountService({
      db: database.db,
      tokens: new OneTimeTokens(database.db, createTokenHasher(settings.tokenHashSecret)),
      logger,
      appUrl: settings.appUrl,
      exposeSecretsInLogs: settings.exposeSecretsInLogs,
    });
    await bus.subscribe({
      queue: 'identity.events',
      eventTypes: Object.values(IdentityConsumedEvents),
      handler: async (event) => {
        await guests.handle(event);
      },
    });
  }

  const app = createApp({ logger, database, signer, verifier, storage, settings });

  startServer({
    app,
    port: config.PORT,
    logger,
    onShutdown: async () => {
      await relay?.stop();
      await bus?.close();
      await database.close();
      await shutdownObservability();
    },
  });
}

main().catch((err: unknown) => {
  // Connection errors arrive as an AggregateError (one error per address tried): show them all.
  const details = err instanceof AggregateError ? ` (${err.errors.map(String).join('; ')})` : '';
  process.stderr.write(`identity failed to start: ${String(err)}${details}\n`);
  void reportFatalError(err).finally(() => process.exit(1));
});
