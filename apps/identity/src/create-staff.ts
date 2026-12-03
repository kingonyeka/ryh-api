import { parseArgs } from 'node:util';
import { inArray } from 'drizzle-orm';
import { ALL_PERMISSIONS, type TokenSigner } from '@ryh/auth';
import { loadConfig, z } from '@ryh/config';
import { createDatabase } from '@ryh/db';
import { createLogger } from '@ryh/logger';
import { roles, schema } from './db/schema';
import { StaffAdminService, SUPER_ADMIN_ROLE } from './modules/staff/staff-admin.service';
import { StaffSessionService } from './modules/staff/staff-session.service';
import { StaffTokens } from './modules/staff/staff-tokens';
import { createTokenHasher } from './shared/crypto';
import { emailSchema, fullNameSchema } from './shared/fields';

/**
 * Creates a staff member from the terminal and prints their invite link. This is how the first
 * super admin is made (nobody can sign up as staff); everyone else is invited from the admin app.
 *
 *   pnpm staff:create --email lee@example.com --name "Lee Owonikoko"
 *   pnpm staff:create --email a@b.com --name "Ada Obi" --role support
 *
 * Needs only IDENTITY_DATABASE_URL, IDENTITY_DATABASE_SSL, TOKEN_HASH_SECRET and ADMIN_APP_URL,
 * and TOKEN_HASH_SECRET must be the same as the identity service's, or the link won't work.
 */
const envSchema = z.object({
  IDENTITY_DATABASE_URL: z.url(),
  IDENTITY_DATABASE_SSL: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  TOKEN_HASH_SECRET: z.string().min(32),
  ADMIN_APP_URL: z.url(),
});

const usage =
  'Usage: pnpm staff:create --email <email> --name "<full name>" [--role <role key>]';

export async function createStaffFromCli(argv: string[], env: NodeJS.ProcessEnv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      email: { type: 'string' },
      name: { type: 'string' },
      role: { type: 'string', multiple: true },
    },
    allowPositionals: true,
  });
  const email = emailSchema.safeParse(values.email ?? '');
  const fullName = fullNameSchema.safeParse(values.name ?? '');
  if (!email.success || !fullName.success) throw new Error(usage);
  const roleKeys = values.role?.length ? values.role : [SUPER_ADMIN_ROLE];

  const config = loadConfig(envSchema, env);
  const logger = createLogger({ service: 'identity-cli', level: 'warn' });
  const database = createDatabase({
    url: config.IDENTITY_DATABASE_URL,
    ssl: config.IDENTITY_DATABASE_SSL,
    schema,
    logger,
    applicationName: 'identity-cli',
  });
  try {
    const { db } = database;
    const found = await db.select().from(roles).where(inArray(roles.key, roleKeys));
    const missing = roleKeys.filter((key) => !found.some((role) => role.key === key));
    if (missing.length > 0) {
      const known = (await db.select({ key: roles.key }).from(roles)).map((r) => r.key);
      throw new Error(`Unknown role: ${missing.join(', ')}. Roles: ${known.join(', ')}`);
    }
    const hashToken = createTokenHasher(config.TOKEN_HASH_SECRET);
    const tokens = new StaffTokens(db, hashToken);
    // The CLI never signs tokens; sessions are only needed for the service's type.
    const sessions = new StaffSessionService(db, {} as TokenSigner, hashToken);
    const admin = new StaffAdminService({
      db,
      sessions,
      tokens,
      logger,
      adminAppUrl: config.ADMIN_APP_URL,
      exposeSecretsInLogs: false,
    });
    const { staff, link } = await admin.invite(
      { id: null, fullName: 'Reclaim Your Health', permissions: new Set(ALL_PERMISSIONS) },
      { email: email.data, fullName: fullName.data, roleIds: found.map((role) => role.id) },
    );
    return { staff, link };
  } finally {
    await database.close();
  }
}

if (require.main === module) {
  createStaffFromCli(process.argv.slice(2), process.env)
    .then(({ staff, link }) => {
      process.stdout.write(
        [
          '',
          `Created ${staff.fullName} <${staff.email}> (${staff.roles.map((r) => r.name).join(', ')}).`,
          'Invite link (works once, for 72 hours). It is also emailed when identity is running:',
          '',
          `  ${link}`,
          '',
          'They set a password, then add an authenticator app (2FA) before they can sign in.',
          '',
        ].join('\n'),
      );
    })
    .catch((err: unknown) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    });
}
