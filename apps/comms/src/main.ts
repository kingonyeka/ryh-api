// Must stay the first import: monitoring has to start before anything else loads.
import './instrument';
import { ensureDatabaseExists, runMigrations } from '@ryh/db';
import { connectEventBus } from '@ryh/events';
import { startServer } from '@ryh/http';
import { reportFatalError, shutdownObservability } from '@ryh/observability';
import { createApp } from './app';
import { SUBSCRIBED_EVENTS } from './catalog';
import { loadCommsConfig } from './config';
import { createContainer } from './container';
import { MIGRATIONS_FOLDER } from './migrations-folder';

async function main() {
  const config = loadCommsConfig();
  const { logger, database, verifier, channels, intake, dispatcher, settings } =
    createContainer(config);

  if (config.CREATE_DATABASE_IF_MISSING && config.COMMS_DATABASE_NAME) {
    await ensureDatabaseExists({
      adminUrl: config.COMMS_DATABASE_URL,
      name: config.COMMS_DATABASE_NAME,
      ssl: config.COMMS_DATABASE_SSL,
      logger,
    });
  }

  if (config.MIGRATE_ON_START) {
    await runMigrations(database, { migrationsFolder: MIGRATIONS_FOLDER });
    logger.info('Migrations applied');
  }

  // 1. Events in: every service's events arrive on one durable queue.
  const bus = await connectEventBus({ url: config.RABBITMQ_URL, logger });
  await bus.subscribe({
    queue: 'comms.events',
    eventTypes: SUBSCRIBED_EVENTS,
    handler: async (event) => {
      await intake.handle(event);
    },
  });

  // 2. Messages out: email and SMS, with retries and quiet hours.
  dispatcher.start();
  logger.info({ email: channels.email.driver, sms: channels.sms.driver }, 'comms is listening');

  // 3. The inbox API (the bell).
  const app = createApp({ logger, database, verifier, settings });
  startServer({
    app,
    port: config.PORT,
    logger,
    onShutdown: async () => {
      await dispatcher.stop();
      await bus.close();
      await database.close();
      await shutdownObservability();
    },
  });
}

main().catch((err: unknown) => {
  process.stderr.write(`comms failed to start: ${String(err)}\n`);
  void reportFatalError(err).finally(() => process.exit(1));
});
