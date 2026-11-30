import { randomUUID } from 'node:crypto';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { eq } from 'drizzle-orm';
import { oauthAccounts, users } from '../../db/schema';
import { IdentityEvents } from '../../shared/events';
import { APPLE_CLIENT_ID, createFakeProviders, GOOGLE_CLIENT_ID } from '../../test/fake-providers';
import {
  createMember,
  createTestContext,
  latestEvent,
  migrate,
  parseSetCookie,
} from '../../test/helpers';

const providers = createFakeProviders();
const { app, auth, database, db } = createTestContext({
  settings: {
    oauthClientIds: { google: [GOOGLE_CLIENT_ID], apple: [APPLE_CLIENT_ID] },
    oauthFetch: providers.fetchFn,
  },
});
const offContext = createTestContext();

beforeAll(() => migrate(database));
afterAll(async () => {
  await database.close();
  await offContext.database.close();
});

const google = (body: Record<string, unknown>) => request(app).post('/v1/auth/google').send(body);
const apple = (body: Record<string, unknown>) => request(app).post('/v1/auth/apple').send(body);

describe('Google and Apple sign-in', () => {
  it('creates an account on first sign-in with Google', async () => {
    const idToken = providers.idToken('google', { name: 'Tolu Adebayo' });
    const { email } = jwt.decode(idToken) as { email: string };

    const res = await google({ idToken });
    expect(res.status).toBe(201);
    expect(res.body.isNewUser).toBe(true);
    expect(res.body.user).toMatchObject({
      email,
      fullName: 'Tolu Adebayo',
      emailVerified: true,
      phone: null,
      phoneVerified: false,
    });
    expect(await auth.verifier.verify(res.body.accessToken)).toMatchObject({
      id: res.body.user.id,
    });

    const welcome = await latestEvent(db, IdentityEvents.userRegistered, {
      userId: res.body.user.id,
    });
    expect(welcome).toMatchObject({ via: 'google' });

    const me = await request(app)
      .get('/v1/account/me')
      .set('authorization', `Bearer ${res.body.accessToken}`);
    expect(me.body.hasPassword).toBe(false);
  });

  it('logs the same person in on later sign-ins', async () => {
    const sub = randomUUID();
    const first = await google({ idToken: providers.idToken('google', { sub }) });
    const second = await google({ idToken: providers.idToken('google', { sub }) });

    expect(second.status).toBe(200);
    expect(second.body.isNewUser).toBe(false);
    expect(second.body.user.id).toBe(first.body.user.id);
  });

  it('links Google to an existing account with the same email', async () => {
    const { user, password } = await createMember(db);
    const res = await google({ idToken: providers.idToken('google', { email: user.email }) });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ isNewUser: false, user: { id: user.id } });
    const links = await db.query.oauthAccounts.findMany({
      where: eq(oauthAccounts.userId, user.id),
    });
    expect(links).toHaveLength(1);

    const login = await request(app).post('/v1/auth/login').send({ email: user.email, password });
    expect(login.status).toBe(200);
  });

  it('uses the name the frontend passes for Apple (Apple sends it only once)', async () => {
    const res = await apple({ idToken: providers.idToken('apple'), fullName: 'Ada Obi' });
    expect(res.status).toBe(201);
    expect(res.body.user.fullName).toBe('Ada Obi');
  });

  it('falls back to the email name when no name is given', async () => {
    const relay = `hidden${Date.now()}`;
    const idToken = providers.idToken('apple', { email: `${relay}@privaterelay.appleid.com` });
    const res = await apple({ idToken });
    expect(res.status).toBe(201);
    expect(res.body.user.fullName).toBe(relay);
  });

  it('honours "Keep me logged in"', async () => {
    const res = await google({ idToken: providers.idToken('google'), rememberMe: true });
    expect(parseSetCookie(res.headers['set-cookie'])!.attrs.expires).toBeDefined();
  });

  it('refuses emails the provider has not verified, or no email at all', async () => {
    const unverified = await google({
      idToken: providers.idToken('google', { email_verified: false }),
    });
    expect(unverified.status).toBe(409);
    expect(unverified.body.code).toBe('email_not_verified_by_provider');

    const noEmail = await apple({ idToken: providers.idToken('apple', { email: undefined }) });
    expect(noEmail.status).toBe(409);
  });

  it('refuses disabled accounts', async () => {
    const { user } = await createMember(db, { status: 'disabled' });
    const res = await google({ idToken: providers.idToken('google', { email: user.email }) });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('account_disabled');
  });

  it('refuses a linked account that has since been disabled', async () => {
    const sub = randomUUID();
    const first = await google({ idToken: providers.idToken('google', { sub }) });
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, first.body.user.id));

    const again = await google({
      idToken: providers.idToken('google', { sub }),
    });
    expect(again.status).toBe(403);
  });

  it('handles two first-time sign-ins for the same person racing each other', async () => {
    const email = `racer.${Date.now()}@example.com`;
    const results = await Promise.all(
      [1, 2, 3].map(() => google({ idToken: providers.idToken('google', { email }) })),
    );
    for (const res of results) expect([200, 201, 409]).toContain(res.status);
    expect(results.filter((res) => res.status === 201)).toHaveLength(1);
  });

  it('checks the nonce when the frontend sends one', async () => {
    const idToken = providers.idToken('google', { nonce: 'abc123' });
    expect((await google({ idToken, nonce: 'wrong' })).status).toBe(401);
    expect((await google({ idToken, nonce: 'abc123' })).status).toBe(201);
  });

  it.each([
    ['meant for another app', { audience: 'someone-elses-app' }],
    ['from the wrong issuer', { issuer: 'https://evil.example.com' }],
    ['expired', { expiresIn: -60 }],
    ['signed with an unknown key', { keyid: 'unknown-key' }],
  ])('refuses a token %s', async (_label, options) => {
    const res = await google({ idToken: providers.idToken('google', {}, options) });
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('provider_token_invalid');
  });

  it('refuses tokens that are not RS256 or not tokens at all', async () => {
    const hs256 = jwt.sign({ sub: 'x' }, 'secret', { algorithm: 'HS256', keyid: 'google-key-1' });
    expect((await google({ idToken: hs256 })).status).toBe(401);
    expect((await google({ idToken: 'not-a-token' })).status).toBe(401);
  });

  it('answers 503 when a provider is not configured yet', async () => {
    const res = await request(offContext.app).post('/v1/auth/apple').send({ idToken: 'x' });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('provider_not_configured');
    const googleRes = await request(offContext.app).post('/v1/auth/google').send({ idToken: 'x' });
    expect(googleRes.body.detail).toMatch(/Google/);
  });
});

describe('provider key caching', () => {
  it('answers 503 while the provider is down, then fetches its keys once and reuses them', async () => {
    const isolated = createFakeProviders();
    const ctx = createTestContext({
      settings: {
        oauthClientIds: { google: [GOOGLE_CLIENT_ID], apple: [] },
        oauthFetch: isolated.fetchFn,
      },
    });

    isolated.failFetches(true);
    const down = await request(ctx.app)
      .post('/v1/auth/google')
      .send({ idToken: isolated.idToken('google') });
    expect(down.status).toBe(503);
    expect(down.body.code).toBe('provider_unavailable');

    isolated.failFetches(false);
    await request(ctx.app)
      .post('/v1/auth/google')
      .send({ idToken: isolated.idToken('google') });
    await request(ctx.app)
      .post('/v1/auth/google')
      .send({ idToken: isolated.idToken('google') });
    expect(isolated.fetchCount).toBe(2);

    const user = await ctx.db.query.users.findFirst({ where: eq(users.status, 'active') });
    expect(user).toBeDefined();
    await ctx.database.close();
  });
});
