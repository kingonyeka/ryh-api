import { join } from 'node:path';
import { runMigrations } from '@ryh/db';
import { loadIdentityConfig } from './config';
import { createContainer } from './container';

/** The generated SQL lives in apps/identity/drizzle, one level above both src/ and dist/. */
export const MIGRATIONS_FOLDER = join(__dirname, '..', 'drizzle');

/**
 * Applies pending migrations, then exits. Run before each deploy (Render's pre-deploy command)
 * rather than on every start, so several instances never migrate at the same time.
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
