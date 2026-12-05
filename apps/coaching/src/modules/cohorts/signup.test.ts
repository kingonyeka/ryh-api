import { randomUUID } from 'node:crypto';
import request from 'supertest';
import {
  DAY,
  HOUR,
  STAFF,
  createCohort,
  createTestContext,
  enrol,
  envelope,
  migrate,
  outboxOf,
  reset,
} from '../../test/helpers';

const ctx = createTestContext();
const NOW = new Date('2027-01-04T15:00:00Z');
const FIRST_CLASS = new Date('2027-01-13T00:00:00Z'); // Tue 12 Jan, 7:00 PM ET

beforeAll(() => migrate(ctx.database));
beforeEach(async () => {
  await reset(ctx);
  ctx.clock.set(NOW);
});
afterAll(() => ctx.database.close());

const auth = (userId: string) => ({ authorization: `Bearer ${ctx.tokenFor(userId)}` });

describe('landing page and start dates', () => {
  it('shows the program, its 12 weeks and the "no cohort open" state', async () => {
    const res = await request(ctx.app).get('/v1/coaching/program').expect(200);
    expect(res.body.program).toMatchObject({
      slug: '12-week-reset',
      title: '12-Week Metabolic Reset',
      maxPeople: 15,
      coach: { name: 'Dr. Dieter' },
    });
    expect(res.body.weeks).toHaveLength(12);
    expect(res.body.weeks[0].title).toBe('Why weight settles in the middle');
    expect(res.body.nextCohort).toBeNull();
    expect(res.body.nextSignupsOpenAt).toBeNull();
  });

  it('lists open cohorts with their schedule and places left', async () => {
    await createCohort(ctx, {
      firstClassAt: FIRST_CLASS,
      welcomeCallAt: new Date('2027-01-09T16:00:00Z'),
    });
    await createCohort(ctx, { firstClassAt: new Date('2027-04-07T23:00:00Z'), status: 'draft' });
    const res = await request(ctx.app).get('/v1/coaching/cohorts').expect(200);
    expect(res.body.cohorts).toHaveLength(1);
    expect(res.body.cohorts[0]).toMatchObject({
      name: 'January cohort',
      season: 'winter',
      schedule: 'Tuesdays · 7:00 PM ET',
      classCount: 12,
      capacity: 15,
      placesLeft: 15,
      signupsOpen: true,
    });
    expect(res.body.cohorts[0].welcomeCallAt).toBe('2027-01-09T16:00:00.000Z');
  });

  it('keeps class times at 7:00 PM local across the March clock change', async () => {
    const cohort = await createCohort(ctx, { firstClassAt: FIRST_CLASS });
    const times = cohort.sessions.map((s) => new Date(s.startsAt).toISOString());
    expect(times[0]).toBe('2027-01-13T00:00:00.000Z');
    // Week 10 (16 Mar) is after the US clocks change on 14 Mar: 7 PM EDT = 23:00 UTC.
    expect(times[9]).toBe('2027-03-16T23:00:00.000Z');
  });

  it('says when the next cohort opens when none is open', async () => {
    await createCohort(ctx, {
      firstClassAt: new Date('2027-04-07T23:00:00Z'),
      status: 'draft',
      signupsOpenAt: new Date('2027-02-01T14:00:00Z'),
    });
    const res = await request(ctx.app).get('/v1/coaching/program').expect(200);
    expect(res.body.nextCohort).toBeNull();
    expect(res.body.nextSignupsOpenAt).toBe('2027-02-01T14:00:00.000Z');
  });
});

describe('holding a place and paying', () => {
  it('holds a place for 15 minutes and gives checkout what it needs', async () => {
    const cohort = await createCohort(ctx, { firstClassAt: FIRST_CLASS });
    const userId = randomUUID();
    const res = await request(ctx.app)
      .post(`/v1/coaching/cohorts/${cohort.id}/holds`)
      .set(auth(userId))
      .send({ displayName: 'Tolu Adebayo' })
      .expect(201);
    expect(res.body.checkout).toEqual({
      productSlug: '12-week-reset',
      metadata: { coachingHoldId: res.body.holdId, cohortId: cohort.id },
    });
    expect(new Date(res.body.expiresAt).getTime() - NOW.getTime()).toBe(15 * 60_000);

    const list = await request(ctx.app).get('/v1/coaching/cohorts').expect(200);
    expect(list.body.cohorts[0].placesLeft).toBe(14);

    const me = await request(ctx.app).get('/v1/coaching/me').set(auth(userId)).expect(200);
    expect(me.body.hold).toMatchObject({ holdId: res.body.holdId, cohortId: cohort.id });

    // Holding again replaces the first hold (still one place).
    await request(ctx.app)
      .post(`/v1/coaching/cohorts/${cohort.id}/holds`)
      .set(auth(userId))
      .expect(201);
    const again = await request(ctx.app).get('/v1/coaching/cohorts').expect(200);
    expect(again.body.cohorts[0].placesLeft).toBe(14);
  });

  it('frees the place on "Back" and when the hold runs out', async () => {
    const cohort = await createCohort(ctx, { firstClassAt: FIRST_CLASS, capacity: 1 });
    const a = randomUUID();
    const hold = await request(ctx.app)
      .post(`/v1/coaching/cohorts/${cohort.id}/holds`)
      .set(auth(a))
      .expect(201);
    const b = randomUUID();
    const full = await request(ctx.app)
      .post(`/v1/coaching/cohorts/${cohort.id}/holds`)
      .set(auth(b))
      .expect(409);
    expect(full.body.code).toBe('cohort_full');

    await request(ctx.app)
      .delete(`/v1/coaching/holds/${hold.body.holdId}`)
      .set(auth(a))
      .expect(204);
    const bHold = await request(ctx.app)
      .post(`/v1/coaching/cohorts/${cohort.id}/holds`)
      .set(auth(b))
      .expect(201);
    expect(bHold.body.cohortId).toBe(cohort.id);

    ctx.clock.advance(16 * 60_000);
    await request(ctx.app).post(`/v1/coaching/cohorts/${cohort.id}/holds`).set(auth(a)).expect(201);
  });

  it("can't release someone else's hold", async () => {
    const cohort = await createCohort(ctx, { firstClassAt: FIRST_CLASS });
    const hold = await ctx.services.cohorts.hold(cohort.id, randomUUID(), null);
    await request(ctx.app)
      .delete(`/v1/coaching/holds/${hold.holdId}`)
      .set(auth(randomUUID()))
      .expect(404);
  });

  it('turns a paid order into a place and says so', async () => {
    const cohort = await createCohort(ctx, { firstClassAt: FIRST_CLASS });
    const { userId, enrolmentId } = await enrol(ctx, cohort.id);
    const [confirmed] = await outboxOf(ctx, 'coaching.enrolment.confirmed.v1');
    expect(confirmed).toMatchObject({
      enrolmentId,
      userId,
      cohortId: cohort.id,
      cohortName: 'January cohort',
    });

    const me = await request(ctx.app).get('/v1/coaching/me').set(auth(userId)).expect(200);
    expect(me.body.enrolments[0]).toMatchObject({
      id: enrolmentId,
      status: 'active',
      state: 'upcoming',
    });
    expect(me.body.hold).toBeNull();

    const again = await request(ctx.app)
      .post(`/v1/coaching/cohorts/${cohort.id}/holds`)
      .set(auth(userId))
      .expect(409);
    expect(again.body.code).toBe('already_enrolled');
  });

  it('ignores the same order twice, and orders with no coaching line', async () => {
    const cohort = await createCohort(ctx, { firstClassAt: FIRST_CLASS });
    const userId = randomUUID();
    const hold = await ctx.services.cohorts.hold(cohort.id, userId, null);
    const event = envelope('commerce.order.confirmed.v1', {
      orderId: randomUUID(),
      userId,
      email: 'a@example.com',
      guest: null,
      paymentPlan: 'installments',
      lines: [{ kind: 'program', refId: '12-week-reset', metadata: hold.checkout.metadata }],
    });
    expect(await ctx.services.events.handle(event)).toBe('handled');
    expect(await ctx.services.events.handle(event)).toBe('duplicate');
    const other = envelope('commerce.order.confirmed.v1', {
      orderId: randomUUID(),
      userId,
      email: 'a@example.com',
      guest: null,
      paymentPlan: 'full',
      lines: [{ kind: 'video', refId: 'x', metadata: {} }],
    });
    await ctx.services.events.handle(other);
    expect(await outboxOf(ctx, 'coaching.enrolment.confirmed.v1')).toHaveLength(1);
    expect(await ctx.services.events.handle(envelope('something.else.v1', {}))).toBe('ignored');
  });

  it('places a member who paid after their hold ran out if a place is still free', async () => {
    const cohort = await createCohort(ctx, { firstClassAt: FIRST_CLASS });
    const { hold } = { hold: await ctx.services.cohorts.hold(cohort.id, randomUUID(), null) };
    ctx.clock.advance(HOUR);
    const userId = randomUUID();
    await ctx.services.events.handle(
      envelope('commerce.order.confirmed.v1', {
        orderId: randomUUID(),
        userId,
        email: 'late@example.com',
        guest: null,
        paymentPlan: 'full',
        lines: [
          { kind: 'program', refId: '12-week-reset', metadata: { ...hold.checkout.metadata } },
        ],
      }),
    );
    expect((await ctx.services.cohorts.detail(cohort.id)).members).toBe(1);
  });

  it('pauses on a missed instalment, resumes when paid, ends on refund', async () => {
    const cohort = await createCohort(ctx, { firstClassAt: FIRST_CLASS });
    const userId = randomUUID();
    const hold = await ctx.services.cohorts.hold(cohort.id, userId, 'Ada');
    const orderId = randomUUID();
    const order = {
      orderId,
      userId,
      email: 'ada@example.com',
      guest: null,
      paymentPlan: 'installments',
      lines: [{ kind: 'program', refId: '12-week-reset', metadata: hold.checkout.metadata }],
    };
    await ctx.services.events.handle(envelope('commerce.order.confirmed.v1', order));
    const enrolmentId = (await ctx.services.overview.me(userId)).enrolments[0]!.id;

    await ctx.services.events.handle(envelope('commerce.installment.overdue.v1', order));
    // The dashboard still opens (with the "paused" banner); the course itself is locked.
    const dash = await request(ctx.app)
      .get(`/v1/coaching/enrolments/${enrolmentId}`)
      .set(auth(userId))
      .expect(200);
    expect(dash.body.status).toBe('paused');
    const paused = await request(ctx.app)
      .get(`/v1/coaching/enrolments/${enrolmentId}/assignments/1`)
      .set(auth(userId))
      .expect(403);
    expect(paused.body.code).toBe('enrolment_paused');
    expect(await outboxOf(ctx, 'coaching.enrolment.paused.v1')).toHaveLength(1);

    await ctx.services.events.handle(envelope('commerce.order.reinstated.v1', order));
    await request(ctx.app)
      .get(`/v1/coaching/enrolments/${enrolmentId}`)
      .set(auth(userId))
      .expect(200);
    expect(await outboxOf(ctx, 'coaching.enrolment.resumed.v1')).toHaveLength(1);

    await ctx.services.events.handle(envelope('commerce.order.refunded.v1', order));
    await request(ctx.app)
      .get(`/v1/coaching/enrolments/${enrolmentId}`)
      .set(auth(userId))
      .expect(404);
    expect(await outboxOf(ctx, 'coaching.enrolment.cancelled.v1')).toHaveLength(1);
    const after = await ctx.services.cohorts.detail(cohort.id);
    expect(after.placesLeft).toBe(15);
  });

  it("links a guest's place (a checkout link with only the cohort) to their new account", async () => {
    const cohort = await createCohort(ctx, { firstClassAt: FIRST_CLASS });
    const orderId = randomUUID();
    await ctx.services.events.handle(
      envelope('commerce.order.confirmed.v1', {
        orderId,
        userId: null,
        email: 'guest@example.com',
        guest: { fullName: 'Grace Guest', phone: null },
        paymentPlan: 'full',
        lines: [{ kind: 'program', refId: '12-week-reset', metadata: { cohortId: cohort.id } }],
      }),
    );
    const userId = randomUUID();
    await ctx.services.events.handle(
      envelope('identity.guest.provisioned.v1', {
        userId,
        fullName: 'Grace Guest',
        email: 'guest@example.com',
        orderId,
      }),
    );
    const me = await ctx.services.overview.me(userId);
    expect(me.enrolments).toHaveLength(1);
    const [confirmed] = await outboxOf(ctx, 'coaching.enrolment.confirmed.v1');
    expect(confirmed).toMatchObject({
      userId: null,
      email: 'guest@example.com',
      fullName: 'Grace Guest',
    });
  });
});

describe('sign-up rules', () => {
  it('lets the waitlist choose first for 48 hours', async () => {
    const cohort = await createCohort(ctx, {
      firstClassAt: FIRST_CLASS,
      signupsOpenAt: new Date(NOW.getTime() - HOUR),
    });
    const waiting = randomUUID();
    const other = randomUUID();
    // Joined the list before sign-ups opened.
    ctx.clock.set(new Date(NOW.getTime() - DAY));
    await ctx.services.waitlist.join(waiting, 'w@example.com');
    ctx.clock.set(NOW);

    const blocked = await request(ctx.app)
      .post(`/v1/coaching/cohorts/${cohort.id}/holds`)
      .set(auth(other))
      .expect(409);
    expect(blocked.body.code).toBe('waitlist_priority');
    expect(blocked.body.opensToEveryoneAt).toBeDefined();
    await request(ctx.app)
      .post(`/v1/coaching/cohorts/${cohort.id}/holds`)
      .set(auth(waiting))
      .expect(201);

    ctx.clock.advance(48 * HOUR);
    await request(ctx.app)
      .post(`/v1/coaching/cohorts/${cohort.id}/holds`)
      .set(auth(other))
      .expect(201);
  });

  it('refuses sign-ups before they open, once the cohort started, or when closed', async () => {
    const later = await createCohort(ctx, {
      firstClassAt: FIRST_CLASS,
      signupsOpenAt: new Date(NOW.getTime() + DAY),
    });
    const res = await request(ctx.app)
      .post(`/v1/coaching/cohorts/${later.id}/holds`)
      .set(auth(randomUUID()))
      .expect(409);
    expect(res.body.code).toBe('signups_not_open');

    const started = await createCohort(ctx, { firstClassAt: new Date(NOW.getTime() - DAY) });
    const s = await request(ctx.app)
      .post(`/v1/coaching/cohorts/${started.id}/holds`)
      .set(auth(randomUUID()))
      .expect(409);
    expect(s.body.code).toBe('signups_closed');

    const draft = await createCohort(ctx, { firstClassAt: FIRST_CLASS, status: 'draft' });
    await request(ctx.app)
      .post(`/v1/coaching/cohorts/${draft.id}/holds`)
      .set(auth(randomUUID()))
      .expect(409);
    await request(ctx.app)
      .post(`/v1/coaching/cohorts/${randomUUID()}/holds`)
      .set(auth(randomUUID()))
      .expect(404);
  });

  it('needs a member token', async () => {
    const cohort = await createCohort(ctx, { firstClassAt: FIRST_CLASS });
    await request(ctx.app).post(`/v1/coaching/cohorts/${cohort.id}/holds`).expect(401);
    await request(ctx.app)
      .post(`/v1/coaching/cohorts/${cohort.id}/holds`)
      .set({ authorization: `Bearer ${ctx.staffToken(STAFF)}` })
      .expect(403);
  });
});
