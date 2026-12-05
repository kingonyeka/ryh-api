// Must stay the first import: monitoring has to start before anything else loads.
import './instrument';
import { ensureDatabaseExists, runMigrations } from '@ryh/db';
import { connectEventBus, createWaker, OutboxRelay } from '@ryh/events';
import { startServer } from '@ryh/http';
import { productAnalytics, reportFatalError, shutdownObservability } from '@ryh/observability';
import { createApp, createServices } from './app';
import { loadVideoConfig } from './config';
import { createContainer } from './container';
import { MIGRATIONS_FOLDER } from './migrations-folder';
import { ConsumedEvents } from './shared/events';

async function main() {
  const config = loadVideoConfig();
  const container = createContainer(config);
  const { logger, database } = container;

  if (config.CREATE_DATABASE_IF_MISSING && config.VIDEO_DATABASE_NAME) {
    await ensureDatabaseExists({
      adminUrl: config.VIDEO_DATABASE_URL,
      name: config.VIDEO_DATABASE_NAME,
      ssl: config.VIDEO_DATABASE_SSL,
      logger,
    });
  }
  if (config.MIGRATE_ON_START) {
    // Only for a single instance (Render's free plan has no pre-deploy step).
    await runMigrations(database, { migrationsFolder: MIGRATIONS_FOLDER });
    logger.info('Migrations applied');
  }

  // Events out (outbox → RabbitMQ).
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
      source: 'video',
      onPublished: wake,
      onEvent: productAnalytics().track,
    });
  relay?.start();
  if (!bus) logger.warn("RABBITMQ_URL is not set: purchases won't unlock videos until it is");

  const services = createServices(container);
  services.jobs.start();

  // Events in: purchases and refunds (commerce), guests' new accounts (identity), class
  // recordings (coaching).
  if (bus) {
    await bus.subscribe({
      queue: 'video.events',
      eventTypes: Object.values(ConsumedEvents),
      handler: async (event) => {
        if (event.type === ConsumedEvents.replayRecorded) await services.replays.handle(event);
        else await services.entitlements.handle(event);
      },
    });
  }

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
  const cause =
    err instanceof Error && err.cause instanceof Error ? ` (cause: ${err.cause.message})` : '';
  process.stderr.write(`video failed to start: ${String(err)}${details}${cause}\n`);
  void reportFatalError(err).finally(() => process.exit(1));
});
