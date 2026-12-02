import { runMigrations } from '@ryh/db';
import { startServer } from '@ryh/http';
import { createApp } from './app';
import { loadVideoConfig } from './config';
import { createContainer } from './container';
import { MIGRATIONS_FOLDER } from './migrations-folder';

async function main() {
  const config = loadVideoConfig();
  const { logger, database, verifier, settings } = createContainer(config);

  if (config.MIGRATE_ON_START) {
    // Only for a single instance (Render's free plan has no pre-deploy step).
    await runMigrations(database, { migrationsFolder: MIGRATIONS_FOLDER });
    logger.info('Migrations applied');
  }

  const app = createApp({ logger, database, verifier, settings });

  startServer({
    app,
    port: config.PORT,
    logger,
    onShutdown: () => database.close(),
  });
}

main().catch((err: unknown) => {
  process.stderr.write(`video failed to start: ${String(err)}\n`);
  process.exit(1);
});
