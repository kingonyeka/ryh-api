import { eq, inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { expandPermissions } from '@ryh/auth';
import { notFound } from '@ryh/http';
import {
  roles,
  staffCredentials,
  staffMembers,
  staffRoles,
  staffTokens,
  type IdentitySchema,
  type Role,
  type StaffMember,
} from '../../db/schema';

export interface RoleSummary {
  id: string;
  key: string;
  name: string;
}

/** A staff member as the admin app sees them. Never includes password or 2FA secrets. */
export interface StaffView {
  id: string;
  email: string;
  fullName: string;
  status: StaffMember['status'];
  roles: RoleSummary[];
  /** Everything their roles allow, e.g. ["members:read", "staff:read"]. */
  permissions: string[];
  /** Has an authenticator app set up. */
  mfaEnabled: boolean;
  /** For "Invite sent · expires in 2 days" on pending invites. */
  inviteExpiresAt: Date | null;
  lastLoginAt: Date | null;
  passwordChangedAt: Date | null;
  deactivatedAt: Date | null;
  createdAt: Date;
}

type ReadDb = Pick<NodePgDatabase<IdentitySchema>, 'select' | 'query'>;

export const roleSummary = (role: Role): RoleSummary => ({
  id: role.id,
  key: role.key,
  name: role.name,
});

/** Builds the view for many staff members in a few queries (for the staff list). */
export async function describeStaff(db: ReadDb, members: StaffMember[]): Promise<StaffView[]> {
  if (members.length === 0) return [];
  const ids = members.map((member) => member.id);

  const [roleRows, credentials, invites] = await Promise.all([
    db
      .select({ staffId: staffRoles.staffId, role: roles })
      .from(staffRoles)
      .innerJoin(roles, eq(staffRoles.roleId, roles.id))
      .where(inArray(staffRoles.staffId, ids)),
    db
      .select({
        staffId: staffCredentials.staffId,
        totpEnabledAt: staffCredentials.totpEnabledAt,
        passwordChangedAt: staffCredentials.passwordChangedAt,
      })
      .from(staffCredentials)
      .where(inArray(staffCredentials.staffId, ids)),
    db
      .select({
        staffId: staffTokens.staffId,
        expiresAt: staffTokens.expiresAt,
        consumedAt: staffTokens.consumedAt,
        purpose: staffTokens.purpose,
      })
      .from(staffTokens)
      .where(inArray(staffTokens.staffId, ids)),
  ]);

  return members.map((member) => {
    const memberRoles = roleRows
      .filter((row) => row.staffId === member.id)
      .map((row) => row.role)
      .sort((a, b) => a.name.localeCompare(b.name));
    const credential = credentials.find((row) => row.staffId === member.id);
    const invite = invites.find(
      (row) => row.staffId === member.id && row.purpose === 'invite' && !row.consumedAt,
    );
    return {
      id: member.id,
      email: member.email,
      fullName: member.fullName,
      status: member.status,
      roles: memberRoles.map(roleSummary),
      permissions: expandPermissions(memberRoles.flatMap((role) => role.permissions)),
      mfaEnabled: Boolean(credential?.totpEnabledAt),
      inviteExpiresAt: member.status === 'invited' ? (invite?.expiresAt ?? null) : null,
      lastLoginAt: member.lastLoginAt,
      passwordChangedAt: credential?.passwordChangedAt ?? null,
      deactivatedAt: member.deactivatedAt,
      createdAt: member.createdAt,
    };
  });
}

export async function describeOneStaff(db: ReadDb, staffId: string): Promise<StaffView> {
  const member = await db.query.staffMembers.findFirst({ where: eq(staffMembers.id, staffId) });
  if (!member) throw notFound('Staff member not found', 'staff_not_found');
  return (await describeStaff(db, [member]))[0]!;
}
