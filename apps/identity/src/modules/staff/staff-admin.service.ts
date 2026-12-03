import { and, asc, count, desc, eq, ilike, inArray, isNull, ne, or, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  ALL_PERMISSIONS_WILDCARD,
  expandPermissions,
  PERMISSIONS,
  type Permission,
} from '@ryh/auth';
import { AppError, badRequest, conflict, forbidden, notFound } from '@ryh/http';
import type { Logger } from '@ryh/logger';
import {
  roles,
  staffCredentials,
  staffMembers,
  staffRecoveryCodes,
  staffRoles,
  type IdentitySchema,
  type Role,
  type StaffMember,
} from '../../db/schema';
import { IdentityEvents } from '../../shared/events';
import { enqueueEvent, type Db } from '../../shared/outbox';
import type { StaffSessionService } from './staff-session.service';
import { INVITE_TTL_MS, type StaffTokens } from './staff-tokens';
import { describeOneStaff, describeStaff, type StaffView } from './staff-view';

export const SUPER_ADMIN_ROLE = 'super_admin';

/** Who is making the change: a signed-in staff member, or the terminal (`staff:create`). */
export interface Actor {
  id: string | null;
  fullName: string;
  /** Live permissions (from the database, not the token). */
  permissions: ReadonlySet<string>;
}

export interface StaffAdminDeps {
  db: NodePgDatabase<IdentitySchema>;
  sessions: StaffSessionService;
  tokens: StaffTokens;
  logger: Logger;
  adminAppUrl: string;
  exposeSecretsInLogs: boolean;
}

export interface StaffListQuery {
  q?: string | undefined;
  status?: StaffMember['status'] | undefined;
  roleId?: string | undefined;
  limit: number;
  offset: number;
}

const roleNotFound = () => notFound('Role not found', 'role_not_found');

/** "Support lead" → "support_lead" */
const slugify = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'role';

/**
 * Team management for the admin app: invites, roles, deactivation, 2FA resets.
 * Two rules keep it safe:
 *   - you can only give (or take away) permissions you hold yourself, so nobody can make
 *     themselves or a friend more powerful than they are;
 *   - there is always at least one active super admin.
 */
export class StaffAdminService {
  constructor(private readonly deps: StaffAdminDeps) {}

  // ── Staff ───────────────────────────────────────────────────────────────────────────────────

  async list(query: StaffListQuery): Promise<{ staff: StaffView[]; total: number }> {
    const { db } = this.deps;
    const filters: (SQL | undefined)[] = [];
    if (query.status) filters.push(eq(staffMembers.status, query.status));
    if (query.q) {
      const like = `%${query.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      filters.push(or(ilike(staffMembers.fullName, like), ilike(staffMembers.email, like)));
    }
    if (query.roleId) {
      const ids = db
        .select({ id: staffRoles.staffId })
        .from(staffRoles)
        .where(eq(staffRoles.roleId, query.roleId));
      filters.push(inArray(staffMembers.id, ids));
    }
    const where = and(...filters);
    const [rows, [total]] = await Promise.all([
      db
        .select()
        .from(staffMembers)
        .where(where)
        .orderBy(asc(staffMembers.fullName), asc(staffMembers.email))
        .limit(query.limit)
        .offset(query.offset),
      db.select({ value: count() }).from(staffMembers).where(where),
    ]);
    return { staff: await describeStaff(db, rows), total: total?.value ?? 0 };
  }

  get(staffId: string) {
    return describeOneStaff(this.deps.db, staffId);
  }

  /** "Invite staff": creates the account and emails a link to set a password and 2FA. */
  async invite(actor: Actor, input: { email: string; fullName: string; roleIds: string[] }) {
    const { db } = this.deps;
    const existing = await db.query.staffMembers.findFirst({
      where: eq(staffMembers.email, input.email),
    });
    if (existing) {
      throw existing.status === 'invited'
        ? conflict('This person already has an invite. Resend it instead.', 'staff_already_invited')
        : conflict('A staff member already uses this email.', 'staff_exists');
    }
    const granted = await this.loadRoles(input.roleIds);
    this.assertCanGrant(actor, granted);

    const { staffId, link } = await db.transaction(async (tx) => {
      const [staff] = await tx
        .insert(staffMembers)
        .values({ email: input.email, fullName: input.fullName, invitedById: actor.id })
        .returning();
      await tx
        .insert(staffRoles)
        .values(granted.map((role) => ({ staffId: staff!.id, roleId: role.id })));
      const link = await this.sendInvite(tx, staff!, actor);
      return { staffId: staff!.id, link };
    });
    return { staff: await this.get(staffId), link };
  }

  async resendInvite(actor: Actor, staffId: string) {
    const staff = await this.find(staffId);
    if (staff.status !== 'invited') {
      throw conflict('This person has already accepted their invite.', 'invite_already_accepted');
    }
    await this.assertCanManage(actor, staff);
    const link = await this.deps.db.transaction((tx) => this.sendInvite(tx, staff, actor));
    return { staff: await this.get(staffId), link };
  }

  /** "Cancel invite": removes someone who hasn't accepted yet. */
  async revokeInvite(actor: Actor, staffId: string) {
    const staff = await this.find(staffId);
    if (staff.status !== 'invited') {
      throw conflict(
        'This person has already accepted. Deactivate them instead.',
        'invite_already_accepted',
      );
    }
    await this.assertCanManage(actor, staff);
    await this.deps.db.delete(staffMembers).where(eq(staffMembers.id, staffId));
  }

  private async sendInvite(tx: Db, staff: StaffMember, actor: Actor): Promise<string> {
    const { token, row } = await this.deps.tokens.issue(tx, staff.id, 'invite', INVITE_TTL_MS);
    const link = `${this.deps.adminAppUrl}/auth/accept-invite?token=${token}`;
    const access = await this.rolesOf(tx, staff.id);
    await enqueueEvent(tx, IdentityEvents.staffInvited, {
      staffId: staff.id,
      fullName: staff.fullName,
      email: staff.email,
      invitedByName: actor.fullName,
      roles: access.map((role) => role.name),
      link,
      expiresAt: row.expiresAt.toISOString(),
    });
    if (this.deps.exposeSecretsInLogs) {
      this.deps.logger.info({ devPreview: { email: staff.email, link } }, 'DEV ONLY: staff invite');
    }
    return link;
  }

  /** Edit name and roles. Role changes apply to the admin app at once, elsewhere within 15 min. */
  async update(actor: Actor, staffId: string, input: { fullName?: string; roleIds?: string[] }) {
    const { db } = this.deps;
    const staff = await this.find(staffId);
    await this.assertCanManage(actor, staff);

    await db.transaction(async (tx) => {
      if (input.fullName) {
        await tx
          .update(staffMembers)
          .set({ fullName: input.fullName })
          .where(eq(staffMembers.id, staffId));
      }
      if (input.roleIds) {
        const current = await this.rolesOf(tx, staffId);
        const next = await this.loadRoles(input.roleIds);
        const added = next.filter((role) => !current.some((c) => c.id === role.id));
        const removed = current.filter((role) => !next.some((n) => n.id === role.id));
        this.assertCanGrant(actor, [...added, ...removed]);
        if (
          staff.status === 'active' &&
          removed.some((role) => role.key === SUPER_ADMIN_ROLE) &&
          (await this.activeSuperAdmins(tx, staffId)) === 0
        ) {
          throw conflict('There must always be at least one super admin.', 'last_super_admin');
        }
        await tx.delete(staffRoles).where(eq(staffRoles.staffId, staffId));
        await tx.insert(staffRoles).values(next.map((role) => ({ staffId, roleId: role.id })));
      }
      await enqueueEvent(tx, IdentityEvents.staffUpdated, {
        staffId,
        change: 'updated',
        byStaffId: actor.id,
        ...(input.fullName ? { fullName: input.fullName } : {}),
        ...(input.roleIds ? { roleIds: input.roleIds } : {}),
      });
    });
    return this.get(staffId);
  }

  /** Blocks sign-in and ends every session at once. */
  async deactivate(actor: Actor, staffId: string) {
    const { db, sessions, tokens } = this.deps;
    if (actor.id === staffId) {
      throw badRequest("You can't deactivate yourself.", undefined, 'cannot_change_self');
    }
    const staff = await this.find(staffId);
    await this.assertCanManage(actor, staff);
    if (staff.status === 'deactivated') return this.get(staffId);

    await db.transaction(async (tx) => {
      const isSuperAdmin = (await this.rolesOf(tx, staffId)).some(
        (r) => r.key === SUPER_ADMIN_ROLE,
      );
      if (
        staff.status === 'active' &&
        isSuperAdmin &&
        (await this.activeSuperAdmins(tx, staffId)) === 0
      ) {
        throw conflict('There must always be at least one super admin.', 'last_super_admin');
      }
      await tx
        .update(staffMembers)
        .set({ status: 'deactivated', deactivatedAt: new Date() })
        .where(eq(staffMembers.id, staffId));
      await sessions.revokeAll(staffId, tx);
      await tokens.cancel(tx, staffId, 'invite');
      await tokens.cancel(tx, staffId, 'password_reset');
      await enqueueEvent(tx, IdentityEvents.staffUpdated, {
        staffId,
        change: 'deactivated',
        byStaffId: actor.id,
      });
    });
    return this.get(staffId);
  }

  /** Lets them sign in again. Someone who never accepted their invite needs a new invite. */
  async reactivate(actor: Actor, staffId: string) {
    const { db } = this.deps;
    const staff = await this.find(staffId);
    await this.assertCanManage(actor, staff);
    if (staff.status !== 'deactivated') return this.get(staffId);
    const credential = await db.query.staffCredentials.findFirst({
      where: eq(staffCredentials.staffId, staffId),
    });
    await db.transaction(async (tx) => {
      await tx
        .update(staffMembers)
        .set({ status: credential ? 'active' : 'invited', deactivatedAt: null })
        .where(eq(staffMembers.id, staffId));
      await enqueueEvent(tx, IdentityEvents.staffUpdated, {
        staffId,
        change: 'reactivated',
        byStaffId: actor.id,
      });
    });
    return this.get(staffId);
  }

  /** "Reset 2FA" for a lost phone: they set up a new authenticator at their next log-in. */
  async resetMfa(actor: Actor, staffId: string) {
    const { db, sessions } = this.deps;
    if (actor.id === staffId) {
      throw badRequest(
        'Use one of your recovery codes, or ask another admin.',
        undefined,
        'cannot_change_self',
      );
    }
    const staff = await this.find(staffId);
    await this.assertCanManage(actor, staff);
    await db.transaction(async (tx) => {
      await tx
        .update(staffCredentials)
        .set({ totpSecret: null, totpPendingSecret: null, totpEnabledAt: null, totpLastStep: null })
        .where(eq(staffCredentials.staffId, staffId));
      await tx
        .update(staffRecoveryCodes)
        .set({ usedAt: new Date() })
        .where(and(eq(staffRecoveryCodes.staffId, staffId), isNull(staffRecoveryCodes.usedAt)));
      await sessions.revokeAll(staffId, tx);
      await enqueueEvent(tx, IdentityEvents.staffMfaReset, {
        staffId,
        fullName: staff.fullName,
        email: staff.email,
        byName: actor.fullName,
      });
    });
    return this.get(staffId);
  }

  // ── Roles ───────────────────────────────────────────────────────────────────────────────────

  /** Every permission, grouped by admin section, for the role editor's checkboxes. */
  permissionCatalog() {
    return Object.entries(PERMISSIONS).map(([key, { area, label }]) => ({ key, area, label }));
  }

  async listRoles() {
    const { db } = this.deps;
    const [rows, counts] = await Promise.all([
      db.select().from(roles).orderBy(desc(roles.isSystem), asc(roles.name)),
      db
        .select({ roleId: staffRoles.roleId, value: count() })
        .from(staffRoles)
        .innerJoin(staffMembers, eq(staffRoles.staffId, staffMembers.id))
        .where(ne(staffMembers.status, 'deactivated'))
        .groupBy(staffRoles.roleId),
    ]);
    return rows.map((role) =>
      this.roleView(role, counts.find((c) => c.roleId === role.id)?.value ?? 0),
    );
  }

  async createRole(
    actor: Actor,
    input: { name: string; description?: string | undefined; permissions: Permission[] },
  ) {
    this.assertCanGrantPermissions(actor, input.permissions);
    const key = await this.uniqueKey(slugify(input.name));
    const [role] = await this.deps.db
      .insert(roles)
      .values({
        key,
        name: input.name,
        description: input.description ?? '',
        permissions: [...new Set(input.permissions)].sort(),
      })
      .returning();
    await enqueueEvent(this.deps.db, IdentityEvents.roleChanged, {
      roleId: role!.id,
      change: 'created',
      byStaffId: actor.id,
      permissions: role!.permissions,
    });
    return this.roleView(role!, 0);
  }

  async updateRole(
    actor: Actor,
    roleId: string,
    input: { name?: string; description?: string; permissions?: Permission[] },
  ) {
    const { db } = this.deps;
    const role = await db.query.roles.findFirst({ where: eq(roles.id, roleId) });
    if (!role) throw roleNotFound();
    if (role.isSystem) throw forbidden("The super admin role can't be changed.", 'role_locked');
    if (input.permissions) {
      // Both what it had and what it will have: you can't strip powers you don't hold either.
      this.assertCanGrantPermissions(actor, [
        ...expandPermissions(role.permissions),
        ...input.permissions,
      ]);
    }
    const [updated] = await db
      .update(roles)
      .set({
        ...(input.name ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.permissions ? { permissions: [...new Set(input.permissions)].sort() } : {}),
      })
      .where(eq(roles.id, roleId))
      .returning();
    await enqueueEvent(db, IdentityEvents.roleChanged, {
      roleId,
      change: 'updated',
      byStaffId: actor.id,
      permissions: updated!.permissions,
    });
    return (await this.listRoles()).find((r) => r.id === roleId)!;
  }

  async deleteRole(actor: Actor, roleId: string) {
    const { db } = this.deps;
    const role = await db.query.roles.findFirst({ where: eq(roles.id, roleId) });
    if (!role) throw roleNotFound();
    if (role.isSystem) throw forbidden("The super admin role can't be deleted.", 'role_locked');
    this.assertCanGrantPermissions(actor, expandPermissions(role.permissions));
    const [assigned] = await db
      .select({ value: count() })
      .from(staffRoles)
      .where(eq(staffRoles.roleId, roleId));
    if ((assigned?.value ?? 0) > 0) {
      throw new AppError(409, 'role_in_use', 'Remove this role from everyone first.', undefined, {
        staffCount: assigned!.value,
      });
    }
    await db.delete(roles).where(eq(roles.id, roleId));
    await enqueueEvent(db, IdentityEvents.roleChanged, {
      roleId,
      change: 'deleted',
      byStaffId: actor.id,
    });
  }

  // ── Helpers ─────────────────────────────────────────────────────────────────────────────────

  private roleView(role: Role, staffCount: number) {
    return {
      id: role.id,
      key: role.key,
      name: role.name,
      description: role.description,
      /** Every permission the role grants (the super admin role lists them all). */
      permissions: expandPermissions(role.permissions),
      allPermissions: role.permissions.includes(ALL_PERMISSIONS_WILDCARD),
      isSystem: role.isSystem,
      staffCount,
      createdAt: role.createdAt,
      updatedAt: role.updatedAt,
    };
  }

  private async uniqueKey(base: string): Promise<string> {
    for (let n = 1; ; n += 1) {
      const key = n === 1 ? base : `${base}_${n}`;
      const taken = await this.deps.db.query.roles.findFirst({
        where: eq(roles.key, key),
        columns: { id: true },
      });
      if (!taken) return key;
    }
  }

  private async find(staffId: string): Promise<StaffMember> {
    const staff = await this.deps.db.query.staffMembers.findFirst({
      where: eq(staffMembers.id, staffId),
    });
    if (!staff) throw notFound('Staff member not found', 'staff_not_found');
    return staff;
  }

  private async loadRoles(roleIds: string[]): Promise<Role[]> {
    const unique = [...new Set(roleIds)];
    if (unique.length === 0) {
      throw badRequest('Choose at least one role.', [
        { field: 'roleIds', message: 'Choose at least one role' },
      ]);
    }
    const found = await this.deps.db.select().from(roles).where(inArray(roles.id, unique));
    if (found.length !== unique.length) throw roleNotFound();
    return found;
  }

  private rolesOf(db: Pick<Db, 'select'>, staffId: string): Promise<Role[]> {
    return db
      .select({ role: roles })
      .from(staffRoles)
      .innerJoin(roles, eq(staffRoles.roleId, roles.id))
      .where(eq(staffRoles.staffId, staffId))
      .then((rows) => rows.map((row) => row.role));
  }

  /** Active super admins other than `exceptStaffId`. */
  private async activeSuperAdmins(db: Pick<Db, 'select'>, exceptStaffId: string): Promise<number> {
    const [row] = await db
      .select({ value: count() })
      .from(staffRoles)
      .innerJoin(roles, eq(staffRoles.roleId, roles.id))
      .innerJoin(staffMembers, eq(staffRoles.staffId, staffMembers.id))
      .where(
        and(
          eq(roles.key, SUPER_ADMIN_ROLE),
          eq(staffMembers.status, 'active'),
          ne(staffMembers.id, exceptStaffId),
        ),
      );
    return row?.value ?? 0;
  }

  /** You may only manage someone whose permissions you hold too (so no one can lock out a boss). */
  private async assertCanManage(actor: Actor, staff: StaffMember) {
    this.assertCanGrant(actor, await this.rolesOf(this.deps.db, staff.id));
  }

  private assertCanGrant(actor: Actor, granted: Role[]) {
    this.assertCanGrantPermissions(
      actor,
      expandPermissions(granted.flatMap((role) => role.permissions)),
    );
  }

  private assertCanGrantPermissions(actor: Actor, permissions: readonly string[]) {
    const missing = expandPermissions(permissions).filter((p) => !actor.permissions.has(p));
    if (missing.length > 0) {
      throw new AppError(
        403,
        'permission_escalation',
        'You can only give or take away permissions you have yourself.',
        undefined,
        { missingPermissions: missing },
      );
    }
  }
}
