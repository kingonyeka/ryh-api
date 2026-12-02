import { Client } from 'pg';
import { createLogger } from '@ryh/logger';
import { ensureDatabaseExists, withDatabaseName } from './provision';

const URL_ =
  process.env.TEST_DATABASE_URL ?? 'postgres://identity_svc:identity_dev@localhost:5432/identity';

const logger = createLogger({ service: 'test', level: 'silent' });

describe('withDatabaseName', () => {
  it('swaps only the database part of the URL', () => {
    expect(
      withDatabaseName('postgres://u:p%40ss@db.example.com:5432/identity?sslmode=require', 'comms'),
    ).toBe('postgres://u:p%40ss@db.example.com:5432/comms?sslmode=require');
  });
});

describe('ensureDatabaseExists', () => {
  it('does nothing when the database is already there', async () => {
    const name = new URL(URL_).pathname.slice(1);
    expect(await ensureDatabaseExists({ adminUrl: URL_, name, logger })).toBe('exists');
  });

  it('creates a missing database (when the login is allowed to)', async () => {
    const name = `ryh_provision_${process.pid}`;
    let result: string;
    try {
      result = await ensureDatabaseExists({ adminUrl: URL_, name, logger });
    } catch (err) {
      // Local logins can't create databases; CI's can. Both are fine.
      expect((err as { code?: string }).code).toBe('42501');
      return;
    }
    expect(result).toBe('created');
    expect(await ensureDatabaseExists({ adminUrl: URL_, name, logger })).toBe('exists');
    const client = new Client({ connectionString: URL_ });
    await client.connect();
    await client.query(`DROP DATABASE "${name}"`);
    await client.end();
  });

  it('refuses unsafe names before connecting', async () => {
    await expect(
      ensureDatabaseExists({ adminUrl: URL_, name: 'x"; DROP DATABASE y; --', logger }),
    ).rejects.toThrow('Invalid database name');
  });
});
