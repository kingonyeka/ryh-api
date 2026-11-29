import request from 'supertest';
import { eq } from 'drizzle-orm';
import { passwordCredentials, registrations, users } from '../../db/schema';
import { IdentityEvents } from '../../shared/events';
import { silentLogger } from '@ryh/testing';
import {
  createTestContext,
  latestEvent,
  migrate,
  parseSetCookie,
  uniqueContact,
} from '../../test/helpers';

const { app, auth, database, db } = createTestContext();

beforeAll(() => migrate(database));
afterAll(() => database.close());

async function codeFor(registrationId: string) {
  const event = await latestEvent(db, IdentityEvents.registrationCodeRequested, { registrationId });
  return event!.code!;
}

/** Moves the code's sent time into the past, as if the 30-second resend timer had run out. */
async function skipResendTimer(registrationId: string) {
  await db
    .update(registrations)
    .set({ codeSentAt: new Date(Date.now() - 31_000) })
    .where(eq(registrations.id, registrationId));
}

async function startRegistration(contact = uniqueContact()) {
  const res = await request(app).post('/v1/auth/register').send(contact);
  expect(res.status).toBe(201);
  return { contact, registrationId: res.body.registrationId as string, body: res.body };
}

async function verified(contact = uniqueContact()) {
  const { registrationId } = await startRegistration(contact);
  const res = await request(app)
    .post('/v1/auth/register/verify')
    .send({ registrationId, code: await codeFor(registrationId) });
  expect(res.status).toBe(200);
  return { contact, registrationId, registrationToken: res.body.registrationToken as string };
}

describe('sign up · step 1 (your details)', () => {
  it('starts a sign-up and queues the code for SMS and email', async () => {
    const { contact, registrationId, body } = await startRegistration();

    expect(body).toMatchObject({
      registrationId: expect.any(String),
      email: contact.email,
      phoneMasked: expect.stringMatching(/^\+1•+\d{4}$/),
    });
    expect(new Date(body.codeExpiresAt).getTime() - Date.now()).toBeGreaterThan(9 * 60_000);
    expect(new Date(body.resendAvailableAt).getTime() - Date.now()).toBeGreaterThan(25_000);

    const event = await latestEvent(db, IdentityEvents.registrationCodeRequested, {
      registrationId,
    });
    expect(event).toMatchObject({
      email: contact.email,
      phone: contact.phone,
      fullName: 'Tolu Adebayo',
    });
    expect(event!.code).toMatch(/^\d{6}$/);
  });

  it('normalises how people type their email and phone', async () => {
    const contact = uniqueContact();
    const res = await request(app)
      .post('/v1/auth/register')
      .send({
        fullName: '  Tolu Adebayo ',
        email: `  ${contact.email.toUpperCase()} `,
        phone: `+1 (555) ${contact.phone.slice(5, 8)}-${contact.phone.slice(8)}`,
      });
    expect(res.status).toBe(201);
    const row = await db.query.registrations.findFirst({
      where: eq(registrations.id, res.body.registrationId),
    });
    expect(row).toMatchObject({
      fullName: 'Tolu Adebayo',
      email: contact.email,
      phone: contact.phone,
    });
  });

  it('lists every invalid field', async () => {
    const res = await request(app)
      .post('/v1/auth/register')
      .send({ fullName: 'T', email: 'nope', phone: '0801234' });
    expect(res.status).toBe(400);
    expect(res.body.errors.map((e: { field: string }) => e.field)).toEqual([
      'fullName',
      'email',
      'phone',
    ]);
  });

  it('asks you to wait 30 seconds before starting again with the same email', async () => {
    const { contact, registrationId } = await startRegistration();
    const again = await request(app).post('/v1/auth/register').send(contact);
    expect(again.status).toBe(429);
    expect(again.body.code).toBe('resend_too_soon');
    expect(again.headers['retry-after']).toBeDefined();

    // "Wrong email or number? Go back and edit" works once the timer has run out.
    await skipResendTimer(registrationId);
    const edited = await request(app).post('/v1/auth/register').send(contact);
    expect(edited.status).toBe(201);
    expect(edited.body.registrationId).not.toBe(registrationId);
  });
});

describe('sign up · step 2 (verify it’s you)', () => {
  it('rejects a wrong code and counts down the attempts', async () => {
    const { registrationId } = await startRegistration();
    const code = await codeFor(registrationId);
    const wrong = code === '000000' ? '111111' : '000000';

    const res = await request(app)
      .post('/v1/auth/register/verify')
      .send({ registrationId, code: wrong });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'code_invalid', attemptsRemaining: 4 });
  });

  it('stops accepting codes after 5 wrong tries', async () => {
    const { registrationId } = await startRegistration();
    const code = await codeFor(registrationId);
    const wrong = code === '000000' ? '111111' : '000000';

    for (let i = 0; i < 5; i += 1) {
      await request(app).post('/v1/auth/register/verify').send({ registrationId, code: wrong });
    }
    const res = await request(app).post('/v1/auth/register/verify').send({ registrationId, code });
    expect(res.status).toBe(429);
    expect(res.body.code).toBe('too_many_attempts');
  });

  it('rejects an expired code', async () => {
    const { registrationId } = await startRegistration();
    await db
      .update(registrations)
      .set({ codeExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(registrations.id, registrationId));

    const res = await request(app)
      .post('/v1/auth/register/verify')
      .send({ registrationId, code: await codeFor(registrationId) });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('code_invalid');
  });

  it('only accepts the newest code after a resend', async () => {
    const { registrationId } = await startRegistration();
    const firstCode = await codeFor(registrationId);

    const tooSoon = await request(app).post('/v1/auth/register/resend').send({ registrationId });
    expect(tooSoon.status).toBe(429);
    expect(tooSoon.body.retryAfterSeconds).toBeGreaterThan(0);

    await skipResendTimer(registrationId);
    const resent = await request(app).post('/v1/auth/register/resend').send({ registrationId });
    expect(resent.status).toBe(200);
    expect(resent.body.registrationId).toBe(registrationId);

    const secondCode = await codeFor(registrationId);
    if (secondCode !== firstCode) {
      const old = await request(app)
        .post('/v1/auth/register/verify')
        .send({ registrationId, code: firstCode });
      expect(old.status).toBe(400);
    }
    const ok = await request(app)
      .post('/v1/auth/register/verify')
      .send({ registrationId, code: secondCode });
    expect(ok.status).toBe(200);
    expect(ok.body.registrationToken).toEqual(expect.any(String));
  });

  it('reports unknown and malformed sign-ups', async () => {
    const unknown = await request(app)
      .post('/v1/auth/register/verify')
      .send({ registrationId: '00000000-0000-4000-8000-000000000000', code: '123456' });
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe('registration_not_found');

    const malformed = await request(app)
      .post('/v1/auth/register/verify')
      .send({ registrationId: 'abc', code: '12' });
    expect(malformed.status).toBe(400);
  });
});

describe('sign up · step 3 (create a password)', () => {
  it('creates a verified account, signs the member in and sets the refresh cookie', async () => {
    const { contact, registrationToken } = await verified();

    const res = await request(app)
      .post('/v1/auth/register/complete')
      .send({ registrationToken, password: 'Reclaim2026' });

    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({
      fullName: 'Tolu Adebayo',
      email: contact.email,
      phone: contact.phone,
      emailVerified: true,
      phoneVerified: true,
    });
    expect(res.body.user).not.toHaveProperty('passwordHash');

    const principal = await auth.verifier.verify(res.body.accessToken);
    expect(principal).toMatchObject({ id: res.body.user.id, type: 'client' });

    const cookie = parseSetCookie(res.headers['set-cookie']);
    expect(cookie).toMatchObject({ name: 'ryh_refresh' });
    expect(cookie!.attrs).toMatchObject({ httponly: true, path: '/v1/auth', samesite: 'Lax' });
    expect(cookie!.attrs.expires).toBeDefined(); // "keep me logged in" is the default at sign-up

    const welcome = await latestEvent(db, IdentityEvents.userRegistered, {
      userId: res.body.user.id,
    });
    expect(welcome).toMatchObject({ email: contact.email });

    const me = await request(app)
      .get('/v1/account/me')
      .set('authorization', `Bearer ${res.body.accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ email: contact.email, hasPassword: true });
  });

  it('hashes the password with Argon2id', async () => {
    const { contact, registrationToken } = await verified();
    await request(app)
      .post('/v1/auth/register/complete')
      .send({ registrationToken, password: 'Reclaim2026' });

    const user = await db.query.users.findFirst({ where: eq(users.email, contact.email) });
    const credential = await db.query.passwordCredentials.findFirst({
      where: eq(passwordCredentials.userId, user!.id),
    });
    expect(credential!.passwordHash).toMatch(/^\$argon2id\$/);
    expect(credential!.passwordHash).not.toContain('Reclaim2026');
  });

  it('enforces the password rules shown on screen', async () => {
    const { registrationToken } = await verified();
    const res = await request(app)
      .post('/v1/auth/register/complete')
      .send({ registrationToken, password: 'short' });
    expect(res.status).toBe(400);
    expect(res.body.errors.map((e: { message: string }) => e.message)).toEqual([
      'Use at least 8 characters',
      'Include a number',
      'Include an uppercase letter',
    ]);
  });

  it('uses a browser-only cookie when "keep me logged in" is off', async () => {
    const { registrationToken } = await verified();
    const res = await request(app)
      .post('/v1/auth/register/complete')
      .send({ registrationToken, password: 'Reclaim2026', rememberMe: false });
    expect(parseSetCookie(res.headers['set-cookie'])!.attrs.expires).toBeUndefined();
  });

  it('accepts each sign-up token once, and rejects expired or unknown ones', async () => {
    const { registrationToken } = await verified();
    const body = { registrationToken, password: 'Reclaim2026' };
    expect((await request(app).post('/v1/auth/register/complete').send(body)).status).toBe(201);

    const reused = await request(app).post('/v1/auth/register/complete').send(body);
    expect(reused.status).toBe(401);
    expect(reused.body.code).toBe('registration_token_invalid');

    const unknown = await request(app)
      .post('/v1/auth/register/complete')
      .send({ registrationToken: 'nope', password: 'Reclaim2026' });
    expect(unknown.status).toBe(401);

    const late = await verified();
    await db
      .update(registrations)
      .set({ completionTokenExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(registrations.id, late.registrationId));
    const expired = await request(app)
      .post('/v1/auth/register/complete')
      .send({ registrationToken: late.registrationToken, password: 'Reclaim2026' });
    expect(expired.status).toBe(401);
  });
});

describe('sign up · existing accounts', () => {
  it('tells you to log in when the email or phone already has an account', async () => {
    const { contact, registrationToken } = await verified();
    await request(app)
      .post('/v1/auth/register/complete')
      .send({ registrationToken, password: 'Reclaim2026' });

    const sameEmail = await request(app)
      .post('/v1/auth/register')
      .send({ ...uniqueContact(), email: contact.email });
    expect(sameEmail.status).toBe(409);
    expect(sameEmail.body.code).toBe('email_already_registered');

    const samePhone = await request(app)
      .post('/v1/auth/register')
      .send({ ...uniqueContact(), phone: contact.phone });
    expect(samePhone.status).toBe(409);
    expect(samePhone.body.code).toBe('phone_already_registered');
  });

  it('handles two sign-ups for the same email racing to finish', async () => {
    const contact = uniqueContact();
    const first = await verified(contact);
    await skipResendTimer(first.registrationId);
    const second = await verified({ ...contact, phone: uniqueContact().phone });

    await request(app)
      .post('/v1/auth/register/complete')
      .send({ registrationToken: first.registrationToken, password: 'Reclaim2026' });
    const loser = await request(app)
      .post('/v1/auth/register/complete')
      .send({ registrationToken: second.registrationToken, password: 'Reclaim2026' });
    expect(loser.status).toBe(409);
    expect(loser.body.code).toBe('email_already_registered');
  });

  it('handles two sign-ups for the same phone racing to finish', async () => {
    const phone = uniqueContact().phone;
    const first = await verified({ ...uniqueContact(), phone });
    const second = await verified({ ...uniqueContact(), phone });

    await request(app)
      .post('/v1/auth/register/complete')
      .send({ registrationToken: first.registrationToken, password: 'Reclaim2026' });
    const loser = await request(app)
      .post('/v1/auth/register/complete')
      .send({ registrationToken: second.registrationToken, password: 'Reclaim2026' });
    expect(loser.status).toBe(409);
    expect(loser.body.code).toBe('phone_already_registered');
  });
});

describe('development helpers', () => {
  it('logs the code only when DEV_LOG_AUTH_SECRETS is on', async () => {
    const logger = silentLogger();
    const info = jest.spyOn(logger, 'info');
    const dev = createTestContext({ logger, settings: { exposeSecretsInLogs: true } });

    await request(dev.app).post('/v1/auth/register').send(uniqueContact());
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({
        devPreview: expect.objectContaining({ registrationCode: expect.any(String) }),
      }),
      'DEV ONLY: registration code',
    );
    await dev.database.close();
  });
});
