import { runMigrations } from '@ryh/db';
import { loadConsultationConfig } from './config';
import { createContainer } from './container';
import { MIGRATIONS_FOLDER } from './migrations-folder';

/** Applies pending migrations, then exits. Run before each deploy (more than one instance). */
async function main() {
  const { logger, database } = createContainer(loadConsultationConfig());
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
