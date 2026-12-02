import request from 'supertest';
import { eq } from 'drizzle-orm';
import { contactChanges, users } from '../../db/schema';
import { silentLogger } from '@ryh/testing';
import { IdentityEvents } from '../../shared/events';
import {
  createMember,
  createTestContext,
  latestEvent,
  migrate,
  uniqueContact,
} from '../../test/helpers';

const { app, auth, database, db } = createTestContext();

beforeAll(() => migrate(database));
afterAll(() => database.close());

async function member() {
  const { user } = await createMember(db);
  const token = auth.signer.sign({ id: user.id, type: 'client', permissions: [] }).token;
  return { user, headers: { Authorization: `Bearer ${token}` } };
}

const post = (path: string, headers: Record<string, string>, body: object) =>
  request(app).post(path).set(headers).send(body);

async function codeFor(userId: string) {
  const event = await latestEvent(db, IdentityEvents.contactChangeCodeRequested, { userId });
  return event!.code!;
}

/** Lets a test ask for a new code without waiting 30 seconds. */
async function skipResendTimer(userId: string) {
  await db
    .update(contactChanges)
    .set({ codeSentAt: new Date(Date.now() - 60_000) })
    .where(eq(contactChanges.userId, userId));
}

describe('changing email', () => {
  it('sends a code to the new email; the right code changes it and tells the old one', async () => {
    const { user, headers } = await member();
    const newEmail = uniqueContact().email;

    const sent = await post('/v1/account/email/change', headers, { email: newEmail.toUpperCase() });
    expect(sent.status).toBe(202);
    expect(sent.body).toMatchObject({
      kind: 'email',
      sentTo: expect.stringMatching(/^t•••@example\.com$/),
    });

    const event = await latestEvent(db, IdentityEvents.contactChangeCodeRequested, {
      userId: user.id,
    });
    expect(event).toMatchObject({ channel: 'email', destination: newEmail });

    const done = await post('/v1/account/email/verify', headers, { code: event!.code });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ email: newEmail, emailVerified: true });

    const changed = await latestEvent(db, IdentityEvents.contactChanged, { userId: user.id });
    expect(changed).toMatchObject({ kind: 'email', oldValue: user.email, newValue: newEmail });

    // The code can't be used twice.
    expect((await post('/v1/account/email/verify', headers, { code: event!.code })).body.code).toBe(
      'no_pending_change',
    );
  });

  it('refuses the current email, a taken email and quick resends', async () => {
    const { user, headers } = await member();
    const other = await member();

    expect((await post('/v1/account/email/change', headers, { email: user.email })).body.code).toBe(
      'unchanged',
    );
    const taken = await post('/v1/account/email/change', headers, { email: other.user.email });
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe('email_taken');

    const fresh = uniqueContact().email;
    await post('/v1/account/email/change', headers, { email: fresh });
    const again = await post('/v1/account/email/change', headers, { email: fresh });
    expect(again.status).toBe(429);
    expect(again.body.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('counts wrong codes, then stops; only the newest code works', async () => {
    const { user, headers } = await member();
    await post('/v1/account/email/change', headers, { email: uniqueContact().email });
    const firstCode = await codeFor(user.id);
    await skipResendTimer(user.id);
    await post('/v1/account/email/change', headers, { email: uniqueContact().email });

    const stale = await post('/v1/account/email/verify', headers, {
      code: firstCode === '000000' ? '111111' : firstCode,
    });
    expect(stale.body).toMatchObject({ code: 'code_invalid', attemptsRemaining: 4 });

    const current = await codeFor(user.id);
    const wrong = current === '999999' ? '888888' : '999999';
    for (let i = 0; i < 4; i += 1) {
      await post('/v1/account/email/verify', headers, { code: wrong });
    }
    const blocked = await post('/v1/account/email/verify', headers, { code: current });
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('too_many_attempts');
  });

  it('refuses an expired code, and a race where someone else took the email', async () => {
    const { user, headers } = await member();
    const wanted = uniqueContact().email;
    await post('/v1/account/email/change', headers, { email: wanted });
    await db
      .update(contactChanges)
      .set({ codeExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(contactChanges.userId, user.id));
    expect(
      (await post('/v1/account/email/verify', headers, { code: await codeFor(user.id) })).body.code,
    ).toBe('code_invalid');

    await skipResendTimer(user.id);
    await post('/v1/account/email/change', headers, { email: wanted });
    const thief = await member();
    await db.update(users).set({ email: wanted }).where(eq(users.id, thief.user.id));
    const res = await post('/v1/account/email/verify', headers, { code: await codeFor(user.id) });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('email_taken');
  });

  it('validates input and needs a token', async () => {
    const { headers } = await member();
    expect((await post('/v1/account/email/change', headers, { email: 'nope' })).status).toBe(400);
    expect((await post('/v1/account/email/verify', headers, { code: '12' })).status).toBe(400);
    expect(
      (await request(app).post('/v1/account/email/change').send({ email: 'a@b.co' })).status,
    ).toBe(401);
  });
});

describe('changing mobile number', () => {
  it('texts a code to the new number and changes it', async () => {
    const { user, headers } = await member();
    const newPhone = uniqueContact().phone;

    const sent = await post('/v1/account/phone/change', headers, { phone: newPhone });
    expect(sent.status).toBe(202);
    expect(sent.body.sentTo).toMatch(/^\+1•+\d{4}$/);
    const event = await latestEvent(db, IdentityEvents.contactChangeCodeRequested, {
      userId: user.id,
    });
    expect(event).toMatchObject({ channel: 'sms', destination: newPhone });

    const done = await post('/v1/account/phone/verify', headers, { code: event!.code });
    expect(done.body).toMatchObject({ phone: newPhone, phoneVerified: true });
  });

  it('refuses a number another account uses', async () => {
    const { headers } = await member();
    const other = await member();
    const res = await post('/v1/account/phone/change', headers, { phone: other.user.phone });
    expect(res.body.code).toBe('phone_taken');
  });

  it('logs the code locally when DEV_LOG_AUTH_SECRETS is on', async () => {
    const logger = silentLogger();
    const info = jest.spyOn(logger, 'info');
    const dev = createTestContext({ logger, settings: { exposeSecretsInLogs: true } });
    const { user } = await createMember(dev.db);
    const token = dev.auth.signer.sign({ id: user.id, type: 'client', permissions: [] }).token;
    await request(dev.app)
      .post('/v1/account/phone/change')
      .set({ Authorization: `Bearer ${token}` })
      .send({ phone: uniqueContact().phone });
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({
        devPreview: expect.objectContaining({
          contactChangeCode: expect.stringMatching(/^\d{6}$/),
        }),
      }),
      'DEV ONLY: contact change code',
    );
    await dev.database.close();
  });
});
