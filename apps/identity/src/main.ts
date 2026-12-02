import { runMigrations } from '@ryh/db';
import { connectEventBus, OutboxRelay } from '@ryh/events';
import { startServer } from '@ryh/http';
import { createApp } from './app';
import { loadIdentityConfig } from './config';
import { createContainer } from './container';
import { MIGRATIONS_FOLDER } from './migrations-folder';
import { createWaker } from './shared/wake';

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
    new OutboxRelay({ pool: database.pool, bus, logger, source: 'identity', onPublished: wake });
  relay?.start();
  if (!bus) logger.warn('RABBITMQ_URL is not set: events stay in the outbox until it is');

  const app = createApp({ logger, database, signer, verifier, storage, settings });

  startServer({
    app,
    port: config.PORT,
    logger,
    onShutdown: async () => {
      await relay?.stop();
      await bus?.close();
      await database.close();
    },
  });
}

main().catch((err: unknown) => {
  // Connection errors arrive as an AggregateError (one error per address tried): show them all.
  const details = err instanceof AggregateError ? ` (${err.errors.map(String).join('; ')})` : '';
  process.stderr.write(`identity failed to start: ${String(err)}${details}\n`);
  process.exit(1);
});
