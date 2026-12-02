import { join } from 'node:path';
import { and, desc, eq, sql } from 'drizzle-orm';
import { createDatabase, runMigrations } from '@ryh/db';
import { createTestAuth, silentLogger } from '@ryh/testing';
import { createApp, type AppSettings } from '../app';
import type { Logger } from '@ryh/logger';
import { outboxMessages, passwordCredentials, schema, users } from '../db/schema';
import { hashPassword } from '../shared/password';
import { MemoryStorage } from '../storage/memory.storage';

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://identity_svc:identity_dev@localhost:5432/identity';

export const TRUSTED_ORIGIN = 'http://localhost:3000';

export const testSettings: AppSettings = {
  tokenHashSecret: 'test-token-hash-secret-at-least-32-characters',
  appUrl: 'http://localhost:3000',
  corsOrigins: [TRUSTED_ORIGIN],
  cookies: { secure: false, sameSite: 'lax' },
  exposeSecretsInLogs: false,
  oauthClientIds: { google: [], apple: [] },
};

/** A real identity app on the local Postgres, with a throwaway signing key. */
export function createTestContext(
  overrides: { settings?: Partial<AppSettings>; logger?: Logger } = {},
) {
  const logger = overrides.logger ?? silentLogger();
  const auth = createTestAuth();
  const storage = new MemoryStorage();
  const database = createDatabase({
    url: TEST_DATABASE_URL,
    schema,
    logger,
    applicationName: 'identity-test',
  });
  const app = createApp({
    logger,
    database,
    signer: auth.signer,
    verifier: auth.verifier,
    storage,
    settings: { ...testSettings, ...overrides.settings },
  });
  return { app, auth, database, db: database.db, logger, storage };
}

export const migrate = (database: Parameters<typeof runMigrations>[0]) =>
  runMigrations(database, { migrationsFolder: join(__dirname, '..', '..', 'drizzle') });

let counter = 0;
/** Unique per test run, so tests never collide with each other or with your own sign-ups. */
export function uniqueContact() {
  counter += 1;
  const id = `${Date.now()}${counter}`.slice(-9);
  return {
    fullName: 'Tolu Adebayo',
    email: `tolu.${id}@example.com`,
    phone: `+1555${id.slice(-7)}`,
  };
}

/** Reads the newest outbox event of a type for a registration or user, e.g. to get the code. */
export async function latestEvent(
  db: ReturnType<typeof createTestContext>['db'],
  type: string,
  key: { registrationId?: string; userId?: string; email?: string },
) {
  const [field, value] = Object.entries(key)[0]!;
  const [row] = await db
    .select()
    .from(outboxMessages)
    .where(
      and(eq(outboxMessages.type, type), sql`${outboxMessages.payload} ->> ${field} = ${value}`),
    )
    .orderBy(desc(outboxMessages.createdAt))
    .limit(1);
  return row?.payload as Record<string, string> | undefined;
}

/** Splits a Set-Cookie header into its parts, e.g. { ryh_refresh: '…', HttpOnly: true }. */
export function parseSetCookie(header: string | string[] | undefined) {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) return undefined;
  const [pair, ...attributes] = raw.split(';').map((part) => part.trim());
  const [name, value] = pair!.split('=');
  const attrs = Object.fromEntries(
    attributes.map((attr) => {
      const [key, val] = attr.split('=');
      return [key!.toLowerCase(), val ?? true];
    }),
  );
  return { name, value, attrs, cookie: `${name}=${value}` };
}

/** Inserts a ready-made member straight into the database (faster than the sign-up flow). */
export async function createMember(
  db: ReturnType<typeof createTestContext>['db'],
  options: { password?: string | null; status?: 'active' | 'disabled' } = {},
) {
  const { password = 'Reclaim2026', status = 'active' } = options;
  const contact = uniqueContact();
  const now = new Date();
  const [user] = await db
    .insert(users)
    .values({ ...contact, status, emailVerifiedAt: now, phoneVerifiedAt: now })
    .returning();
  if (password !== null) {
    await db
      .insert(passwordCredentials)
      .values({ userId: user!.id, passwordHash: await hashPassword(password) });
  }
  return { user: user!, password };
}
