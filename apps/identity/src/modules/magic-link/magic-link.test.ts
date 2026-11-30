import request from 'supertest';
import { eq } from 'drizzle-orm';
import { oneTimeTokens, users } from '../../db/schema';
import { IdentityEvents } from '../../shared/events';
import { silentLogger } from '@ryh/testing';
import {
  createMember,
  createTestContext,
  latestEvent,
  migrate,
  parseSetCookie,
} from '../../test/helpers';

const { app, auth, database, db } = createTestContext();

beforeAll(() => migrate(database));
afterAll(() => database.close());

const requestLink = (body: Record<string, unknown>) =>
  request(app).post('/v1/auth/magic-link').send(body);
const verifyLink = (token: string) =>
  request(app).post('/v1/auth/magic-link/verify').send({ token });

async function linkTokenFor(userId: string) {
  const event = await latestEvent(db, IdentityEvents.magicLinkRequested, { userId });
  return new URL(event!.link!).searchParams.get('token')!;
}

/** As if the 45-second resend timer had run out. */
async function skipResendTimer(userId: string) {
  await db
    .update(oneTimeTokens)
    .set({ createdAt: new Date(Date.now() - 46_000) })
    .where(eq(oneTimeTokens.userId, userId));
}

describe('POST /v1/auth/magic-link', () => {
  it('emails a sign-in link that lasts 15 minutes', async () => {
    const { user } = await createMember(db);

    const res = await requestLink({ email: user.email });
    expect(res.status).toBe(202);
    expect(res.body.email).toBe(user.email);
    expect(new Date(res.body.expiresAt).getTime() - Date.now()).toBeGreaterThan(14 * 60_000);
    expect(new Date(res.body.resendAvailableAt).getTime() - Date.now()).toBeGreaterThan(40_000);

    const event = await latestEvent(db, IdentityEvents.magicLinkRequested, { userId: user.id });
    expect(event!.link).toMatch(/^http:\/\/localhost:3000\/auth\/sign-in-link\?token=[\w-]{43}$/);
    expect(event).toMatchObject({ email: user.email, fullName: user.fullName });
  });

  it('asks you to wait 45 seconds before resending', async () => {
    const { user } = await createMember(db);
    await requestLink({ email: user.email });

    const again = await requestLink({ email: user.email });
    expect(again.status).toBe(429);
    expect(again.body).toMatchObject({ code: 'resend_too_soon' });
    expect(again.body.retryAfterSeconds).toBeGreaterThan(40);
  });

  it('shows "no account found" for unknown emails and refuses disabled accounts', async () => {
    const unknown = await requestLink({ email: 'nobody.at.all@example.com' });
    expect(unknown.status).toBe(404);
    expect(unknown.body).toMatchObject({
      code: 'account_not_found',
      maskedEmail: 'n•••@example.com',
    });

    const { user } = await createMember(db, { status: 'disabled' });
    const disabled = await requestLink({ email: user.email });
    expect(disabled.status).toBe(403);
  });
});

describe('POST /v1/auth/magic-link/verify', () => {
  it('signs you in straight to the dashboard', async () => {
    const { user } = await createMember(db);
    await requestLink({ email: user.email });

    const res = await verifyLink(await linkTokenFor(user.id));
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ id: user.id });
    expect(await auth.verifier.verify(res.body.accessToken)).toMatchObject({ id: user.id });
    expect(parseSetCookie(res.headers['set-cookie'])!.attrs.expires).toBeUndefined();
  });

  it('remembers "Keep me logged in" from when the link was requested', async () => {
    const { user } = await createMember(db);
    await requestLink({ email: user.email, rememberMe: true });
    const res = await verifyLink(await linkTokenFor(user.id));
    expect(parseSetCookie(res.headers['set-cookie'])!.attrs.expires).toBeDefined();
  });

  it('works only once', async () => {
    const { user } = await createMember(db);
    await requestLink({ email: user.email });
    const token = await linkTokenFor(user.id);

    expect((await verifyLink(token)).status).toBe(200);
    const again = await verifyLink(token);
    expect(again.status).toBe(400);
    expect(again.body.code).toBe('link_invalid_or_expired');
  });

  it('stops working after 15 minutes', async () => {
    const { user } = await createMember(db);
    await requestLink({ email: user.email });
    await db
      .update(oneTimeTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(oneTimeTokens.userId, user.id));

    expect((await verifyLink(await linkTokenFor(user.id))).status).toBe(400);
  });

  it('only the newest link works after a resend', async () => {
    const { user } = await createMember(db);
    await requestLink({ email: user.email });
    const first = await linkTokenFor(user.id);

    await skipResendTimer(user.id);
    expect((await requestLink({ email: user.email })).status).toBe(202);
    const second = await linkTokenFor(user.id);

    expect((await verifyLink(first)).status).toBe(400);
    expect((await verifyLink(second)).status).toBe(200);
  });

  it('refuses links for accounts disabled after the link was sent, and unknown tokens', async () => {
    const { user } = await createMember(db);
    await requestLink({ email: user.email });
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, user.id));
    expect((await verifyLink(await linkTokenFor(user.id))).status).toBe(400);

    expect((await verifyLink('made-up-token')).status).toBe(400);
  });

  it('logs the link only when DEV_LOG_AUTH_SECRETS is on', async () => {
    const logger = silentLogger();
    const info = jest.spyOn(logger, 'info');
    const dev = createTestContext({ logger, settings: { exposeSecretsInLogs: true } });
    const { user } = await createMember(dev.db);

    await request(dev.app).post('/v1/auth/magic-link').send({ email: user.email });
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({
        devPreview: expect.objectContaining({ link: expect.any(String) }),
      }),
      'DEV ONLY: sign-in link',
    );
    await dev.database.close();
  });
});
