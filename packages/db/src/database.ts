import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { sql } from 'drizzle-orm';
import { Pool, type PoolConfig } from 'pg';
import type { Logger } from '@ryh/logger';

export interface DatabaseOptions<TSchema extends Record<string, unknown>> {
  /** postgres://user:password@host:5432/database */
  url: string;
  /** The service's Drizzle tables, so queries are fully typed: db.query.users.findFirst(...) */
  schema: TSchema;
  logger: Logger;
  /** Shown in Postgres (pg_stat_activity), so you can tell which service holds a connection. */
  applicationName: string;
  /** Connections per service instance. Keep (instances × max) below the server's limit. */
  maxConnections?: number;
  /** Any single query running longer than this is cancelled by Postgres. */
  statementTimeoutMs?: number;
  /**
   * Encrypt the connection. Required for managed Postgres reached over the internet;
   * not needed on a private network or locally.
   */
  ssl?: boolean;
}

export interface Database<TSchema extends Record<string, unknown>> {
  db: NodePgDatabase<TSchema>;
  pool: Pool;
  /** Readiness check: resolves if the database answers. */
  ping(): Promise<void>;
  /** Waits for running queries, then closes every connection. Call on shutdown. */
  close(): Promise<void>;
}

/** One connection pool per service, wrapped in Drizzle. */
export function createDatabase<TSchema extends Record<string, unknown>>({
  url,
  schema,
  logger,
  applicationName,
  maxConnections = 10,
  statementTimeoutMs = 10_000,
  ssl = false,
}: DatabaseOptions<TSchema>): Database<TSchema> {
  const config: PoolConfig = {
    connectionString: url,
    application_name: applicationName,
    max: maxConnections,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: statementTimeoutMs,
    ...(ssl ? { ssl: { rejectUnauthorized: true } } : {}),
  };
  const pool = new Pool(config);

  // An idle connection can be dropped by the server (restart, failover). Without this handler
  // the error would crash the whole process; the pool replaces the connection on next use.
  pool.on('error', (err) => logger.error({ err }, 'Idle database connection error'));

  const db = drizzle(pool, { schema });

  return {
    db,
    pool,
    ping: async () => {
      await db.execute(sql`select 1`);
    },
    close: () => pool.end(),
  };
}

export interface MigrateOptions {
  /** Folder drizzle-kit generates, e.g. apps/identity/drizzle */
  migrationsFolder: string;
  /** Override where Drizzle records applied migrations (defaults to the "drizzle" schema). */
  migrationsSchema?: string;
}

/**
 * Applies any migrations that haven't run yet, in order, each inside a transaction.
 * Safe to run on every start: already-applied migrations are skipped.
 */
export async function runMigrations<TSchema extends Record<string, unknown>>(
  { db }: Pick<Database<TSchema>, 'db'>,
  { migrationsFolder, migrationsSchema }: MigrateOptions,
): Promise<void> {
  await migrate(db, { migrationsFolder, ...(migrationsSchema ? { migrationsSchema } : {}) });
}
