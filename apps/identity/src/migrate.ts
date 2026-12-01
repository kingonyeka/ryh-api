import { runMigrations } from '@ryh/db';
import { loadIdentityConfig } from './config';
import { createContainer } from './container';
import { MIGRATIONS_FOLDER } from './migrations-folder';

/**
 * Applies pending migrations, then exits. Use it before each deploy when running more than one
 * instance; with a single instance (Render's free plan), MIGRATE_ON_START=true does this instead.
 */
async function main() {
  const { logger, database } = createContainer(loadIdentityConfig());
  try {
    await runMigrations(database, { migrationsFolder: MIGRATIONS_FOLDER });
    logger.info('Migrations applied');
  } finally {
    await database.close();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`Migration failed: ${String(err)}\n`);
  process.exit(1);
});
