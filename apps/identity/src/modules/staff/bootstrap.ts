import { count, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { ALL_PERMISSIONS } from '@ryh/auth';
import { AppError } from '@ryh/http';
import type { Logger } from '@ryh/logger';
import { roles, staffMembers, type IdentitySchema } from '../../db/schema';
import { SUPER_ADMIN_ROLE, type StaffAdminService } from './staff-admin.service';

/**
 * Creates the first super admin when identity starts, if there are no staff at all yet. For
 * hosts where you can't run `staff:create` against the database (Render's free plan: no shell,
 * and the database only accepts Render's own services). Set BOOTSTRAP_ADMIN_EMAIL and
 * BOOTSTRAP_ADMIN_NAME, deploy, and the invite is emailed. Once any staff member exists, it
 * does nothing, so the settings can stay.
 */
export async function bootstrapSuperAdmin(
  db: NodePgDatabase<IdentitySchema>,
  admin: StaffAdminService,
  logger: Logger,
  input: { email: string; fullName: string },
): Promise<'created' | 'skipped'> {
  const [existing] = await db.select({ value: count() }).from(staffMembers);
  if ((existing?.value ?? 0) > 0) return 'skipped';
  const role = await db.query.roles.findFirst({ where: eq(roles.key, SUPER_ADMIN_ROLE) });
  if (!role) throw new Error('The super admin role is missing: run the migrations first');

  try {
    const { staff } = await admin.invite(
      { id: null, fullName: 'Reclaim Your Health', permissions: new Set(ALL_PERMISSIONS) },
      { email: input.email, fullName: input.fullName, roleIds: [role.id] },
    );
    logger.info({ staffId: staff.id, email: staff.email }, 'First super admin invited');
    return 'created';
  } catch (err) {
    // Two instances starting at once: the other one got there first.
    if (err instanceof AppError && err.status === 409) return 'skipped';
    throw err;
  }
}
