import request from 'supertest';
import { eq } from 'drizzle-orm';
import { ALL_PERMISSIONS } from '@ryh/auth';
import { staffCredentials, staffMembers, staffMfaChallenges } from '../../db/schema';
import { IdentityEvents } from '../../shared/events';
import {
  createMember,
  createStaffMember,
  createTestContext,
  latestEvent,
  migrate,
  parseSetCookie,
  staffSignIn,
  TEST_DATABASE_URL,
  testSettings,
  TRUSTED_ORIGIN,
  uniqueContact,
} from '../../test/helpers';
import { createStaffFromCli } from '../../create-staff';
import { currentStep, totpCode } from './totp';

const { app, auth, database, db } = createTestContext();

beforeAll(() => migrate(database));
afterAll(() => database.close());

const cliEnv = {
  IDENTITY_DATABASE_URL: TEST_DATABASE_URL,
  TOKEN_HASH_SECRET: testSettings.tokenHashSecret,
  ADMIN_APP_URL: testSettings.adminAppUrl,
};
const tokenFrom = (link: string) => new URL(link).searchParams.get('token')!;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

describe('the first super admin (staff:create → invite → password → 2FA)', () => {
  it('goes from the terminal to a signed-in super admin', async () => {
    const email = uniqueContact().email.replace('tolu.', 'boss.');
    const { staff, link } = await createStaffFromCli(
      ['--email', email, '--name', 'Lee Owonikoko'],
      cliEnv,
    );
    expect(staff).toMatchObject({ email, status: 'invited', mfaEnabled: false });
    expect(staff.roles.map((r) => r.key)).toEqual(['super_admin']);
    expect(link).toMatch(/^http:\/\/localhost:3100\/auth\/accept-invite\?token=/);
    const emailed = await latestEvent(db, IdentityEvents.staffInvited, { staffId: staff.id });
    expect(emailed).toMatchObject({ email, link, roles: ['Super admin'] });

    // "Set up your account"
    const token = tokenFrom(link);
    const check = await request(app).post('/v1/staff/auth/invite/check').send({ token });
    expect(check.body).toMatchObject({ email, fullName: 'Lee Owonikoko' });

    const weak = await request(app)
      .post('/v1/staff/auth/invite/accept')
      .send({ token, password: 'short' });
    expect(weak.status).toBe(400);

    const accepted = await request(app)
      .post('/v1/staff/auth/invite/accept')
      .send({ token, password: 'Admin2026Pass' });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ mfa: 'setup' });

    // The link works once.
    const again = await request(app)
      .post('/v1/staff/auth/invite/accept')
      .send({ token, password: 'Admin2026Pass' });
    expect(again.status).toBe(410);

    // "Scan this QR code"
    const setup = await request(app)
      .post('/v1/staff/auth/mfa/setup')
      .send({ mfaToken: accepted.body.mfaToken });
    expect(setup.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
    const secret = setup.body.secret as string;

    // Verify is the wrong step until 2FA exists.
    const early = await request(app)
      .post('/v1/staff/auth/mfa/verify')
      .send({ mfaToken: accepted.body.mfaToken, code: '000000' });
    expect(early.body.code).toBe('mfa_wrong_step');

    const wrong = await request(app)
      .post('/v1/staff/auth/mfa/setup/confirm')
      .send({ mfaToken: accepted.body.mfaToken, code: '000000' });
    expect(wrong.status).toBe(401);
    expect(wrong.body).toMatchObject({ code: 'mfa_code_invalid', attemptsRemaining: 4 });

    const confirmed = await request(app)
      .post('/v1/staff/auth/mfa/setup/confirm')
      .send({ mfaToken: accepted.body.mfaToken, code: totpCode(secret, currentStep()) });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.recoveryCodes).toHaveLength(10);
    expect(confirmed.body.staff).toMatchObject({ status: 'active', mfaEnabled: true });
    expect(confirmed.body.staff.permissions).toEqual(ALL_PERMISSIONS);
    const cookie = parseSetCookie(confirmed.headers['set-cookie'])!;
    expect(cookie.name).toBe('ryh_staff_refresh');
    expect(cookie.attrs.path).toBe('/v1/staff/auth');
    expect(cookie.attrs.expires).toBeUndefined();

    const principal = await auth.verifier.verify(confirmed.body.accessToken);
    expect(principal).toMatchObject({ id: staff.id, type: 'staff' });
    expect(principal.permissions.has('staff:manage')).toBe(true);

    const me = await request(app).get('/v1/staff/me').set(bearer(confirmed.body.accessToken));
    expect(me.body).toMatchObject({ email, fullName: 'Lee Owonikoko', mfaEnabled: true });

    // A recovery code signs in once ("Lost your phone?").
    const login = await request(app)
      .post('/v1/staff/auth/login')
      .send({ email, password: 'Admin2026Pass' });
    expect(login.body.mfa).toBe('verify');
    const recovery = confirmed.body.recoveryCodes[0].toLowerCase().replace('-', ' ');
    const withRecovery = await request(app)
      .post('/v1/staff/auth/mfa/verify')
      .send({ mfaToken: login.body.mfaToken, recoveryCode: recovery });
    expect(withRecovery.status).toBe(200);
    expect(withRecovery.body.recoveryCodesRemaining).toBe(9);
    const login2 = await request(app)
      .post('/v1/staff/auth/login')
      .send({ email, password: 'Admin2026Pass' });
    const reused = await request(app)
      .post('/v1/staff/auth/mfa/verify')
      .send({ mfaToken: login2.body.mfaToken, recoveryCode: recovery });
    expect(reused.body.code).toBe('mfa_code_invalid');
  });

  it('refuses a second account for the same email, unknown roles and bad input', async () => {
    const email = uniqueContact().email;
    await createStaffFromCli(['--email', email, '--name', 'Ada Obi'], cliEnv);
    await expect(
      createStaffFromCli(['--email', email, '--name', 'Ada Obi'], cliEnv),
    ).rejects.toThrow(/already has an invite/);
    await expect(
      createStaffFromCli(
        ['--email', uniqueContact().email, '--name', 'X Y', '--role', 'nope'],
        cliEnv,
      ),
    ).rejects.toThrow(/Unknown role: nope/);
    await expect(createStaffFromCli(['--email', 'not-an-email'], cliEnv)).rejects.toThrow(/Usage/);
  });
});

describe('POST /v1/staff/auth/login', () => {
  it('gives the same answer for a wrong password and an unknown email', async () => {
    const who = await createStaffMember(db);
    const wrong = await request(app)
      .post('/v1/staff/auth/login')
      .send({ email: who.staff.email, password: 'Wrong2026Pass' });
    const unknown = await request(app)
      .post('/v1/staff/auth/login')
      .send({ email: uniqueContact().email, password: 'Wrong2026Pass' });
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(wrong.body.code).toBe('invalid_credentials');
    expect(unknown.body.code).toBe('invalid_credentials');
  });

  it('pauses log-in after 5 wrong passwords', async () => {
    const who = await createStaffMember(db);
    for (let i = 0; i < 4; i += 1) {
      await request(app)
        .post('/v1/staff/auth/login')
        .send({ email: who.staff.email, password: 'Wrong2026Pass' });
    }
    const fifth = await request(app)
      .post('/v1/staff/auth/login')
      .send({ email: who.staff.email, password: 'Wrong2026Pass' });
    expect(fifth.status).toBe(423);
    const right = await request(app)
      .post('/v1/staff/auth/login')
      .send({ email: who.staff.email, password: who.password });
    expect(right.status).toBe(423);
  });

  it('refuses deactivated staff and members, and asks for set-up when 2FA is missing', async () => {
    const gone = await createStaffMember(db, { status: 'deactivated' });
    const res = await request(app)
      .post('/v1/staff/auth/login')
      .send({ email: gone.staff.email, password: gone.password });
    expect(res.status).toBe(403);

    const member = await createMember(db);
    const asStaff = await request(app)
      .post('/v1/staff/auth/login')
      .send({ email: member.user.email, password: member.password });
    expect(asStaff.body.code).toBe('invalid_credentials');

    const noMfa = await createStaffMember(db, { mfa: false });
    const setup = await request(app)
      .post('/v1/staff/auth/login')
      .send({ email: noMfa.staff.email, password: noMfa.password });
    expect(setup.body.mfa).toBe('setup');
  });
});

describe('POST /v1/staff/auth/mfa/verify', () => {
  it('signs in with the current code, once per code', async () => {
    const who = await createStaffMember(db, { permissions: ['members:read'] });
    const { accessToken, body } = await staffSignIn(app, who);
    expect(body.staff.permissions).toEqual(['members:read']);
    expect(await auth.verifier.verify(accessToken)).toMatchObject({ type: 'staff' });

    // The same 6-digit code can't be used again (the exact code that was just used).
    const used = await db.query.staffCredentials.findFirst({
      where: eq(staffCredentials.staffId, who.staff.id),
    });
    const login = await request(app)
      .post('/v1/staff/auth/login')
      .send({ email: who.staff.email, password: who.password });
    const replay = await request(app)
      .post('/v1/staff/auth/mfa/verify')
      .send({ mfaToken: login.body.mfaToken, code: totpCode(who.secret, used!.totpLastStep!) });
    expect(replay.body.code).toBe('mfa_code_invalid');
  });

  it('closes the step after 5 wrong codes, and when it expires', async () => {
    const who = await createStaffMember(db);
    const login = await request(app)
      .post('/v1/staff/auth/login')
      .send({ email: who.staff.email, password: who.password });
    const codes: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const res = await request(app)
        .post('/v1/staff/auth/mfa/verify')
        .send({ mfaToken: login.body.mfaToken, code: '000000' });
      codes.push(res.body.code as string);
    }
    expect(codes).toEqual([...Array(4).fill('mfa_code_invalid'), 'mfa_token_invalid']);
    const after = await request(app)
      .post('/v1/staff/auth/mfa/verify')
      .send({ mfaToken: login.body.mfaToken, code: totpCode(who.secret, currentStep()) });
    expect(after.body.code).toBe('mfa_token_invalid');

    const login2 = await request(app)
      .post('/v1/staff/auth/login')
      .send({ email: who.staff.email, password: who.password });
    await db
      .update(staffMfaChallenges)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(staffMfaChallenges.staffId, who.staff.id));
    const expired = await request(app)
      .post('/v1/staff/auth/mfa/verify')
      .send({ mfaToken: login2.body.mfaToken, code: totpCode(who.secret, currentStep()) });
    expect(expired.status).toBe(401);
  });

  it('needs exactly one of code or recoveryCode', async () => {
    const res = await request(app)
      .post('/v1/staff/auth/mfa/verify')
      .send({ mfaToken: 'x'.repeat(20) });
    expect(res.status).toBe(400);
  });
});

describe('staff sessions', () => {
  it('refreshes with the staff cookie and keeps member and staff cookies apart', async () => {
    const who = await createStaffMember(db, { permissions: ['staff:read'] });
    const { cookie } = await staffSignIn(app, who);

    const refreshed = await request(app).post('/v1/staff/auth/refresh').set('cookie', cookie);
    expect(refreshed.status).toBe(200);
    expect(await auth.verifier.verify(refreshed.body.accessToken)).toMatchObject({
      type: 'staff',
      permissions: new Set(['staff:read']),
    });
    // The member endpoint doesn't accept the staff cookie.
    expect((await request(app).post('/v1/auth/refresh').set('cookie', cookie)).status).toBe(401);
    // Reusing the replaced cookie ends the session (theft).
    const replay = await request(app).post('/v1/staff/auth/refresh').set('cookie', cookie);
    expect(replay.status).toBe(401);
    const next = parseSetCookie(refreshed.headers['set-cookie'])!.cookie;
    expect((await request(app).post('/v1/staff/auth/refresh').set('cookie', next)).status).toBe(
      401,
    );
  });

  it('logs out, refuses other websites, and ends sessions of deactivated staff', async () => {
    const who = await createStaffMember(db);
    const first = await staffSignIn(app, who);
    const evil = await request(app)
      .post('/v1/staff/auth/refresh')
      .set('cookie', first.cookie)
      .set('origin', 'https://evil.example.com');
    expect(evil.status).toBe(403);
    const ours = await request(app)
      .post('/v1/staff/auth/logout')
      .set('cookie', first.cookie)
      .set('origin', TRUSTED_ORIGIN);
    expect(ours.status).toBe(204);
    expect(
      (await request(app).post('/v1/staff/auth/refresh').set('cookie', first.cookie)).status,
    ).toBe(401);
    expect((await request(app).post('/v1/staff/auth/logout')).status).toBe(204);
    expect((await request(app).post('/v1/staff/auth/refresh')).status).toBe(401);

    const second = await staffSignIn(app, who, 1);
    await db
      .update(staffMembers)
      .set({ status: 'deactivated' })
      .where(eq(staffMembers.id, who.staff.id));
    expect(
      (await request(app).post('/v1/staff/auth/refresh').set('cookie', second.cookie)).status,
    ).toBe(401);
    const me = await request(app).get('/v1/staff/me').set(bearer(second.accessToken));
    expect(me.body.code).toBe('session_expired');
  });

  it('keeps staff and member tokens on their own side', async () => {
    const who = await createStaffMember(db, { permissions: ['members:read'] });
    const { accessToken } = await staffSignIn(app, who);
    expect((await request(app).get('/v1/account/me').set(bearer(accessToken))).status).toBe(401);

    const memberToken = auth.tokenFor({ type: 'client', id: (await createMember(db)).user.id });
    const res = await request(app).get('/v1/admin/members').set(bearer(memberToken));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('staff_only');
    expect((await request(app).get('/v1/staff/me')).status).toBe(401);
  });
});

describe('staff forgot password', () => {
  it('emails a link, sets the new password and ends every session', async () => {
    const who = await createStaffMember(db);
    const session = await staffSignIn(app, who);

    const requested = await request(app)
      .post('/v1/staff/auth/password/forgot')
      .send({ email: who.staff.email });
    expect(requested.status).toBe(202);
    const event = await latestEvent(db, IdentityEvents.staffPasswordResetRequested, {
      staffId: who.staff.id,
    });
    expect(event!.link).toMatch(/^http:\/\/localhost:3100\/auth\/reset-password\?token=/);
    const token = tokenFrom(event!.link!);

    // Within 45 seconds: same answer, no second email.
    await request(app).post('/v1/staff/auth/password/forgot').send({ email: who.staff.email });
    const unknown = await request(app)
      .post('/v1/staff/auth/password/forgot')
      .send({ email: uniqueContact().email });
    expect(unknown.status).toBe(202);

    expect(
      (await request(app).post('/v1/staff/auth/password/reset/check').send({ token })).body,
    ).toEqual({
      email: who.staff.email,
    });
    const reset = await request(app)
      .post('/v1/staff/auth/password/reset')
      .send({ token, password: 'Brand2026New' });
    expect(reset.body).toEqual({ passwordUpdated: true });
    expect(
      (await request(app).post('/v1/staff/auth/refresh').set('cookie', session.cookie)).status,
    ).toBe(401);
    expect(
      await latestEvent(db, IdentityEvents.staffPasswordChanged, { staffId: who.staff.id }),
    ).toBeDefined();

    const used = await request(app)
      .post('/v1/staff/auth/password/reset')
      .send({ token, password: 'Brand2026New' });
    expect(used.status).toBe(410);
    const bad = await request(app)
      .post('/v1/staff/auth/password/reset/check')
      .send({ token: 'x'.repeat(30) });
    expect(bad.body.code).toBe('link_invalid');

    const login = await request(app)
      .post('/v1/staff/auth/login')
      .send({ email: who.staff.email, password: 'Brand2026New' });
    expect(login.body.mfa).toBe('verify');
  });
});

describe('/v1/staff/me', () => {
  it('changes name and password (other sessions end) and makes new recovery codes', async () => {
    const who = await createStaffMember(db);
    const other = await staffSignIn(app, who);
    const current = await staffSignIn(app, who, 1);
    const headers = bearer(current.accessToken);

    const renamed = await request(app)
      .patch('/v1/staff/me')
      .set(headers)
      .send({ fullName: 'Ada N. Obi' });
    expect(renamed.body.fullName).toBe('Ada N. Obi');

    const wrong = await request(app)
      .post('/v1/staff/me/password')
      .set(headers)
      .send({ currentPassword: 'Nope2026Pass', newPassword: 'Next2026Pass' });
    expect(wrong.body.code).toBe('invalid_password');
    const same = await request(app)
      .post('/v1/staff/me/password')
      .set(headers)
      .send({ currentPassword: who.password, newPassword: who.password });
    expect(same.status).toBe(400);
    const changed = await request(app)
      .post('/v1/staff/me/password')
      .set(headers)
      .send({ currentPassword: who.password, newPassword: 'Next2026Pass' });
    expect(changed.body.passwordUpdated).toBe(true);
    expect(
      (await request(app).post('/v1/staff/auth/refresh').set('cookie', other.cookie)).status,
    ).toBe(401);
    expect(
      (await request(app).post('/v1/staff/auth/refresh').set('cookie', current.cookie)).status,
    ).toBe(200);

    const badCode = await request(app)
      .post('/v1/staff/me/recovery-codes')
      .set(headers)
      .send({ code: '000000' });
    expect(badCode.status).toBe(401);
    // Signing in used up the current codes; pretend time has passed.
    await db
      .update(staffCredentials)
      .set({ totpLastStep: null })
      .where(eq(staffCredentials.staffId, who.staff.id));
    const codes = await request(app)
      .post('/v1/staff/me/recovery-codes')
      .set(headers)
      .send({ code: totpCode(who.secret, currentStep()) });
    expect(codes.body.recoveryCodes).toHaveLength(10);
  });
});
