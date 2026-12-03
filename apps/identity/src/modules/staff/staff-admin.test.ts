import request from 'supertest';
import { eq } from 'drizzle-orm';
import { ALL_PERMISSIONS } from '@ryh/auth';
import { roles, staffMembers, users } from '../../db/schema';
import { IdentityEvents } from '../../shared/events';
import {
  createMember,
  createStaffMember,
  createTestContext,
  latestEvent,
  migrate,
  staffSignIn,
  testSettings,
  uniqueContact,
} from '../../test/helpers';
import { silentLogger } from '@ryh/testing';
import { createTokenHasher } from '../../shared/crypto';
import { bootstrapSuperAdmin } from './bootstrap';
import { StaffAdminService } from './staff-admin.service';
import { StaffSessionService } from './staff-session.service';
import { StaffTokens } from './staff-tokens';

const { app, auth, database, db } = createTestContext();

beforeAll(() => migrate(database));
afterAll(() => database.close());

/** A signed-in staff member with exactly these permissions (or roles). */
async function signedInStaff(options: Parameters<typeof createStaffMember>[1]) {
  const who = await createStaffMember(db, options);
  const { accessToken } = await staffSignIn(app, who);
  return { ...who, headers: { authorization: `Bearer ${accessToken}` } };
}

const superAdmin = () => signedInStaff({ roleKeys: ['super_admin'] });

async function roleId(permissions: string[]) {
  const [role] = await db
    .insert(roles)
    .values({
      key: `r_${Math.random().toString(36).slice(2, 10)}`,
      name: `Role ${Math.random().toString(36).slice(2, 6)}`,
      permissions,
    })
    .returning();
  return role!.id;
}

describe('staff management', () => {
  it('invites, lists, edits, deactivates and reactivates staff', async () => {
    const boss = await superAdmin();
    const support = await roleId(['members:read']);
    const email = uniqueContact().email;

    const invited = await request(app)
      .post('/v1/admin/staff/invites')
      .set(boss.headers)
      .send({ email: email.toUpperCase(), fullName: 'Chidi Okafor', roleIds: [support] });
    expect(invited.status).toBe(201);
    expect(invited.body).toMatchObject({ email, status: 'invited', permissions: ['members:read'] });
    expect(invited.body.inviteExpiresAt).toBeTruthy();
    const event = await latestEvent(db, IdentityEvents.staffInvited, { staffId: invited.body.id });
    expect(event).toMatchObject({ email, invitedByName: 'Ada Obi' });

    const dupe = await request(app)
      .post('/v1/admin/staff/invites')
      .set(boss.headers)
      .send({ email, fullName: 'Chidi Okafor', roleIds: [support] });
    expect(dupe.body.code).toBe('staff_already_invited');

    const list = await request(app)
      .get('/v1/admin/staff')
      .query({ q: 'chidi okafor', status: 'invited' })
      .set(boss.headers);
    expect(list.body.staff.some((s: { id: string }) => s.id === invited.body.id)).toBe(true);
    const byRole = await request(app)
      .get('/v1/admin/staff')
      .query({ roleId: support })
      .set(boss.headers);
    expect(byRole.body).toMatchObject({ total: 1 });

    const resent = await request(app)
      .post(`/v1/admin/staff/${invited.body.id}/invite/resend`)
      .set(boss.headers);
    expect(resent.status).toBe(200);

    const editor = await roleId(['members:read', 'members:manage']);
    const edited = await request(app)
      .patch(`/v1/admin/staff/${invited.body.id}`)
      .set(boss.headers)
      .send({ fullName: 'Chidi O. Okafor', roleIds: [editor] });
    expect(edited.body).toMatchObject({
      fullName: 'Chidi O. Okafor',
      permissions: ['members:manage', 'members:read'],
    });

    const deactivated = await request(app)
      .post(`/v1/admin/staff/${invited.body.id}/deactivate`)
      .set(boss.headers);
    expect(deactivated.body.status).toBe('deactivated');
    // A deactivated person's invite no longer works, and reactivating needs a new invite.
    const reactivated = await request(app)
      .post(`/v1/admin/staff/${invited.body.id}/reactivate`)
      .set(boss.headers);
    expect(reactivated.body.status).toBe('invited');

    const got = await request(app).get(`/v1/admin/staff/${invited.body.id}`).set(boss.headers);
    expect(got.body.id).toBe(invited.body.id);
    expect(
      (await request(app).get(`/v1/admin/staff/${boss.roleIds[0]}`).set(boss.headers)).status,
    ).toBe(404);

    const cancelled = await request(app)
      .delete(`/v1/admin/staff/${invited.body.id}/invite`)
      .set(boss.headers);
    expect(cancelled.status).toBe(204);
    expect(
      await db.query.staffMembers.findFirst({ where: eq(staffMembers.id, invited.body.id) }),
    ).toBeUndefined();
  });

  it('ends sessions on deactivation and protects self and accepted invites', async () => {
    const boss = await superAdmin();
    const target = await createStaffMember(db, { permissions: ['members:read'] });
    const session = await staffSignIn(app, target);

    const self = await request(app)
      .post(`/v1/admin/staff/${boss.staff.id}/deactivate`)
      .set(boss.headers);
    expect(self.body.code).toBe('cannot_change_self');

    await request(app).post(`/v1/admin/staff/${target.staff.id}/deactivate`).set(boss.headers);
    expect(
      (await request(app).post('/v1/staff/auth/refresh').set('cookie', session.cookie)).status,
    ).toBe(401);
    // Doing it twice is harmless.
    expect(
      (await request(app).post(`/v1/admin/staff/${target.staff.id}/deactivate`).set(boss.headers))
        .body.status,
    ).toBe('deactivated');
    const back = await request(app)
      .post(`/v1/admin/staff/${target.staff.id}/reactivate`)
      .set(boss.headers);
    expect(back.body.status).toBe('active');

    const accepted = await request(app)
      .delete(`/v1/admin/staff/${target.staff.id}/invite`)
      .set(boss.headers);
    expect(accepted.body.code).toBe('invite_already_accepted');
    const resend = await request(app)
      .post(`/v1/admin/staff/${target.staff.id}/invite/resend`)
      .set(boss.headers);
    expect(resend.body.code).toBe('invite_already_accepted');
    const existing = await request(app)
      .post('/v1/admin/staff/invites')
      .set(boss.headers)
      .send({ email: target.staff.email, fullName: 'Ada Obi', roleIds: target.roleIds });
    expect(existing.body.code).toBe('staff_exists');
  });

  it('resets 2FA for a lost phone', async () => {
    const boss = await superAdmin();
    const target = await createStaffMember(db, { permissions: ['staff:read'] });
    const session = await staffSignIn(app, target);

    const self = await request(app)
      .post(`/v1/admin/staff/${boss.staff.id}/mfa/reset`)
      .set(boss.headers);
    expect(self.body.code).toBe('cannot_change_self');

    const reset = await request(app)
      .post(`/v1/admin/staff/${target.staff.id}/mfa/reset`)
      .set(boss.headers);
    expect(reset.body.mfaEnabled).toBe(false);
    expect(
      await latestEvent(db, IdentityEvents.staffMfaReset, { staffId: target.staff.id }),
    ).toMatchObject({ email: target.staff.email });
    expect(
      (await request(app).post('/v1/staff/auth/refresh').set('cookie', session.cookie)).status,
    ).toBe(401);
    const login = await request(app)
      .post('/v1/staff/auth/login')
      .send({ email: target.staff.email, password: target.password });
    expect(login.body.mfa).toBe('setup');
  });

  it('only lets people give permissions they hold', async () => {
    const lead = await signedInStaff({
      permissions: ['staff:read', 'staff:manage', 'members:read'],
    });
    const superRole = await db.query.roles.findFirst({ where: eq(roles.key, 'super_admin') });

    const escalate = await request(app)
      .post('/v1/admin/staff/invites')
      .set(lead.headers)
      .send({ email: uniqueContact().email, fullName: 'Sneaky Friend', roleIds: [superRole!.id] });
    expect(escalate.status).toBe(403);
    expect(escalate.body.code).toBe('permission_escalation');
    expect(escalate.body.missingPermissions).toContain('orders:refund');

    const fine = await request(app)
      .post('/v1/admin/staff/invites')
      .set(lead.headers)
      .send({
        email: uniqueContact().email,
        fullName: 'Ngozi Eze',
        roleIds: [await roleId(['members:read'])],
      });
    expect(fine.status).toBe(201);

    // …and can't manage someone more powerful than themselves.
    const boss = await createStaffMember(db, { roleKeys: ['super_admin'] });
    const lockOut = await request(app)
      .post(`/v1/admin/staff/${boss.staff.id}/deactivate`)
      .set(lead.headers);
    expect(lockOut.body.code).toBe('permission_escalation');
  });

  it('checks permissions on every route', async () => {
    const viewer = await signedInStaff({ permissions: ['staff:read'] });
    expect((await request(app).get('/v1/admin/staff').set(viewer.headers)).status).toBe(200);
    expect((await request(app).get('/v1/admin/roles').set(viewer.headers)).status).toBe(200);
    expect((await request(app).get('/v1/admin/permissions').set(viewer.headers)).status).toBe(200);
    const invite = await request(app)
      .post('/v1/admin/staff/invites')
      .set(viewer.headers)
      .send({ email: uniqueContact().email, fullName: 'No Way', roleIds: viewer.roleIds });
    expect(invite.status).toBe(403);
    expect((await request(app).get('/v1/admin/members').set(viewer.headers)).status).toBe(403);
    expect(
      (
        await request(app)
          .post('/v1/admin/roles')
          .set(viewer.headers)
          .send({ name: 'x', permissions: [] })
      ).status,
    ).toBe(403);
  });

  it('applies role changes at once in identity (no need to wait for a new token)', async () => {
    const boss = await superAdmin();
    const viewer = await signedInStaff({ permissions: ['staff:read'] });
    expect((await request(app).get('/v1/admin/staff').set(viewer.headers)).status).toBe(200);
    await request(app)
      .patch(`/v1/admin/staff/${viewer.staff.id}`)
      .set(boss.headers)
      .send({ roleIds: [await roleId(['members:read'])] });
    expect((await request(app).get('/v1/admin/staff').set(viewer.headers)).status).toBe(403);
    expect((await request(app).get('/v1/admin/members').set(viewer.headers)).status).toBe(200);
  });

  it('always keeps one super admin', async () => {
    const boss = await superAdmin();
    const other = await roleId(['staff:read']);
    const spy = jest
      .spyOn(StaffAdminService.prototype as never, 'activeSuperAdmins')
      .mockResolvedValue(0 as never);
    try {
      const demote = await request(app)
        .patch(`/v1/admin/staff/${boss.staff.id}`)
        .set(boss.headers)
        .send({ roleIds: [other] });
      expect(demote.body.code).toBe('last_super_admin');
      const second = await createStaffMember(db, { roleKeys: ['super_admin'] });
      const deactivate = await request(app)
        .post(`/v1/admin/staff/${second.staff.id}/deactivate`)
        .set(boss.headers);
      expect(deactivate.body.code).toBe('last_super_admin');
    } finally {
      spy.mockRestore();
    }
    // With another super admin around, stepping down is fine.
    const allowed = await request(app)
      .patch(`/v1/admin/staff/${boss.staff.id}`)
      .set(boss.headers)
      .send({ roleIds: [other] });
    expect(allowed.status).toBe(200);
  });
});

describe('roles', () => {
  it('creates, edits and deletes roles', async () => {
    const boss = await superAdmin();
    const catalog = await request(app).get('/v1/admin/permissions').set(boss.headers);
    expect(catalog.body.permissions).toHaveLength(ALL_PERMISSIONS.length);
    expect(catalog.body.permissions[0]).toEqual(
      expect.objectContaining({ key: expect.any(String), area: expect.any(String) }),
    );

    const created = await request(app)
      .post('/v1/admin/roles')
      .set(boss.headers)
      .send({
        name: 'Consultation coordinator',
        permissions: ['consultations:read', 'members:read'],
      });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      key: expect.stringMatching(/^consultation_coordinator/),
      permissions: ['consultations:read', 'members:read'],
      isSystem: false,
      staffCount: 0,
    });
    const twin = await request(app)
      .post('/v1/admin/roles')
      .set(boss.headers)
      .send({ name: 'Consultation coordinator', permissions: ['members:read'] });
    expect(twin.body.key).not.toBe(created.body.key);

    const unknown = await request(app)
      .post('/v1/admin/roles')
      .set(boss.headers)
      .send({ name: 'Bad', permissions: ['orders:steal'] });
    expect(unknown.status).toBe(400);

    const updated = await request(app)
      .patch(`/v1/admin/roles/${created.body.id}`)
      .set(boss.headers)
      .send({
        description: 'Books and follows up consultations',
        permissions: ['consultations:manage'],
      });
    expect(updated.body).toMatchObject({
      description: 'Books and follows up consultations',
      permissions: ['consultations:manage'],
    });

    // In use: can't be deleted.
    await createStaffMember(db, { roleKeys: [created.body.key] });
    const inUse = await request(app).delete(`/v1/admin/roles/${created.body.id}`).set(boss.headers);
    expect(inUse.body).toMatchObject({ code: 'role_in_use', staffCount: 1 });
    expect(
      (await request(app).delete(`/v1/admin/roles/${twin.body.id}`).set(boss.headers)).status,
    ).toBe(204);

    const list = await request(app).get('/v1/admin/roles').set(boss.headers);
    const superRole = list.body.roles.find((r: { key: string }) => r.key === 'super_admin');
    expect(superRole).toMatchObject({ isSystem: true, allPermissions: true });
    expect(superRole.permissions).toHaveLength(ALL_PERMISSIONS.length);
    expect(list.body.roles.find((r: { id: string }) => r.id === created.body.id).staffCount).toBe(
      1,
    );

    expect(
      (
        await request(app)
          .patch(`/v1/admin/roles/${superRole.id}`)
          .set(boss.headers)
          .send({ name: 'x y' })
      ).body.code,
    ).toBe('role_locked');
    expect(
      (await request(app).delete(`/v1/admin/roles/${superRole.id}`).set(boss.headers)).body.code,
    ).toBe('role_locked');
    expect(
      (await request(app).delete(`/v1/admin/roles/${boss.staff.id}`).set(boss.headers)).status,
    ).toBe(404);
  });

  it("won't let someone create or edit a role beyond their own permissions", async () => {
    const manager = await signedInStaff({ permissions: ['roles:manage', 'members:read'] });
    const tooMuch = await request(app)
      .post('/v1/admin/roles')
      .set(manager.headers)
      .send({ name: 'Refunder', permissions: ['orders:refund'] });
    expect(tooMuch.body.code).toBe('permission_escalation');
    const refunds = await roleId(['orders:refund']);
    const strip = await request(app)
      .patch(`/v1/admin/roles/${refunds}`)
      .set(manager.headers)
      .send({ permissions: ['members:read'] });
    expect(strip.body.code).toBe('permission_escalation');
  });
});

describe('members', () => {
  it('finds, shows, disables and re-enables a member', async () => {
    const support = await signedInStaff({ permissions: ['members:read', 'members:manage'] });
    const member = await createMember(db);

    const list = await request(app)
      .get('/v1/admin/members')
      .query({ q: member.user.email.slice(0, 14) })
      .set(support.headers);
    expect(list.body.members[0]).toMatchObject({ id: member.user.id, status: 'active' });
    expect(list.body.total).toBeGreaterThanOrEqual(1);

    const shown = await request(app)
      .get(`/v1/admin/members/${member.user.id}`)
      .set(support.headers);
    expect(shown.body).toMatchObject({ email: member.user.email, signInMethods: ['password'] });

    const disabled = await request(app)
      .post(`/v1/admin/members/${member.user.id}/disable`)
      .set(support.headers)
      .send({ reason: 'Chargeback' });
    expect(disabled.body.status).toBe('disabled');
    expect(
      await latestEvent(db, IdentityEvents.userDisabled, { userId: member.user.id }),
    ).toMatchObject({ reason: 'Chargeback', byStaffId: support.staff.id });
    const login = await request(app)
      .post('/v1/auth/login')
      .send({ email: member.user.email, password: member.password });
    expect(login.status).toBe(403);

    const enabled = await request(app)
      .post(`/v1/admin/members/${member.user.id}/enable`)
      .set(support.headers);
    expect(enabled.body.status).toBe('active');
    const filtered = await request(app)
      .get('/v1/admin/members')
      .query({ status: 'disabled', limit: 5 })
      .set(support.headers);
    expect(filtered.body.members.every((m: { status: string }) => m.status === 'disabled')).toBe(
      true,
    );

    const missing = await request(app)
      .get(`/v1/admin/members/${support.staff.id}`)
      .set(support.headers);
    expect(missing.body.code).toBe('member_not_found');
    await db.update(users).set({ status: 'active' }).where(eq(users.id, member.user.id));
  });
});

describe('bootstrapSuperAdmin (first super admin on hosts without a shell)', () => {
  const admin = () =>
    new StaffAdminService({
      db,
      sessions: new StaffSessionService(
        db,
        auth.signer,
        createTokenHasher(testSettings.tokenHashSecret),
      ),
      tokens: new StaffTokens(db, createTokenHasher(testSettings.tokenHashSecret)),
      logger: silentLogger(),
      adminAppUrl: testSettings.adminAppUrl,
      exposeSecretsInLogs: false,
    });
  const noStaffYet = () =>
    jest
      .spyOn(db, 'select')
      .mockReturnValueOnce({ from: () => Promise.resolve([{ value: 0 }]) } as never);

  it('invites the super admin only when there are no staff yet', async () => {
    const email = uniqueContact().email;
    expect(
      await bootstrapSuperAdmin(db, admin(), silentLogger(), { email, fullName: 'Lee Owonikoko' }),
    ).toBe('skipped');

    noStaffYet();
    expect(
      await bootstrapSuperAdmin(db, admin(), silentLogger(), { email, fullName: 'Lee Owonikoko' }),
    ).toBe('created');
    const staff = await db.query.staffMembers.findFirst({ where: eq(staffMembers.email, email) });
    expect(
      await latestEvent(db, IdentityEvents.staffInvited, { staffId: staff!.id }),
    ).toMatchObject({
      email,
      roles: ['Super admin'],
    });

    // Another instance starting at the same moment: no crash.
    noStaffYet();
    expect(
      await bootstrapSuperAdmin(db, admin(), silentLogger(), { email, fullName: 'Lee Owonikoko' }),
    ).toBe('skipped');
  });
});
