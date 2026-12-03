import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { createLogger } from '@ryh/logger';
import {
  createDatabase,
  isExclusionViolation,
  isForeignKeyViolation,
  isUniqueViolation,
  runMigrations,
  type Database,
} from './index';

/**
 * Integration tests against a real Postgres. Locally that's the identity database from
 * `pnpm infra:up`; CI provides its own. Everything runs in a throwaway schema.
 */
const url =
  process.env.TEST_DATABASE_URL ?? 'postgres://identity_svc:identity_dev@localhost:5432/identity';
const schemaName = `test_${randomUUID().replaceAll('-', '')}`;
const logger = createLogger({ service: 'test', level: 'silent' });

let database: Database<Record<string, never>>;

beforeAll(async () => {
  database = createDatabase({ url, schema: {}, logger, applicationName: 'db-test' });
  try {
    await database.ping();
  } catch (err) {
    throw new Error(`Cannot reach Postgres at ${url}. Run "pnpm infra:up" first.`, { cause: err });
  }
  await database.db.execute(sql.raw(`create schema ${schemaName}`));
});

afterAll(async () => {
  await database.db.execute(sql.raw(`drop schema if exists ${schemaName} cascade`));
  await database.close();
});

describe('createDatabase', () => {
  it('answers ping and runs queries', async () => {
    await expect(database.ping()).resolves.toBeUndefined();
    const result = await database.db.execute<{ answer: number }>(sql`select 42 as answer`);
    expect(result.rows[0]?.answer).toBe(42);
  });

  it('names its connections after the service', async () => {
    const result = await database.db.execute<{ name: string }>(
      sql`select current_setting('application_name') as name`,
    );
    expect(result.rows[0]?.name).toBe('db-test');
  });

  it('cancels queries that run longer than the statement timeout', async () => {
    const slow = createDatabase({
      url,
      schema: {},
      logger,
      applicationName: 'db-test-timeout',
      statementTimeoutMs: 100,
    });
    await expect(slow.db.execute(sql`select pg_sleep(1)`)).rejects.toThrow();
    await slow.close();
  });

  it('rolls back everything in a failed transaction', async () => {
    await database.db.execute(sql.raw(`create table ${schemaName}.items (id int primary key)`));
    await expect(
      database.db.transaction(async (tx) => {
        await tx.execute(sql.raw(`insert into ${schemaName}.items values (1)`));
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    const result = await database.db.execute(sql.raw(`select * from ${schemaName}.items`));
    expect(result.rows).toHaveLength(0);
  });

  it('enables TLS when asked', () => {
    const secure = createDatabase({ url, schema: {}, logger, applicationName: 'x', ssl: true });
    expect(secure.pool.options.ssl).toEqual({ rejectUnauthorized: true });
    void secure.close();
  });
});

describe('constraint helpers', () => {
  beforeAll(async () => {
    await database.db.execute(
      sql.raw(`create table ${schemaName}.users (
        id int primary key,
        email text not null constraint users_email_key unique
      )`),
    );
    await database.db.execute(
      sql.raw(`create table ${schemaName}.sessions (
        id int primary key,
        user_id int not null constraint sessions_user_fk references ${schemaName}.users(id)
      )`),
    );
    await database.db.execute(sql.raw(`insert into ${schemaName}.users values (1, 'a@b.com')`));
  });

  async function errorFrom(statement: string): Promise<unknown> {
    try {
      await database.db.execute(sql.raw(statement));
    } catch (err) {
      return err;
    }
    throw new Error('expected the statement to fail');
  }

  it('recognises unique violations, optionally by constraint name', async () => {
    const err = await errorFrom(`insert into ${schemaName}.users values (2, 'a@b.com')`);
    expect(isUniqueViolation(err)).toBe(true);
    expect(isUniqueViolation(err, 'users_email_key')).toBe(true);
    expect(isUniqueViolation(err, 'other_key')).toBe(false);
    expect(isForeignKeyViolation(err)).toBe(false);
  });

  it('recognises foreign key violations', async () => {
    const err = await errorFrom(`insert into ${schemaName}.sessions values (1, 999)`);
    expect(isForeignKeyViolation(err, 'sessions_user_fk')).toBe(true);
    expect(isUniqueViolation(err)).toBe(false);
  });

  it('returns false for anything that is not a Postgres error', () => {
    expect(isUniqueViolation(new Error('nope'))).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
    expect(isExclusionViolation({ code: '23P01', constraint: 'no_overlap' }, 'no_overlap')).toBe(
      true,
    );
    expect(isExclusionViolation({ cause: { code: '23505' } })).toBe(false);
    expect(isUniqueViolation({ code: 42 })).toBe(false);
  });
});

describe('runMigrations', () => {
  it('applies pending migrations once and skips them on the next run', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'ryh-migrations-'));
    mkdirSync(join(folder, 'meta'));
    writeFileSync(
      join(folder, 'meta', '_journal.json'),
      JSON.stringify({
        version: '7',
        dialect: 'postgresql',
        entries: [
          { idx: 0, version: '7', when: 1764400000000, tag: '0000_init', breakpoints: true },
        ],
      }),
    );
    writeFileSync(
      join(folder, '0000_init.sql'),
      `create table ${schemaName}.migrated (id int primary key);\n--> statement-breakpoint\n` +
        `insert into ${schemaName}.migrated values (1);`,
    );

    const options = { migrationsFolder: folder, migrationsSchema: schemaName };
    await runMigrations(database, options);
    await runMigrations(database, options); // second run must not fail or insert twice

    const result = await database.db.execute(sql.raw(`select * from ${schemaName}.migrated`));
    expect(result.rows).toHaveLength(1);
  });
});
