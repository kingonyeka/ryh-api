import { runMigrations } from '@ryh/db';
import { startServer } from '@ryh/http';
import { createApp } from './app';
import { loadIdentityConfig } from './config';
import { createContainer } from './container';
import { MIGRATIONS_FOLDER } from './migrations-folder';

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

  const app = createApp({ logger, database, signer, verifier, storage, settings });

  startServer({
    app,
    port: config.PORT,
    logger,
    onShutdown: () => database.close(),
  });
}

main().catch((err: unknown) => {
  process.stderr.write(`identity failed to start: ${String(err)}\n`);
  process.exit(1);
});
