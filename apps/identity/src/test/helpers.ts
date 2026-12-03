import { join } from 'node:path';
import { and, desc, eq, sql } from 'drizzle-orm';
import { createDatabase, runMigrations } from '@ryh/db';
import { createTestAuth, silentLogger } from '@ryh/testing';
import { createApp, type AppSettings } from '../app';
import type { Logger } from '@ryh/logger';
import request from 'supertest';
import {
  outboxMessages,
  passwordCredentials,
  roles,
  schema,
  staffCredentials,
  staffMembers,
  staffRoles,
  users,
} from '../db/schema';
import { currentStep, newTotpSecret, SecretBox, totpCode } from '../modules/staff/totp';
import { hashPassword } from '../shared/password';
import { MemoryStorage } from '../storage/memory.storage';

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://identity_svc:identity_dev@localhost:5432/identity';

export const TRUSTED_ORIGIN = 'http://localhost:3000';

export const testSettings: AppSettings = {
  tokenHashSecret: 'test-token-hash-secret-at-least-32-characters',
  appUrl: 'http://localhost:3000',
  adminAppUrl: 'http://localhost:3100',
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
  key: { registrationId?: string; userId?: string; email?: string; staffId?: string },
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

// ── Staff ─────────────────────────────────────────────────────────────────────────────────────

/** Inserts a ready-made staff member: active, with a password and (by default) 2FA set up. */
export async function createStaffMember(
  db: ReturnType<typeof createTestContext>['db'],
  options: {
    /** Role keys (default: a fresh role with exactly `permissions`). */
    roleKeys?: string[];
    permissions?: string[];
    status?: 'invited' | 'active' | 'deactivated';
    mfa?: boolean;
  } = {},
) {
  const { status = 'active', mfa = true } = options;
  const contact = uniqueContact();
  const email = contact.email.replace('tolu.', 'staff.');
  const [staff] = await db
    .insert(staffMembers)
    .values({ email, fullName: 'Ada Obi', status })
    .returning();
  const roleIds: string[] = [];
  if (options.roleKeys) {
    for (const key of options.roleKeys) {
      const role = await db.query.roles.findFirst({ where: eq(roles.key, key) });
      roleIds.push(role!.id);
    }
  } else {
    const [role] = await db
      .insert(roles)
      .values({
        key: `test_${staff!.id.slice(0, 8)}`,
        name: `Test role ${staff!.id.slice(0, 8)}`,
        permissions: options.permissions ?? [],
      })
      .returning();
    roleIds.push(role!.id);
  }
  await db.insert(staffRoles).values(roleIds.map((roleId) => ({ staffId: staff!.id, roleId })));

  const password = 'Admin2026Pass';
  const secret = newTotpSecret();
  const box = new SecretBox(testSettings.tokenHashSecret);
  await db.insert(staffCredentials).values({
    staffId: staff!.id,
    passwordHash: await hashPassword(password),
    ...(mfa ? { totpSecret: box.seal(secret), totpEnabledAt: new Date() } : {}),
  });
  return { staff: staff!, password, secret, roleIds };
}

/** Logs a staff member in through the API (password + current authenticator code). */
export async function staffSignIn(
  app: ReturnType<typeof createTestContext>['app'],
  who: { staff: { email: string }; password: string; secret: string },
  stepOffset = 0,
) {
  const login = await request(app)
    .post('/v1/staff/auth/login')
    .send({ email: who.staff.email, password: who.password });
  if (login.status !== 200) throw new Error(`login ${login.status} ${JSON.stringify(login.body)}`);
  const verified = await request(app)
    .post('/v1/staff/auth/mfa/verify')
    .send({
      mfaToken: login.body.mfaToken,
      code: totpCode(who.secret, currentStep() + stepOffset),
    });
  if (verified.status !== 200) {
    throw new Error(`verify ${verified.status} ${JSON.stringify(verified.body)}`);
  }
  return {
    accessToken: verified.body.accessToken as string,
    cookie: parseSetCookie(verified.headers['set-cookie'])!.cookie,
    body: verified.body,
  };
}
