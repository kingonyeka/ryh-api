import request from 'supertest';
import { eq } from 'drizzle-orm';
import { sessions, users } from '../../db/schema';
import { IdentityEvents } from '../../shared/events';
import {
  createTestContext,
  latestEvent,
  migrate,
  parseSetCookie,
  TRUSTED_ORIGIN,
  uniqueContact,
} from '../../test/helpers';
import { readRefreshCookie } from './cookies';

const { app, auth, database, db } = createTestContext();

beforeAll(() => migrate(database));
afterAll(() => database.close());

/** Signs up a fresh member and returns their access token and refresh cookie. */
async function signedIn(rememberMe = true) {
  const contact = uniqueContact();
  const started = await request(app).post('/v1/auth/register').send(contact);
  const registrationId = started.body.registrationId as string;
  const event = await latestEvent(db, IdentityEvents.registrationCodeRequested, { registrationId });
  const verified = await request(app)
    .post('/v1/auth/register/verify')
    .send({ registrationId, code: event!.code });
  const completed = await request(app).post('/v1/auth/register/complete').send({
    registrationToken: verified.body.registrationToken,
    password: 'Reclaim2026',
    rememberMe,
  });
  return {
    userId: completed.body.user.id as string,
    accessToken: completed.body.accessToken as string,
    cookie: parseSetCookie(completed.headers['set-cookie'])!.cookie,
  };
}

describe('POST /v1/auth/refresh', () => {
  it('issues a new access token and rotates the refresh cookie', async () => {
    const { userId, cookie } = await signedIn();

    const res = await request(app).post('/v1/auth/refresh').set('cookie', cookie);
    expect(res.status).toBe(200);
    // The email and name ride along, e.g. for payment receipts and PDFs.
    expect(await auth.verifier.verify(res.body.accessToken)).toMatchObject({
      id: userId,
      email: expect.stringMatching(/@example\.com$/),
      name: expect.any(String),
    });

    const next = parseSetCookie(res.headers['set-cookie'])!;
    expect(next.cookie).not.toBe(cookie);
    expect(next.attrs.expires).toBeDefined();
  });

  it('ends the session when an old refresh token is reused (possible theft)', async () => {
    const { cookie } = await signedIn();
    const first = await request(app).post('/v1/auth/refresh').set('cookie', cookie);
    const rotated = parseSetCookie(first.headers['set-cookie'])!.cookie;

    const replay = await request(app).post('/v1/auth/refresh').set('cookie', cookie);
    expect(replay.status).toBe(401);
    expect(replay.body.code).toBe('session_expired');

    // The legitimate new token no longer works either: the whole session is closed.
    const afterTheft = await request(app).post('/v1/auth/refresh').set('cookie', rotated);
    expect(afterTheft.status).toBe(401);
  });

  it('keeps a browser-only session browser-only after refreshing', async () => {
    const { cookie } = await signedIn(false);
    const res = await request(app).post('/v1/auth/refresh').set('cookie', cookie);
    expect(parseSetCookie(res.headers['set-cookie'])!.attrs.expires).toBeUndefined();
  });

  it('rejects missing, expired and disabled-account sessions', async () => {
    const missing = await request(app).post('/v1/auth/refresh');
    expect(missing.status).toBe(401);

    const expiring = await signedIn();
    await db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.userId, expiring.userId));
    expect(
      (await request(app).post('/v1/auth/refresh').set('cookie', expiring.cookie)).status,
    ).toBe(401);

    const disabled = await signedIn();
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, disabled.userId));
    const res = await request(app).post('/v1/auth/refresh').set('cookie', disabled.cookie);
    expect(res.status).toBe(401);
    expect(parseSetCookie(res.headers['set-cookie'])!.value).toBe('');
  });

  it('refuses requests from websites that are not ours', async () => {
    const { cookie } = await signedIn();
    const res = await request(app)
      .post('/v1/auth/refresh')
      .set('cookie', cookie)
      .set('origin', 'https://evil.example.com');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('origin_not_allowed');

    const ours = await request(app)
      .post('/v1/auth/refresh')
      .set('cookie', cookie)
      .set('origin', TRUSTED_ORIGIN);
    expect(ours.status).toBe(200);
  });
});

describe('POST /v1/auth/logout', () => {
  it('ends the session and clears the cookie', async () => {
    const { cookie } = await signedIn();
    const res = await request(app).post('/v1/auth/logout').set('cookie', cookie);
    expect(res.status).toBe(204);
    expect(parseSetCookie(res.headers['set-cookie'])!.value).toBe('');

    expect((await request(app).post('/v1/auth/refresh').set('cookie', cookie)).status).toBe(401);
  });

  it('succeeds even without a session', async () => {
    expect((await request(app).post('/v1/auth/logout')).status).toBe(204);
  });
});

describe('GET /v1/account/me', () => {
  it('requires a valid access token', async () => {
    const res = await request(app).get('/v1/account/me');
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('token_missing');
  });

  it('rejects tokens for accounts that no longer exist or are disabled', async () => {
    const gone = auth.tokenFor({ type: 'client', id: '00000000-0000-4000-8000-000000000000' });
    const res = await request(app).get('/v1/account/me').set('authorization', `Bearer ${gone}`);
    expect(res.status).toBe(401);

    const disabled = await signedIn();
    await db.update(users).set({ status: 'disabled' }).where(eq(users.id, disabled.userId));
    const blocked = await request(app)
      .get('/v1/account/me')
      .set('authorization', `Bearer ${disabled.accessToken}`);
    expect(blocked.status).toBe(401);
  });
});

describe('readRefreshCookie', () => {
  const fake = (cookie?: string) => ({ headers: { cookie } }) as never;

  it('finds the refresh cookie among others and decodes it', () => {
    expect(readRefreshCookie(fake('a=1; ryh_refresh=abc%3D%3D; b=2'))).toBe('abc==');
  });

  it('returns undefined when it is missing or empty', () => {
    expect(readRefreshCookie(fake())).toBeUndefined();
    expect(readRefreshCookie(fake('a=1'))).toBeUndefined();
    expect(readRefreshCookie(fake('ryh_refresh='))).toBeUndefined();
  });
});
