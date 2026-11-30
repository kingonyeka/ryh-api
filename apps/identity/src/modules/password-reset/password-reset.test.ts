import request from 'supertest';
import { eq } from 'drizzle-orm';
import { oneTimeTokens, passwordCredentials, users } from '../../db/schema';
import { IdentityEvents } from '../../shared/events';
import { silentLogger } from '@ryh/testing';
import {
  createMember,
  createTestContext,
  latestEvent,
  migrate,
  parseSetCookie,
} from '../../test/helpers';

const { app, database, db } = createTestContext();

beforeAll(() => migrate(database));
afterAll(() => database.close());

const forgot = (email: string) => request(app).post('/v1/auth/password/forgot').send({ email });
const check = (token: string) => request(app).post('/v1/auth/password/reset/check').send({ token });
const reset = (token: string, password = 'NewReclaim2026') =>
  request(app).post('/v1/auth/password/reset').send({ token, password });
const login = (email: string, password: string) =>
  request(app).post('/v1/auth/login').send({ email, password });

async function resetTokenFor(userId: string) {
  const event = await latestEvent(db, IdentityEvents.passwordResetRequested, { userId });
  return event && new URL(event.link!).searchParams.get('token')!;
}

async function expireLinks(userId: string) {
  await db
    .update(oneTimeTokens)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(oneTimeTokens.userId, userId));
}

describe('POST /v1/auth/password/forgot', () => {
  it('emails a reset link that lasts 30 minutes', async () => {
    const { user } = await createMember(db);

    const res = await forgot(user.email);
    expect(res.status).toBe(202);
    expect(res.body.email).toBe(user.email);

    const event = await latestEvent(db, IdentityEvents.passwordResetRequested, { userId: user.id });
    expect(event!.link).toMatch(/^http:\/\/localhost:3000\/auth\/reset-password\?token=[\w-]{43}$/);
    expect(new Date(event!.expiresAt!).getTime() - Date.now()).toBeGreaterThan(29 * 60_000);
  });

  it('gives the same answer for emails without an account', async () => {
    const res = await forgot('no.such.person@example.com');
    expect(res.status).toBe(202);
    expect(Object.keys(res.body).sort()).toEqual(['email', 'resendAvailableAt']);
  });

  it('quietly skips resending within 45 seconds, without revealing the account', async () => {
    const { user } = await createMember(db);
    await forgot(user.email);
    const first = await resetTokenFor(user.id);

    const again = await forgot(user.email);
    expect(again.status).toBe(202);
    expect(await resetTokenFor(user.id)).toBe(first);
  });
});

describe('POST /v1/auth/password/reset/check', () => {
  it('confirms a good link and returns the email ("For tolu…")', async () => {
    const { user } = await createMember(db);
    await forgot(user.email);
    const res = await check((await resetTokenFor(user.id))!);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ email: user.email });
  });

  it('explains an expired link, with what the "Send a new reset link" form needs', async () => {
    const { user } = await createMember(db);
    await forgot(user.email);
    const token = (await resetTokenFor(user.id))!;
    await expireLinks(user.id);

    const res = await check(token);
    expect(res.status).toBe(410);
    expect(res.body).toMatchObject({
      code: 'reset_link_expired',
      email: user.email,
      sentAt: expect.any(String),
      expiredAt: expect.any(String),
    });
  });

  it('rejects links that never existed', async () => {
    const res = await check('made-up-token');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('link_invalid');
  });
});

describe('POST /v1/auth/password/reset', () => {
  it('sets the new password, signs out every device and notifies the member', async () => {
    const { user, password } = await createMember(db);
    const before = await login(user.email, password!);
    const oldCookie = parseSetCookie(before.headers['set-cookie'])!.cookie;

    await forgot(user.email);
    const res = await reset((await resetTokenFor(user.id))!);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ passwordUpdated: true });

    expect((await login(user.email, password!)).status).toBe(401);
    expect((await login(user.email, 'NewReclaim2026')).status).toBe(200);
    expect((await request(app).post('/v1/auth/refresh').set('cookie', oldCookie)).status).toBe(401);

    const notice = await latestEvent(db, IdentityEvents.passwordChanged, { userId: user.id });
    expect(notice).toMatchObject({ email: user.email });
  });

  it('works once; a used link then shows as expired', async () => {
    const { user } = await createMember(db);
    await forgot(user.email);
    const token = (await resetTokenFor(user.id))!;

    expect((await reset(token)).status).toBe(200);
    const again = await reset(token, 'Another2026');
    expect(again.status).toBe(410);
  });

  it('enforces the password rules', async () => {
    const { user } = await createMember(db);
    await forgot(user.email);
    const res = await reset((await resetTokenFor(user.id))!, 'weak');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('validation_failed');
  });

  it('clears a log-in pause', async () => {
    const { user } = await createMember(db);
    await db
      .update(passwordCredentials)
      .set({ failedAttempts: 3, lockedUntil: new Date(Date.now() + 60_000) })
      .where(eq(passwordCredentials.userId, user.id));

    await forgot(user.email);
    await reset((await resetTokenFor(user.id))!);
    expect((await login(user.email, 'NewReclaim2026')).status).toBe(200);
  });

  it('lets a Google/Apple member without a password set one', async () => {
    const { user } = await createMember(db, { password: null });
    await forgot(user.email);
    expect((await reset((await resetTokenFor(user.id))!)).status).toBe(200);
    expect((await login(user.email, 'NewReclaim2026')).status).toBe(200);
  });

  it('sends nothing for disabled accounts and refuses their old links', async () => {
    const { user } = await createMember(db);
    await forgot(user.email);
    const token = (await resetTokenFor(user.id))!;
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, user.id));

    expect((await reset(token)).status).toBe(400);

    const { user: other } = await createMember(db, { status: 'disabled' });
    await forgot(other.email);
    expect(await resetTokenFor(other.id)).toBeUndefined();
  });

  it('logs the link only when DEV_LOG_AUTH_SECRETS is on', async () => {
    const logger = silentLogger();
    const info = jest.spyOn(logger, 'info');
    const dev = createTestContext({ logger, settings: { exposeSecretsInLogs: true } });
    const { user } = await createMember(dev.db);

    await request(dev.app).post('/v1/auth/password/forgot').send({ email: user.email });
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({
        devPreview: expect.objectContaining({ link: expect.any(String) }),
      }),
      'DEV ONLY: reset link',
    );
    await dev.database.close();
  });
});
