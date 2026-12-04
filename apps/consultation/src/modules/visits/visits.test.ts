import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { eq, inArray } from 'drizzle-orm';
import { bookings, clinicians, outboxMessages, type Booking } from '../../db/schema';
import { ConsultationEvents } from '../../shared/events';
import { createTestContext, migrate } from '../../test/helpers';
import type { FakeRooms } from './video';

const ctx = createTestContext();
const { app, db } = ctx;
const video = ctx.services.video as FakeRooms;
const MIN = 60_000;
const HOUR = 60 * MIN;
const created: string[] = [];

beforeAll(async () => {
  await migrate(ctx.database);
  // A free calendar (as the booking tests do).
  await db.delete(bookings);
});
afterEach(async () => {
  // Free the times used, so the next test can use them again.
  if (created.length) {
    await db.update(bookings).set({ status: 'cancelled' }).where(inArray(bookings.id, created));
    created.length = 0;
  }
});
afterAll(() => ctx.database.close());

/** A paid visit straight in the database, `minutes` from now (the booking flow is tested elsewhere). */
async function paidVisit(
  at: number | string,
  who = ctx.member(),
  extra: Partial<Booking> = {},
): Promise<{ row: Booking; who: ReturnType<typeof ctx.member> }> {
  const clinician = await db.query.clinicians.findFirst({
    where: eq(clinicians.displayName, 'Dr. Dieter'),
  });
  const startsAt =
    typeof at === 'string'
      ? new Date(at)
      : new Date(Math.floor((Date.now() + at * MIN) / MIN) * MIN);
  const [row] = await db
    .insert(bookings)
    .values({
      reference: `BK-T${randomUUID().slice(0, 5).toUpperCase()}`,
      userId: who.id,
      clinicianId: clinician!.id,
      visitType: 'fit',
      startsAt,
      endsAt: new Date(startsAt.getTime() + 30 * MIN),
      timeZone: 'Africa/Lagos',
      fullName: who.name,
      email: who.email,
      phone: '+2348031234567',
      status: 'confirmed',
      visitState: 'scheduled',
      orderId: randomUUID(),
      confirmedAt: new Date(),
      ...extra,
    })
    .returning();
  created.push(row!.id);
  return { row: row!, who };
}

const events = async (type: string, bookingId: string) =>
  (await db.select().from(outboxMessages).where(eq(outboxMessages.type, type))).filter(
    (m) => (m.payload as { bookingId: string }).bookingId === bookingId,
  );

/** A free working time at least `afterHours` from now (from the real calendar). */
async function freeSlot(afterHours = 0, n = 1) {
  const res = await request(app)
    .get('/v1/consultations/availability')
    .query({ visitType: 'fit', days: 14 });
  const free = (res.body.days as { slots: { startsAt: string; available: boolean }[] }[])
    .flatMap((d) => d.slots)
    .filter((s) => s.available && new Date(s.startsAt).getTime() > Date.now() + afterHours * HOUR)
    .map((s) => s.startsAt);
  return free[n - 1]!;
}

const doctor = () => ctx.staff(['consultations:read', 'visits:conduct']);

describe('the waiting room and the call', () => {
  it('check in, wait, get admitted, join; Dr. Dieter joins as owner and ends it', async () => {
    const { row, who } = await paidVisit(30);
    const visit = `/v1/bookings/${row.id}/visit`;

    const early = await request(app).post(`${visit}/check-in`).set(who.headers);
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('too_early');
    await db
      .update(bookings)
      .set({ startsAt: new Date(Date.now() + 5 * MIN), endsAt: new Date(Date.now() + 35 * MIN) })
      .where(eq(bookings.id, row.id));

    const before = await request(app).get(visit).set(who.headers);
    expect(before.body).toMatchObject({ state: 'scheduled', canCheckIn: true, admitted: false });
    const waiting = await request(app).post(`${visit}/check-in`).set(who.headers);
    expect(waiting.body).toMatchObject({
      state: 'waiting',
      checkedInAt: expect.any(String),
      clinician: { name: 'Dr. Dieter', inRoom: false, runningLateMinutes: null },
    });
    expect((await request(app).post(`${visit}/join`).set(who.headers)).body.code).toBe(
      'not_admitted',
    );
    // Someone else can't see it.
    expect((await request(app).get(visit).set(ctx.member().headers)).status).toBe(404);

    // Dr. Dieter's day shows them waiting.
    const dr = doctor();
    const day = await request(app).get('/v1/admin/visits').set(dr.headers);
    expect(day.body.visits).toContainEqual(
      expect.objectContaining({ id: row.id, state: 'waiting', waitingMinutes: 0 }),
    );
    const late = await request(app)
      .post(`/v1/admin/visits/${row.id}/running-late`)
      .set(dr.headers)
      .send({ minutes: 10 });
    expect(late.body.visit.runningLateMinutes).toBe(10);
    expect(await events(ConsultationEvents.visitRunningLate, row.id)).toHaveLength(1);

    const owner = await request(app).post(`/v1/admin/visits/${row.id}/join`).set(dr.headers);
    expect(owner.body).toMatchObject({
      provider: 'fake',
      roomUrl: expect.stringContaining('/v1/consultations/dev-room/ryh-'),
      token: expect.stringMatching(/^fake\.owner\./),
    });
    expect((await request(app).get(owner.body.roomUrl.replace(/^.*(\/v1)/, '$1'))).status).toBe(
      200,
    );
    const admitted = await request(app).post(`/v1/admin/visits/${row.id}/admit`).set(dr.headers);
    expect(admitted.body.visit).toMatchObject({ state: 'admitted', runningLateMinutes: null });
    expect(await events(ConsultationEvents.visitAdmitted, row.id)).toHaveLength(1);

    expect((await request(app).get(visit).set(who.headers)).body).toMatchObject({
      admitted: true,
      clinician: { inRoom: true },
    });
    const joined = await request(app).post(`${visit}/join`).set(who.headers);
    expect(joined.body).toMatchObject({
      roomUrl: owner.body.roomUrl,
      token: expect.stringMatching(/^fake\.member\./),
    });
    expect(video.tokens.at(-1)).toMatchObject({ owner: false, userId: who.id });
    expect(
      (await request(app).get(`/v1/bookings/${row.id}`).set(who.headers)).body.visit,
    ).toMatchObject({
      state: 'in_progress',
      canCancel: false,
    });

    const done = await request(app).post(`/v1/admin/visits/${row.id}/complete`).set(dr.headers);
    expect(done.body.visitDetail.endedAt).toEqual(expect.any(String));
    expect(await events(ConsultationEvents.visitCompleted, row.id)).toHaveLength(1);
    expect((await request(app).post(`${visit}/join`).set(who.headers)).body.code).toBe(
      'visit_over',
    );
    expect((await request(app).post(`${visit}/check-in`).set(who.headers)).body.code).toBe(
      'visit_over',
    );
  });

  it('staff rules: permissions, admit only when waiting, no-show only after the start', async () => {
    const { row } = await paidVisit(60);
    const reader = ctx.staff(['consultations:read']);
    expect(
      (await request(app).post(`/v1/admin/visits/${row.id}/admit`).set(reader.headers)).status,
    ).toBe(403);
    const dr = doctor();
    expect(
      (await request(app).post(`/v1/admin/visits/${row.id}/admit`).set(dr.headers)).body.code,
    ).toBe('member_not_waiting');
    expect(
      (await request(app).post(`/v1/admin/visits/${row.id}/no-show`).set(dr.headers)).body.code,
    ).toBe('visit_not_started');
    expect(
      (await request(app).post(`/v1/admin/visits/${row.id}/complete`).set(dr.headers)).body.code,
    ).toBe('visit_not_started');
    expect(
      (
        await request(app)
          .post(`/v1/admin/visits/${row.id}/running-late`)
          .set(dr.headers)
          .send({ minutes: 2 })
      ).status,
    ).toBe(400);
    // The member asked as staff gets pointed at the admin side.
    expect((await request(app).get(`/v1/bookings/${row.id}/visit`).set(dr.headers)).status).toBe(
      403,
    );

    await db
      .update(bookings)
      .set({ startsAt: new Date(Date.now() - 5 * MIN), endsAt: new Date(Date.now() + 25 * MIN) })
      .where(eq(bookings.id, row.id));
    const noShow = await request(app).post(`/v1/admin/visits/${row.id}/no-show`).set(dr.headers);
    expect(noShow.body.visit.state).toBe('no_show');
    expect(await events(ConsultationEvents.visitNoShow, row.id)).toHaveLength(1);
    expect(
      (await request(app).post(`/v1/admin/visits/${row.id}/join`).set(dr.headers)).body.code,
    ).toBe('visit_over');
  });

  it('a held booking has no visit', async () => {
    const { row, who } = await paidVisit(90, undefined, { status: 'held', visitState: null });
    expect(
      (await request(app).get(`/v1/bookings/${row.id}/visit`).set(who.headers)).body.code,
    ).toBe('visit_not_booked');
  });
});

describe('reschedule and cancel', () => {
  it('members move a visit until 24 hours before, twice; staff can always', async () => {
    const { row, who } = await paidVisit(await freeSlot(30));
    const view = await request(app).get(`/v1/bookings/${row.id}`).set(who.headers);
    expect(view.body.visit).toMatchObject({
      state: 'scheduled',
      canReschedule: true,
      canCancel: true,
      rescheduleCount: 0,
    });

    const move = (id: string, startsAt: string, headers = who.headers) =>
      request(app).post(`/v1/bookings/${id}/reschedule`).set(headers).send({ startsAt });
    expect((await move(row.id, row.startsAt.toISOString())).body.code).toBe('same_time');
    const second = await freeSlot(30);
    const moved = await move(row.id, second);
    expect(moved.body).toMatchObject({ startsAt: second, visit: { rescheduleCount: 1 } });
    const [event] = await events(ConsultationEvents.bookingRescheduled, row.id);
    expect(event!.payload).toMatchObject({
      previousStartsAt: row.startsAt.toISOString(),
      rescheduledBy: 'member',
      sequence: 1,
    });
    expect((await move(row.id, await freeSlot(30))).body.visit.rescheduleCount).toBe(2);
    expect((await move(row.id, await freeSlot(30))).body.code).toBe('reschedule_limit');

    // Someone else's time.
    const { row: other } = await paidVisit(await freeSlot(30));
    const manager = ctx.staff(['consultations:manage']);
    const clash = await request(app)
      .post(`/v1/admin/bookings/${row.id}/reschedule`)
      .set(manager.headers)
      .send({ startsAt: other.startsAt.toISOString() });
    expect(clash.status).toBe(409);
    expect(clash.body.code).toBe('slot_taken');
    const staffMove = await request(app)
      .post(`/v1/admin/bookings/${row.id}/reschedule`)
      .set(manager.headers)
      .send({ startsAt: await freeSlot(30), reason: 'Dr. Dieter is away' });
    expect(staffMove.body.visit.rescheduleCount).toBe(3);
  });

  it('inside 24 hours: no moving or refund for members', async () => {
    const { row, who } = await paidVisit(10 * 60);
    expect(
      (await request(app).get(`/v1/bookings/${row.id}`).set(who.headers)).body.visit,
    ).toMatchObject({
      canReschedule: false,
      canCancel: false,
    });
    const move = await request(app)
      .post(`/v1/bookings/${row.id}/reschedule`)
      .set(who.headers)
      .send({ startsAt: await freeSlot(30) });
    expect(move.body).toMatchObject({ code: 'too_late_to_change', changeBy: expect.any(String) });
    const cancel = await request(app)
      .post(`/v1/bookings/${row.id}/cancel`)
      .set(who.headers)
      .send({});
    expect(cancel.body.code).toBe('too_late_to_change');

    // Staff: cancel without refund needs only consultations:manage; with refund, orders:refund.
    const manager = ctx.staff(['consultations:manage']);
    const withRefund = await request(app)
      .post(`/v1/admin/bookings/${row.id}/cancel`)
      .set(manager.headers)
      .send({ reason: 'Member is unwell', refund: true });
    expect(withRefund.status).toBe(403);
    const cancelled = await request(app)
      .post(`/v1/admin/bookings/${row.id}/cancel`)
      .set(ctx.staff(['consultations:manage', 'orders:refund']).headers)
      .send({ reason: 'Member is unwell', refund: true });
    expect(cancelled.body).toMatchObject({ status: 'cancelled', cancelReason: 'Member is unwell' });
    const [event] = await events(ConsultationEvents.bookingCancelled, row.id);
    expect(event!.payload).toMatchObject({ cancelledBy: 'staff', refund: true });
  });

  it('members cancel 24 hours ahead and are refunded (commerce does the refund)', async () => {
    const { row, who } = await paidVisit(3 * 24 * 60);
    const res = await request(app)
      .post(`/v1/bookings/${row.id}/cancel`)
      .set(who.headers)
      .send({ reason: 'Travelling' });
    expect(res.body).toMatchObject({ status: 'cancelled', visit: null });
    const [event] = await events(ConsultationEvents.bookingCancelled, row.id);
    expect(event!.payload).toMatchObject({
      reason: 'member_cancelled',
      note: 'Travelling',
      refund: true,
      orderId: row.orderId,
    });
    expect(
      (await request(app).post(`/v1/bookings/${row.id}/cancel`).set(who.headers).send({})).body
        .code,
    ).toBe('visit_not_booked');
  });
});

describe('background jobs', () => {
  it('reminds the day before and an hour before, once', async () => {
    const { row: tomorrow } = await paidVisit(20 * 60);
    const { row: soon } = await paidVisit(40);
    await ctx.services.visits.sendReminders();
    await ctx.services.visits.sendReminders();
    const day = await events(ConsultationEvents.visitReminder, tomorrow.id);
    const hour = await events(ConsultationEvents.visitReminder, soon.id);
    expect(day.map((e) => (e.payload as { when: string }).when)).toEqual(['day']);
    expect(hour.map((e) => (e.payload as { when: string }).when)).toEqual(['hour']);
  });

  it('closes visits that ran out: no-show, missed, completed', async () => {
    const { row: noShow } = await paidVisit(-3 * 24 * 60);
    const { row: missed } = await paidVisit(-4 * 24 * 60, undefined, {
      visitState: 'waiting',
      checkedInAt: new Date(),
    });
    const { row: talked } = await paidVisit(-5 * 24 * 60, undefined, {
      visitState: 'in_progress',
      roomName: 'ryh-old',
    });
    expect(await ctx.services.visits.closeOld()).toBeGreaterThanOrEqual(3);
    const states = await db
      .select({ id: bookings.id, state: bookings.visitState })
      .from(bookings)
      .where(inArray(bookings.id, [noShow.id, missed.id, talked.id]));
    expect(Object.fromEntries(states.map((s) => [s.id, s.state]))).toEqual({
      [noShow.id]: 'no_show',
      [missed.id]: 'missed',
      [talked.id]: 'completed',
    });
    expect(await events(ConsultationEvents.visitMissed, missed.id)).toHaveLength(1);
    expect(await ctx.services.jobs.runOnce()).toMatchObject({ reminders: expect.any(Number) });
  });
});

describe('calendar subscription', () => {
  it('a secret feed with the member’s visits; a new link retires the old one', async () => {
    const who = ctx.member();
    const { row } = await paidVisit(7 * 24 * 60, who);
    await paidVisit(8 * 24 * 60, who, { status: 'cancelled', cancelledAt: new Date() });
    const first = await request(app).post('/v1/bookings/calendar-feed').set(who.headers);
    expect(first.status).toBe(201);
    expect(first.body.webcalUrl).toMatch(
      /^webcal:\/\/localhost:8000\/v1\/calendar\/[\w-]{32}\.ics$/,
    );
    const path = new URL(first.body.url).pathname;
    const feed = await request(app).get(path);
    expect(feed.headers['content-type']).toMatch(/text\/calendar/);
    expect(feed.text).toContain(`UID:${row.id}@reclaimyourhealth`);
    expect(feed.text).toContain('SUMMARY:Fit Consultation with Dr. Dieter');
    expect(feed.text).toContain('STATUS:CANCELLED');

    const second = await request(app).post('/v1/bookings/calendar-feed').set(who.headers);
    expect((await request(app).get(path)).status).toBe(404);
    expect((await request(app).get(new URL(second.body.url).pathname)).status).toBe(200);
    expect((await request(app).get('/v1/calendar/nope.ics')).status).toBe(400);
    expect((await request(app).post('/v1/bookings/calendar-feed')).status).toBe(401);
  });
});
