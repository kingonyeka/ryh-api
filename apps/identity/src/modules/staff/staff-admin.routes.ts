import { Router } from 'express';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { getPrincipal, requirePermission, type TokenVerifier } from '@ryh/auth';
import { parse } from '@ryh/http';
import type { IdentitySchema } from '../../db/schema';
import type { MemberAdminService } from './member-admin.service';
import type { StaffAccountService } from './staff-account.service';
import type { StaffAdminService } from './staff-admin.service';
import { getActor, staffGuard } from './staff.guard';
import {
  createRoleSchema,
  disableMemberSchema,
  idParamsSchema,
  inviteStaffSchema,
  memberListQuerySchema,
  recoveryCodesSchema,
  staffChangePasswordSchema,
  staffListQuerySchema,
  updateMeSchema,
  updateRoleSchema,
  updateStaffSchema,
} from './staff.schemas';

export interface StaffRoutersDeps {
  db: NodePgDatabase<IdentitySchema>;
  verifier: TokenVerifier;
  account: StaffAccountService;
  admin: StaffAdminService;
  members: MemberAdminService;
}

/** /v1/staff/me — the signed-in staff member's own account. */
export function staffAccountRouter({ db, verifier, account }: StaffRoutersDeps): Router {
  const router = Router();
  router.use('/v1/staff/me', ...staffGuard(verifier, db));

  /** GET /v1/staff/me — name, roles, permissions (to show or hide admin sections), 2FA status. */
  router.get('/v1/staff/me', async (req, res) => {
    res.json(await account.me(getPrincipal(req).id));
  });

  router.patch('/v1/staff/me', async (req, res) => {
    const { fullName } = parse(updateMeSchema, req.body);
    res.json(await account.updateName(getPrincipal(req).id, fullName));
  });

  /** POST /v1/staff/me/password — other admin sessions end; this one stays. */
  router.post('/v1/staff/me/password', async (req, res) => {
    const input = parse(staffChangePasswordSchema, req.body);
    const { id, sessionId } = getPrincipal(req);
    res.json(await account.changePassword(id, sessionId, input));
  });

  /** POST /v1/staff/me/recovery-codes — 10 new codes (old ones stop working). Needs a 2FA code. */
  router.post('/v1/staff/me/recovery-codes', async (req, res) => {
    const { code } = parse(recoveryCodesSchema, req.body);
    res.json(await account.regenerateRecoveryCodes(getPrincipal(req).id, code));
  });

  return router;
}

/** /v1/admin/* in identity: staff, roles, permissions and members. */
export function adminRouter({ db, verifier, admin, members }: StaffRoutersDeps): Router {
  const router = Router();
  const guard = staffGuard(verifier, db);
  for (const path of [
    '/v1/admin/staff',
    '/v1/admin/roles',
    '/v1/admin/permissions',
    '/v1/admin/members',
  ]) {
    router.use(path, ...guard);
  }
  const can = (permission: string) => requirePermission(permission);

  // ── Staff ──
  router.get('/v1/admin/staff', can('staff:read'), async (req, res) => {
    res.json(await admin.list(parse(staffListQuerySchema, req.query)));
  });

  /** POST /v1/admin/staff/invites — "Invite staff". */
  router.post('/v1/admin/staff/invites', can('staff:manage'), async (req, res) => {
    const input = parse(inviteStaffSchema, req.body);
    const { staff } = await admin.invite(getActor(req, res), input);
    res.status(201).json(staff);
  });

  router.get('/v1/admin/staff/:id', can('staff:read'), async (req, res) => {
    const { id } = parse(idParamsSchema, req.params);
    res.json(await admin.get(id));
  });

  router.patch('/v1/admin/staff/:id', can('staff:manage'), async (req, res) => {
    const { id } = parse(idParamsSchema, req.params);
    const input = parse(updateStaffSchema, req.body);
    res.json(await admin.update(getActor(req, res), id, input));
  });

  router.post('/v1/admin/staff/:id/invite/resend', can('staff:manage'), async (req, res) => {
    const { id } = parse(idParamsSchema, req.params);
    res.json((await admin.resendInvite(getActor(req, res), id)).staff);
  });

  router.delete('/v1/admin/staff/:id/invite', can('staff:manage'), async (req, res) => {
    const { id } = parse(idParamsSchema, req.params);
    await admin.revokeInvite(getActor(req, res), id);
    res.status(204).end();
  });

  router.post('/v1/admin/staff/:id/deactivate', can('staff:manage'), async (req, res) => {
    const { id } = parse(idParamsSchema, req.params);
    res.json(await admin.deactivate(getActor(req, res), id));
  });

  router.post('/v1/admin/staff/:id/reactivate', can('staff:manage'), async (req, res) => {
    const { id } = parse(idParamsSchema, req.params);
    res.json(await admin.reactivate(getActor(req, res), id));
  });

  router.post('/v1/admin/staff/:id/mfa/reset', can('staff:manage'), async (req, res) => {
    const { id } = parse(idParamsSchema, req.params);
    res.json(await admin.resetMfa(getActor(req, res), id));
  });

  // ── Roles and permissions ──
  router.get('/v1/admin/permissions', can('staff:read'), (_req, res) => {
    res.json({ permissions: admin.permissionCatalog() });
  });

  router.get('/v1/admin/roles', can('staff:read'), async (_req, res) => {
    res.json({ roles: await admin.listRoles() });
  });

  router.post('/v1/admin/roles', can('roles:manage'), async (req, res) => {
    const input = parse(createRoleSchema, req.body);
    res.status(201).json(await admin.createRole(getActor(req, res), input));
  });

  router.patch('/v1/admin/roles/:id', can('roles:manage'), async (req, res) => {
    const { id } = parse(idParamsSchema, req.params);
    const input = parse(updateRoleSchema, req.body);
    res.json(await admin.updateRole(getActor(req, res), id, input));
  });

  router.delete('/v1/admin/roles/:id', can('roles:manage'), async (req, res) => {
    const { id } = parse(idParamsSchema, req.params);
    await admin.deleteRole(getActor(req, res), id);
    res.status(204).end();
  });

  // ── Members ──
  router.get('/v1/admin/members', can('members:read'), async (req, res) => {
    res.json(await members.list(parse(memberListQuerySchema, req.query)));
  });

  router.get('/v1/admin/members/:id', can('members:read'), async (req, res) => {
    const { id } = parse(idParamsSchema, req.params);
    res.json(await members.get(id));
  });

  router.post('/v1/admin/members/:id/disable', can('members:manage'), async (req, res) => {
    const { id } = parse(idParamsSchema, req.params);
    const { reason } = parse(disableMemberSchema, req.body ?? {});
    res.json(await members.disable(getActor(req, res), id, reason));
  });

  router.post('/v1/admin/members/:id/enable', can('members:manage'), async (req, res) => {
    const { id } = parse(idParamsSchema, req.params);
    res.json(await members.enable(getActor(req, res), id));
  });

  return router;
}
