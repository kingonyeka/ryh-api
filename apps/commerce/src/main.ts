// Must stay the first import: monitoring has to start before anything else loads.
import './instrument';
import { ensureDatabaseExists, runMigrations } from '@ryh/db';
import { connectEventBus, createWaker, OutboxRelay } from '@ryh/events';
import { startServer } from '@ryh/http';
import { productAnalytics, reportFatalError, shutdownObservability } from '@ryh/observability';
import { createApp, createServices } from './app';
import { loadCommerceConfig } from './config';
import { createContainer } from './container';
import { MIGRATIONS_FOLDER } from './migrations-folder';
import { CommerceConsumedEvents } from './modules/events/event-handler';
import { seedSampleProducts } from './modules/products/sample-products';

async function main() {
  const config = loadCommerceConfig();
  const container = createContainer(config);
  const { logger, database, providers } = container;

  if (config.CREATE_DATABASE_IF_MISSING && config.COMMERCE_DATABASE_NAME) {
    await ensureDatabaseExists({
      adminUrl: config.COMMERCE_DATABASE_URL,
      name: config.COMMERCE_DATABASE_NAME,
      ssl: config.COMMERCE_DATABASE_SSL,
      logger,
    });
  }
  if (config.MIGRATE_ON_START) {
    await runMigrations(database, { migrationsFolder: MIGRATIONS_FOLDER });
    logger.info('Migrations applied');
  }
  if (config.SEED_SAMPLE_PRODUCTS) {
    const added = await seedSampleProducts(database.db);
    if (added) logger.info({ added }, 'Sample products added');
  }
  if (providers.fake) {
    logger.warn('The fake payment provider is on: checkouts move no real money');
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
      source: 'commerce',
      onPublished: wake,
      onEvent: productAnalytics().track,
    });
  relay?.start();
  if (!bus) logger.warn('RABBITMQ_URL is not set: events stay in the outbox until it is');

  const services = createServices(container);
  services.jobs.start();

  // Events in: accounts created for guests who paid (identity).
  if (bus) {
    await bus.subscribe({
      queue: 'commerce.events',
      eventTypes: Object.values(CommerceConsumedEvents),
      handler: async (event) => {
        await services.events.handle(event);
      },
    });
  }
  logger.info({ currencies: providers.currencies() }, 'commerce is ready');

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
  process.stderr.write(`commerce failed to start: ${String(err)}${details}\n`);
  void reportFatalError(err).finally(() => process.exit(1));
});
