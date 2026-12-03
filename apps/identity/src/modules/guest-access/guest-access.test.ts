import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { silentLogger } from '@ryh/testing';
import { oneTimeTokens, passwordCredentials, signInChallenges, users } from '../../db/schema';
import { createTokenHasher } from '../../shared/crypto';
import { IdentityEvents } from '../../shared/events';
import { OneTimeTokens } from '../../shared/one-time-tokens';
import {
  createMember,
  createTestContext,
  latestEvent,
  migrate,
  parseSetCookie,
  testSettings,
  uniqueContact,
} from '../../test/helpers';
import { GuestAccountService } from './guest-account.service';

const ctx = createTestContext();
const { app, db } = ctx;
const guests = new GuestAccountService({
  db,
  tokens: new OneTimeTokens(db, createTokenHasher(testSettings.tokenHashSecret)),
  logger: silentLogger(),
  appUrl: 'http://localhost:3000',
  exposeSecretsInLogs: false,
});

beforeAll(() => migrate(ctx.database));
afterAll(() => ctx.database.close());

const paid = (
  buyer: { fullName: string; email: string; phone: string | null },
  userId: string | null = null,
) => ({
  id: randomUUID(),
  type: 'commerce.order.confirmed.v1',
  source: 'commerce',
  occurredAt: new Date().toISOString(),
  payload: {
    orderId: randomUUID(),
    reference: 'ORD-GUEST123',
    userId,
    email: buyer.email.toUpperCase(),
    guest: { fullName: buyer.fullName, phone: buyer.phone },
    total: 14900,
    currency: 'USD',
    lines: [
      {
        kind: 'consultation',
        name: 'Metabolic Reset Fit Consultation',
        metadata: {
          bookingId: randomUUID(),
          startsAt: '2026-11-24T15:30:00.000Z',
          timeZone: 'Africa/Lagos',
        },
      },
    ],
  },
});

/** The token from the link in the guest.provisioned event. */
async function linkFor(email: string) {
  const event = await latestEvent(db, IdentityEvents.guestProvisioned, { email });
  return { event: event!, token: event!.link!.split('token=')[1]! };
}

describe('a guest pays: the account is created', () => {
  it('creates it from the checkout details, once, with a 24-hour link', async () => {
    const buyer = uniqueContact();
    const event = paid(buyer);
    expect(await guests.handle(event)).toBe('handled');
    expect(await guests.handle(event)).toBe('duplicate');

    const user = await db.query.users.findFirst({ where: eq(users.email, buyer.email) });
    expect(user).toMatchObject({
      fullName: 'Tolu Adebayo',
      phone: buyer.phone,
      timeZone: 'Africa/Lagos',
      emailVerifiedAt: null,
    });
    const { event: provisioned } = await linkFor(buyer.email);
    expect(provisioned).toMatchObject({
      userId: user!.id,
      newAccount: true,
      orderId: event.payload.orderId,
      orderReference: 'ORD-GUEST123',
      link: expect.stringMatching(/^http:\/\/localhost:3000\/auth\/booking-link\?token=/),
    });
    expect(new Date(provisioned.expiresAt!).getTime() - Date.now()).toBeGreaterThan(23 * 3600_000);
    expect(
      await latestEvent(db, IdentityEvents.userRegistered, { userId: user!.id }),
    ).toMatchObject({
      source: 'guest_checkout',
    });
  });

  it('uses the existing account for a known email; members and other events are ignored', async () => {
    const { user } = await createMember(db);
    await guests.handle(paid({ fullName: 'Someone Else', email: user.email, phone: null }));
    const { event } = await linkFor(user.email);
    expect(event).toMatchObject({ userId: user.id, newAccount: false, fullName: user.fullName });
    expect(await guests.handle(paid(uniqueContact(), randomUUID()))).toBe('ignored');
    expect(await guests.handle({ ...paid(uniqueContact()), type: 'commerce.order.paid.v1' })).toBe(
      'ignored',
    );
  });

  it("a phone already on another account isn't reused; disabled accounts get no link", async () => {
    const { user: other } = await createMember(db);
    const buyer = { ...uniqueContact(), phone: other.phone };
    await guests.handle(paid(buyer));
    const created = await db.query.users.findFirst({ where: eq(users.email, buyer.email) });
    expect(created!.phone).toBeNull();

    const { user: disabled } = await createMember(db, { status: 'disabled' });
    await guests.handle(paid({ fullName: 'X', email: disabled.email, phone: null }));
    expect(
      await latestEvent(db, IdentityEvents.guestProvisioned, { email: disabled.email }),
    ).toBeUndefined();
  });
});

describe('opening the "You\'re booked" link', () => {
  async function guestWithLink(phone: string | null = uniqueContact().phone) {
    const buyer = { ...uniqueContact(), phone };
    await guests.handle(paid(buyer));
    const { token } = await linkFor(buyer.email);
    const user = (await db.query.users.findFirst({ where: eq(users.email, buyer.email) }))!;
    return { buyer, token, user };
  }
  const codeFor = async (userId: string) =>
    (await latestEvent(db, IdentityEvents.signInCodeRequested, { userId }))!.code!;

  it('texts a code; the right code (and a password) signs them in for 30 days', async () => {
    const { token, user } = await guestWithLink();
    const start = await request(app).post('/v1/auth/booking-link').send({ token });
    expect(start.status).toBe(200);
    expect(start.body).toMatchObject({
      channel: 'sms',
      destination: expect.stringMatching(/^\+1•+\d{4}$/),
      channels: { sms: true, email: true },
      firstName: 'Tolu',
    });
    const sms = await latestEvent(db, IdentityEvents.signInCodeRequested, { userId: user.id });
    expect(sms).toMatchObject({
      channel: 'sms',
      phone: user.phone,
      email: null,
      code: expect.stringMatching(/^\d{6}$/),
    });

    // Opening the page again within 30 seconds doesn't send another code.
    const again = await request(app).post('/v1/auth/booking-link').send({ token });
    expect(again.body.challengeId).toBe(start.body.challengeId);
    expect(await codeFor(user.id)).toBe(sms!.code);

    const wrong = await request(app)
      .post('/v1/auth/booking-link/confirm')
      .send({
        challengeId: start.body.challengeId,
        code: sms!.code === '000000' ? '111111' : '000000',
      });
    expect(wrong.status).toBe(400);
    expect(wrong.body).toMatchObject({ code: 'code_invalid', attemptsRemaining: 4 });
    const weak = await request(app)
      .post('/v1/auth/booking-link/confirm')
      .send({ challengeId: start.body.challengeId, code: sms!.code, password: 'weak' });
    expect(weak.status).toBe(400);
    const containsEmail = await request(app)
      .post('/v1/auth/booking-link/confirm')
      .send({
        challengeId: start.body.challengeId,
        code: sms!.code,
        password: `${user.email.split('@')[0]}A1`,
      });
    expect(containsEmail.body.code).toBe('password_contains_email');

    const ok = await request(app)
      .post('/v1/auth/booking-link/confirm')
      .send({ challengeId: start.body.challengeId, code: sms!.code, password: 'Reclaim2026' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ passwordSet: true, user: { id: user.id } });
    expect(parseSetCookie(ok.headers['set-cookie'])!.attrs.expires).toBeDefined();
    const verified = await db.query.users.findFirst({ where: eq(users.id, user.id) });
    expect(verified!.phoneVerifiedAt).not.toBeNull();
    expect(
      await db.query.passwordCredentials.findFirst({
        where: eq(passwordCredentials.userId, user.id),
      }),
    ).toBeDefined();

    // The password works for normal log-in now; the link works once.
    const login = await request(app)
      .post('/v1/auth/login')
      .send({ email: user.email, password: 'Reclaim2026', rememberMe: true });
    expect(login.status).toBe(200);
    const reused = await request(app).post('/v1/auth/booking-link').send({ token });
    expect(reused.status).toBe(410);
    expect(reused.body).toMatchObject({
      code: 'link_expired',
      maskedEmail: expect.stringContaining('•••@example.com'),
    });
    const replay = await request(app)
      .post('/v1/auth/booking-link/confirm')
      .send({ challengeId: start.body.challengeId, code: sms!.code });
    expect(replay.body.code).toBe('challenge_not_found');
  });

  it('"Send to email instead", resend timer, new code replaces the old one, too many tries', async () => {
    const { token, user } = await guestWithLink();
    const start = await request(app).post('/v1/auth/booking-link').send({ token });
    const first = await codeFor(user.id);
    const tooSoon = await request(app)
      .post('/v1/auth/booking-link/resend')
      .send({ challengeId: start.body.challengeId });
    expect(tooSoon.body).toMatchObject({
      code: 'resend_too_soon',
      retryAfterSeconds: expect.any(Number),
    });

    const byEmail = await request(app)
      .post('/v1/auth/booking-link/resend')
      .send({ challengeId: start.body.challengeId, channel: 'email' });
    expect(byEmail.body).toMatchObject({
      channel: 'email',
      destination: expect.stringMatching(/^t•••@/),
    });
    const emailed = await latestEvent(db, IdentityEvents.signInCodeRequested, { userId: user.id });
    expect(emailed).toMatchObject({ channel: 'email', email: user.email });
    const old = await request(app)
      .post('/v1/auth/booking-link/confirm')
      .send({ challengeId: start.body.challengeId, code: first });
    if (first !== emailed!.code) expect(old.body.code).toBe('code_invalid');

    for (let i = 0; i < 5; i += 1) {
      await request(app)
        .post('/v1/auth/booking-link/confirm')
        .send({
          challengeId: start.body.challengeId,
          code: emailed!.code === '000000' ? '111111' : '000000',
        });
    }
    const locked = await request(app)
      .post('/v1/auth/booking-link/confirm')
      .send({ challengeId: start.body.challengeId, code: emailed!.code });
    expect(locked.body.code).toBe('too_many_attempts');

    // A new code unlocks it (the email code expired timer aside).
    await db.update(signInChallenges).set({ lastSentAt: new Date(0) });
    await request(app)
      .post('/v1/auth/booking-link/resend')
      .send({ challengeId: start.body.challengeId });
    const ok = await request(app)
      .post('/v1/auth/booking-link/confirm')
      .send({
        challengeId: start.body.challengeId,
        code: await codeFor(user.id),
        rememberMe: false,
      });
    expect(ok.status).toBe(200);
    expect(ok.body.passwordSet).toBe(false);
    expect(parseSetCookie(ok.headers['set-cookie'])!.attrs.expires).toBeUndefined();
    expect(
      (await db.query.users.findFirst({ where: eq(users.id, user.id) }))!.emailVerifiedAt,
    ).not.toBeNull();
  });

  it('no phone: the code goes by email; texting is refused', async () => {
    const { token, user } = await guestWithLink(null);
    const start = await request(app).post('/v1/auth/booking-link').send({ token });
    expect(start.body).toMatchObject({ channel: 'email', channels: { sms: false, email: true } });
    await db.update(signInChallenges).set({ lastSentAt: new Date(0) });
    const sms = await request(app)
      .post('/v1/auth/booking-link/resend')
      .send({ challengeId: start.body.challengeId, channel: 'sms' });
    expect(sms.body.code).toBe('no_phone');
    expect(await codeFor(user.id)).toMatch(/^\d{6}$/);
  });

  it('expired, unknown and malformed links; unknown challenges', async () => {
    const { token, user } = await guestWithLink();
    await db
      .update(oneTimeTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(oneTimeTokens.userId, user.id));
    const expired = await request(app).post('/v1/auth/booking-link').send({ token });
    expect(expired.status).toBe(410);
    expect(
      (
        await request(app)
          .post('/v1/auth/booking-link')
          .send({ token: 'x'.repeat(43) })
      ).status,
    ).toBe(410);
    expect((await request(app).post('/v1/auth/booking-link').send({ token: 'short' })).status).toBe(
      400,
    );
    const missing = { challengeId: randomUUID(), code: '123456' };
    expect((await request(app).post('/v1/auth/booking-link/confirm').send(missing)).status).toBe(
      404,
    );
    expect(
      (
        await request(app)
          .post('/v1/auth/booking-link/resend')
          .send({ challengeId: missing.challengeId })
      ).status,
    ).toBe(404);
  });
});
