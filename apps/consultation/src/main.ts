// Must stay the first import: monitoring has to start before anything else loads.
import './instrument';
import { ensureDatabaseExists, runMigrations } from '@ryh/db';
import { connectEventBus, createWaker, OutboxRelay } from '@ryh/events';
import { startServer } from '@ryh/http';
import { productAnalytics, reportFatalError, shutdownObservability } from '@ryh/observability';
import { createApp, createServices } from './app';
import { loadConsultationConfig } from './config';
import { createContainer } from './container';
import { MIGRATIONS_FOLDER } from './migrations-folder';
import { ConsumedEvents } from './shared/events';

async function main() {
  const config = loadConsultationConfig();
  const container = createContainer(config);
  const { logger, database } = container;

  if (config.CREATE_DATABASE_IF_MISSING && config.CONSULTATION_DATABASE_NAME) {
    await ensureDatabaseExists({
      adminUrl: config.CONSULTATION_DATABASE_URL,
      name: config.CONSULTATION_DATABASE_NAME,
      ssl: config.CONSULTATION_DATABASE_SSL,
      logger,
    });
  }
  if (config.MIGRATE_ON_START) {
    await runMigrations(database, { migrationsFolder: MIGRATIONS_FOLDER });
    logger.info('Migrations applied');
  }

  // Events out (outbox → RabbitMQ), like identity.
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
      source: 'consultation',
      onPublished: wake,
      onEvent: productAnalytics().track,
    });
  relay?.start();
  if (!bus) logger.warn('RABBITMQ_URL is not set: events stay in the outbox until it is');

  const services = createServices(container);
  services.jobs.start();

  // Events in: payments (commerce) and accounts created for guests (identity).
  if (bus) {
    await bus.subscribe({
      queue: 'consultation.events',
      eventTypes: Object.values(ConsumedEvents),
      handler: async (event) => {
        await services.events.handle(event);
      },
    });
  }
  logger.info('consultation is ready');

  const app = createApp(container, services);
  startServer({
    app,
    port: config.PORT,
    logger,
    onShutdown: async () => {
      await services.jobs.stop();
      await relay?.stop();
      await bus?.close();
      await database.close();
      await shutdownObservability();
    },
  });
}

main().catch((err: unknown) => {
  const details = err instanceof AggregateError ? ` (${err.errors.map(String).join('; ')})` : '';
  process.stderr.write(`consultation failed to start: ${String(err)}${details}\n`);
  void reportFatalError(err).finally(() => process.exit(1));
});
