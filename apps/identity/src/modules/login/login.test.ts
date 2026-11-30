import request from 'supertest';
import { eq } from 'drizzle-orm';
import { passwordCredentials } from '../../db/schema';
import { createMember, createTestContext, migrate, parseSetCookie } from '../../test/helpers';

const { app, auth, database, db } = createTestContext();

beforeAll(() => migrate(database));
afterAll(() => database.close());

const login = (body: Record<string, unknown>) => request(app).post('/v1/auth/login').send(body);

async function credentialOf(userId: string) {
  return db.query.passwordCredentials.findFirst({ where: eq(passwordCredentials.userId, userId) });
}

describe('POST /v1/auth/login', () => {
  it('logs in with email and password and returns a session', async () => {
    const { user, password } = await createMember(db);

    const res = await login({ email: user.email, password });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({
      id: user.id,
      email: user.email,
      fullName: user.fullName,
    });
    expect(await auth.verifier.verify(res.body.accessToken)).toMatchObject({ id: user.id });

    // "Keep me logged in" not ticked: the cookie ends when the browser closes.
    const cookie = parseSetCookie(res.headers['set-cookie'])!;
    expect(cookie).toMatchObject({ name: 'ryh_refresh' });
    expect(cookie.attrs.expires).toBeUndefined();
  });

  it('keeps you logged in for 30 days when asked', async () => {
    const { user, password } = await createMember(db);
    const res = await login({ email: user.email, password, rememberMe: true });
    const expires = new Date(parseSetCookie(res.headers['set-cookie'])!.attrs.expires as string);
    expect(expires.getTime() - Date.now()).toBeGreaterThan(29 * 24 * 60 * 60 * 1000);
  });

  it('ignores the case of the email', async () => {
    const { user, password } = await createMember(db);
    const res = await login({ email: user.email.toUpperCase(), password });
    expect(res.status).toBe(200);
  });

  it('says how many tries are left after a wrong password', async () => {
    const { user } = await createMember(db);

    const first = await login({ email: user.email, password: 'Wrong1234' });
    expect(first.status).toBe(401);
    expect(first.body).toMatchObject({ code: 'invalid_password', attemptsRemaining: 4 });

    await login({ email: user.email, password: 'Wrong1234' });
    const third = await login({ email: user.email, password: 'Wrong1234' });
    expect(third.body.attemptsRemaining).toBe(2); // "2 tries left before we pause log-in"
  });

  it('pauses log-in for 15 minutes after 5 wrong passwords, even for the right one', async () => {
    const { user, password } = await createMember(db);
    for (let i = 0; i < 4; i += 1) await login({ email: user.email, password: 'Wrong1234' });

    const fifth = await login({ email: user.email, password: 'Wrong1234' });
    expect(fifth.status).toBe(423);
    expect(fifth.body.code).toBe('account_locked');
    expect(fifth.body.retryAfterSeconds).toBeGreaterThan(14 * 60);
    expect(Number(fifth.headers['retry-after'])).toBeGreaterThan(14 * 60);

    const rightButLocked = await login({ email: user.email, password });
    expect(rightButLocked.status).toBe(423);
  });

  it('lets you in again after the pause, with a fresh count', async () => {
    const { user, password } = await createMember(db);
    for (let i = 0; i < 5; i += 1) await login({ email: user.email, password: 'Wrong1234' });

    await db
      .update(passwordCredentials)
      .set({ lockedUntil: new Date(Date.now() - 1000) })
      .where(eq(passwordCredentials.userId, user.id));

    const wrongAfterPause = await login({ email: user.email, password: 'Wrong1234' });
    expect(wrongAfterPause.body.attemptsRemaining).toBe(4);

    const ok = await login({ email: user.email, password });
    expect(ok.status).toBe(200);
    expect(await credentialOf(user.id)).toMatchObject({ failedAttempts: 0, lockedUntil: null });
  });

  it('resets the wrong-password count after a successful log-in', async () => {
    const { user, password } = await createMember(db);
    await login({ email: user.email, password: 'Wrong1234' });
    await login({ email: user.email, password });
    expect((await credentialOf(user.id))!.failedAttempts).toBe(0);
  });

  it('shows "no account found" with a masked email', async () => {
    const res = await login({ email: 'nobody.here@example.com', password: 'Whatever1' });
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'account_not_found', maskedEmail: 'n•••@example.com' });
  });

  it('explains when the account has no password (Google, Apple or link sign-in)', async () => {
    const { user } = await createMember(db, { password: null });
    const res = await login({ email: user.email, password: 'Whatever1' });
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('password_not_set');
  });

  it('refuses disabled accounts, but only after the right password', async () => {
    const { user, password } = await createMember(db, { status: 'disabled' });
    expect((await login({ email: user.email, password: 'Wrong1234' })).body.code).toBe(
      'invalid_password',
    );
    const res = await login({ email: user.email, password });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('account_disabled');
  });

  it('validates the form', async () => {
    const res = await login({ email: 'nope', password: '' });
    expect(res.status).toBe(400);
    expect(res.body.errors.map((e: { field: string }) => e.field)).toEqual(['email', 'password']);
  });
});
