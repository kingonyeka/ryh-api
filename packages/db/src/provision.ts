import { Client } from 'pg';
import type { Logger } from '@ryh/logger';

/**
 * postgres://u:p@host:5432/identity + "comms" → postgres://u:p@host:5432/comms
 * Lets several services share one Postgres server (e.g. Render's single free instance) while
 * each keeps its own database.
 */
export function withDatabaseName(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${encodeURIComponent(name)}`;
  return parsed.toString();
}

export interface EnsureDatabaseOptions {
  /** A URL to a database that already exists on the same server (used to run CREATE DATABASE). */
  adminUrl: string;
  /** The database to create if it's missing. Letters, digits and _ only. */
  name: string;
  ssl?: boolean;
  logger: Logger;
}

/**
 * Creates a database if it doesn't exist yet. For single-instance dev hosting only (Render's
 * free plan, where nobody can open a psql shell); elsewhere databases are created up front.
 * The login needs the CREATEDB privilege, which Render's database owner has.
 */
export async function ensureDatabaseExists({
  adminUrl,
  name,
  ssl = false,
  logger,
}: EnsureDatabaseOptions): Promise<'created' | 'exists'> {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name)) throw new Error(`Invalid database name: ${name}`);

  const client = new Client({
    connectionString: adminUrl,
    ...(ssl ? { ssl: { rejectUnauthorized: true } } : {}),
  });
  await client.connect();
  try {
    const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (rowCount) return 'exists';
    // Identifiers can't be query parameters; the name was checked above.
    await client.query(`CREATE DATABASE "${name}"`);
    logger.info({ database: name }, 'Database created');
    return 'created';
  } finally {
    await client.end();
  }
}
