import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { and, eq, sql } from 'drizzle-orm';
import { assessments, bookings, outboxMessages, timeOff } from '../../db/schema';
import { ConsultationEvents } from '../../shared/events';
import { zonedParts } from '../../shared/time';
import { answerAll, createTestContext, migrate, startGuest } from '../../test/helpers';

const ctx = createTestContext();
const { app, db } = ctx;

beforeAll(async () => {
  await migrate(ctx.database);
  // Each test run starts from a free calendar.
  await db.delete(bookings);
  await db.delete(timeOff);
});
afterAll(() => ctx.database.close());

/** Free slots for a visit type over the next two weeks (New York time). */
async function freeSlots(visitType = 'fit', timeZone = 'America/New_York') {
  const res = await request(app)
    .get('/v1/consultations/availability')
    .query({ visitType, days: 14, timeZone });
  expect(res.status).toBe(200);
  return (res.body.days as { slots: { startsAt: string; available: boolean }[] }[])
    .flatMap((d) => d.slots)
    .filter((s) => s.available)
    .map((s) => s.startsAt);
}

const details = { fullName: 'Tolu Adebayo', email: 'Tolu@Example.com', phone: '+1 (555) 014-2290' };

async function guestHold(startsAt: string, extra: Record<string, unknown> = {}) {
  const res = await request(app)
    .post('/v1/bookings')
    .send({ visitType: 'fit', startsAt, timeZone: 'America/New_York', ...extra });
  return res;
}

const orderEvent = (booking: { id: string }, overrides: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  type: 'commerce.order.confirmed.v1',
  source: 'commerce',
  occurredAt: new Date().toISOString(),
  payload: {
    orderId: randomUUID(),
    reference: 'ORD-TEST1234',
    userId: null,
    email: 'tolu@example.com',
    guest: { fullName: 'Tolu Adebayo', phone: '+15550142290' },
    total: 14900,
    currency: 'USD',
    lines: [
      {
        kind: 'consultation',
        refId: 'fit-consultation',
        name: 'Fit',
        metadata: { bookingId: booking.id },
      },
    ],
    ...overrides,
  },
});

describe('what can be booked', () => {
  it('lists the visit types', async () => {
    const res = await request(app).get('/v1/consultations/types');
    expect(res.body.types).toEqual([
      expect.objectContaining({ key: 'fit', minutes: 30, productSlug: 'fit-consultation' }),
      expect.objectContaining({
        key: 'strategy',
        minutes: 75,
        productSlug: 'strategy-consultation',
      }),
    ]);
  });

  it("shows Dr. Dieter's week: Thursdays and Sundays closed, times on the half hour", async () => {
    const res = await request(app)
      .get('/v1/consultations/availability')
      .query({ visitType: 'fit', days: 7, timeZone: 'America/New_York' });
    expect(res.body).toMatchObject({
      visitType: { key: 'fit', minutes: 30 },
      clinician: { name: 'Dr. Dieter' },
      timeZone: 'America/New_York',
    });
    expect(res.body.days).toHaveLength(7);
    for (const day of res.body.days as {
      weekday: string;
      closed: boolean;
      slots: { label: string; startsAt: string }[];
    }[]) {
      if (day.weekday === 'Thu' || day.weekday === 'Sun') expect(day.closed).toBe(true);
      for (const slot of day.slots) {
        expect(slot.label).toMatch(/^(9|10|11|1|2|3|4):(00|30) (AM|PM)$/);
        // Never sooner than 2 hours from now.
        expect(new Date(slot.startsAt).getTime()).toBeGreaterThan(Date.now() + 2 * 3600_000 - 1000);
      }
    }
    expect(res.body.nextAvailable).toEqual(expect.any(String));
  });

  it('shows the same times in Lagos, on Lagos dates', async () => {
    const ny = await freeSlots('fit', 'America/New_York');
    const lagos = await freeSlots('fit', 'Africa/Lagos');
    expect(lagos.slice(0, 5)).toEqual(ny.slice(0, 5));
    const res = await request(app)
      .get('/v1/consultations/availability')
      .query({ visitType: 'fit', days: 3, timeZone: 'Africa/Lagos' });
    const first = (
      res.body.days as { date: string; slots: { startsAt: string; label: string }[] }[]
    ).find((d) => d.slots.length)!;
    expect(zonedParts(new Date(first.slots[0]!.startsAt), 'Africa/Lagos').date).toBe(first.date);
    expect(first.slots[0]!.label).toMatch(/(PM|AM)$/);
  });

  it('75-minute visits fit inside a block', async () => {
    const slots = await freeSlots('strategy');
    for (const s of slots) {
      const { hour, minute } = zonedParts(new Date(s), 'America/New_York');
      const start = hour * 60 + minute;
      expect(start + 75 <= 720 || (start >= 780 && start + 75 <= 1020)).toBe(true);
    }
  });

  it('refuses unknown types and zones', async () => {
    expect(
      (await request(app).get('/v1/consultations/availability').query({ visitType: 'x' })).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .get('/v1/consultations/availability')
          .query({ visitType: 'fit', timeZone: 'Mars/Base' })
      ).status,
    ).toBe(400);
  });
});

describe('a guest books a Fit Consultation', () => {
  it('hold → details → checkout item → paid → confirmed; then linked to the new account', async () => {
    const guestAssessment = await startGuest(app);
    await answerAll(app, guestAssessment.id, guestAssessment.headers);

    const [slot] = await freeSlots();
    const held = await guestHold(slot!, { assessmentId: guestAssessment.id });
    // Someone else's assessment can't be attached.
    expect(held.status).toBe(404);
    const ok = await request(app).post('/v1/bookings').set(guestAssessment.headers).send({
      visitType: 'fit',
      startsAt: slot,
      timeZone: 'Africa/Lagos',
      assessmentId: guestAssessment.id,
    });
    expect(ok.status).toBe(201);
    expect(ok.body.guestToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(ok.body.booking).toMatchObject({
      status: 'held',
      reference: expect.stringMatching(/^BK-[A-Z2-9]{6}$/),
      visitType: { key: 'fit', minutes: 30 },
      timeZone: 'Africa/Lagos',
      hold: { secondsLeft: expect.any(Number) },
      detailsComplete: false,
      checkout: null,
    });
    expect(ok.body.booking.local.zone).toMatch(/GMT\+1|WAT/);
    const booking = ok.body.booking as { id: string };
    const headers = { 'x-booking-token': ok.body.guestToken as string };

    // The time is gone for everyone else.
    expect(await freeSlots()).not.toContain(slot);
    const clash = await guestHold(slot!);
    expect(clash.status).toBe(409);
    expect(clash.body).toMatchObject({ code: 'slot_taken', nextAvailable: expect.any(Array) });
    expect(clash.body.nextAvailable[0].startsAt).not.toBe(slot);

    expect((await request(app).get(`/v1/bookings/${booking.id}`)).status).toBe(404);
    const bad = await request(app)
      .put(`/v1/bookings/${booking.id}/details`)
      .set(headers)
      .send({ ...details, phone: '555' });
    expect(bad.status).toBe(400);
    const withDetails = await request(app)
      .put(`/v1/bookings/${booking.id}/details`)
      .set(headers)
      .send(details);
    expect(withDetails.body).toMatchObject({
      details: { fullName: 'Tolu Adebayo', email: 'tolu@example.com', phone: '+15550142290' },
      detailsComplete: true,
      checkout: {
        productSlug: 'fit-consultation',
        metadata: {
          bookingId: booking.id,
          visitType: 'fit',
          durationMinutes: '30',
          timeZone: 'Africa/Lagos',
        },
        guest: { email: 'tolu@example.com' },
      },
    });

    // Paid (commerce event): confirmed.
    const paid = orderEvent(booking);
    expect(await ctx.services.events.handle(paid)).toBe('handled');
    expect(await ctx.services.events.handle(paid)).toBe('duplicate');
    const confirmed = await request(app).get(`/v1/bookings/${booking.id}`).set(headers);
    expect(confirmed.body).toMatchObject({
      status: 'confirmed',
      hold: null,
      checkout: null,
      orderId: paid.payload.orderId,
    });
    const [event] = await db
      .select()
      .from(outboxMessages)
      .where(
        and(
          eq(outboxMessages.type, ConsultationEvents.bookingConfirmed),
          sql`${outboxMessages.payload}->>'bookingId' = ${booking.id}`,
        ),
      );
    expect(event!.payload).toMatchObject({
      guest: true,
      email: 'tolu@example.com',
      visitName: 'Metabolic Reset Fit Consultation',
      minutes: 30,
      clinician: 'Dr. Dieter',
      orderReference: 'ORD-TEST1234',
      amount: 14900,
    });
    // Repeating the confirmation changes nothing.
    await ctx.services.bookings.confirmFromOrder(paid.payload);

    // Identity creates the account: booking and assessment move to it.
    const userId = randomUUID();
    await ctx.services.events.handle({
      id: randomUUID(),
      type: 'identity.guest.provisioned.v1',
      source: 'identity',
      occurredAt: new Date().toISOString(),
      payload: { userId, orderId: paid.payload.orderId, email: 'tolu@example.com' },
    });
    const row = await db.query.bookings.findFirst({ where: eq(bookings.id, booking.id) });
    expect(row).toMatchObject({ userId, guestTokenHash: expect.any(String) });
    // The "You're booked" page can still read it with the guest token.
    const stillThere = await request(app).get(`/v1/bookings/${booking.id}`).set(headers);
    expect(stillThere.body.status).toBe('confirmed');
    const assessment = await db.query.assessments.findFirst({
      where: eq(assessments.id, guestAssessment.id),
    });
    expect(assessment).toMatchObject({ userId, guestTokenHash: null });

    // Now it's in the member's list.
    const member = ctx.auth.signer.sign({ id: userId, type: 'client', permissions: [] }).token;
    const list = await request(app).get('/v1/bookings').set('authorization', `Bearer ${member}`);
    expect(list.body.upcoming.map((b: { id: string }) => b.id)).toEqual([booking.id]);

    // A refund cancels it and frees the time.
    await ctx.services.events.handle({
      ...orderEvent(booking, { orderId: paid.payload.orderId }),
      id: randomUUID(),
      type: 'commerce.order.refunded.v1',
    });
    const refunded = await db.query.bookings.findFirst({ where: eq(bookings.id, booking.id) });
    expect(refunded).toMatchObject({ status: 'cancelled', cancelReason: 'refunded' });
    expect(await freeSlots()).toContain(slot);
  });

  it('change time, release, expiry, and payment after someone else took the time', async () => {
    const slots = await freeSlots();
    const first = await guestHold(slots[0]!);
    const headers = { 'x-booking-token': first.body.guestToken as string };
    const id = first.body.booking.id as string;

    const moved = await request(app)
      .patch(`/v1/bookings/${id}`)
      .set(headers)
      .send({ startsAt: slots[1] });
    expect(moved.body.startsAt).toBe(slots[1]);
    expect(await freeSlots()).toContain(slots[0]);
    const notWorking = await request(app)
      .patch(`/v1/bookings/${id}`)
      .set(headers)
      .send({ startsAt: new Date(new Date(slots[1]!).getTime() + 10 * 60_000).toISOString() });
    expect(notWorking.body.code).toBe('slot_unavailable');
    const tooSoon = await guestHold(new Date(Date.now() + 30 * 60_000).toISOString());
    expect(tooSoon.body.code).toBe('slot_too_soon');

    // The hold runs out: the time is free again, and the job marks it expired.
    await db
      .update(bookings)
      .set({ holdExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(bookings.id, id));
    expect(await freeSlots()).toContain(slots[1]);
    expect((await request(app).get(`/v1/bookings/${id}`).set(headers)).body.status).toBe('expired');
    expect((await ctx.services.jobs.runOnce()).expiredHolds).toBeGreaterThanOrEqual(1);

    // Someone else takes it, then the first guest's payment arrives late: conflict.
    const other = await guestHold(slots[1]!);
    expect(other.status).toBe(201);
    await ctx.services.events.handle(orderEvent({ id }));
    const late = await db.query.bookings.findFirst({ where: eq(bookings.id, id) });
    expect(late).toMatchObject({ status: 'conflict', cancelReason: 'time_taken' });
    const [conflictEvent] = await db
      .select()
      .from(outboxMessages)
      .where(
        and(
          eq(outboxMessages.type, ConsultationEvents.bookingConflict),
          sql`${outboxMessages.payload}->>'bookingId' = ${id}`,
        ),
      );
    expect(conflictEvent).toBeDefined();

    // Releasing ("Back") frees the time at once.
    const otherHeaders = { 'x-booking-token': other.body.guestToken as string };
    const released = await request(app)
      .delete(`/v1/bookings/${other.body.booking.id}/hold`)
      .set(otherHeaders);
    expect(released.body.status).toBe('cancelled');
    expect(
      (
        await request(app)
          .put(`/v1/bookings/${other.body.booking.id}/details`)
          .set(otherHeaders)
          .send(details)
      ).body.code,
    ).toBe('booking_not_held');
  });

  it('a checkout that ends unpaid releases the hold; the wrong product is flagged', async () => {
    const slots = await freeSlots();
    const held = await guestHold(slots[2]!);
    const id = held.body.booking.id as string;
    await ctx.services.events.handle({
      ...orderEvent({ id }),
      type: 'commerce.order.cancelled.v1',
    });
    expect((await db.query.bookings.findFirst({ where: eq(bookings.id, id) }))!.cancelReason).toBe(
      'payment_not_completed',
    );

    const again = await guestHold(slots[2]!);
    const wrong = orderEvent({ id: again.body.booking.id as string });
    wrong.payload.lines[0]!.refId = 'metabolism-masterclass';
    await ctx.services.events.handle(wrong);
    expect(
      (await db.query.bookings.findFirst({
        where: eq(bookings.id, again.body.booking.id as string),
      }))!.cancelReason,
    ).toBe('wrong_product');
    // Events about unknown bookings or other services are ignored safely.
    expect(await ctx.services.events.handle(orderEvent({ id: randomUUID() }))).toBe('handled');
    expect(
      await ctx.services.events.handle({
        ...orderEvent({ id }),
        type: 'commerce.payment.succeeded.v1',
      }),
    ).toBe('ignored');
  });

  it('two clicks on the same time at once: one wins', async () => {
    const slots = await freeSlots();
    const results = await Promise.all([
      guestHold(slots[3]!),
      guestHold(slots[3]!),
      guestHold(slots[3]!),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  });
});

describe('a member books', () => {
  it('details come from the account; a second hold replaces the first', async () => {
    const lee = ctx.member('Lee Owonikoko');
    const slots = await freeSlots('strategy');
    const first = await request(app)
      .post('/v1/bookings')
      .set(lee.headers)
      .send({ visitType: 'strategy', startsAt: slots[0], timeZone: 'Africa/Lagos' });
    expect(first.status).toBe(201);
    expect(first.body.guestToken).toBeUndefined();
    expect(first.body.booking.details).toEqual({
      fullName: 'Lee Owonikoko',
      email: lee.email,
      phone: null,
    });
    const second = await request(app)
      .post('/v1/bookings')
      .set(lee.headers)
      .send({ visitType: 'strategy', startsAt: slots[1], timeZone: 'Africa/Lagos' });
    expect(second.status).toBe(201);
    expect(
      (await request(app).get(`/v1/bookings/${first.body.booking.id}`).set(lee.headers)).body
        .status,
    ).toBe('cancelled');
    await request(app)
      .put(`/v1/bookings/${second.body.booking.id}/details`)
      .set(lee.headers)
      .send({ fullName: 'Lee Owonikoko', email: lee.email, phone: '+2349031106037' });
    await ctx.services.events.handle(
      orderEvent(
        { id: second.body.booking.id },
        {
          userId: lee.id,
          guest: null,
          lines: [
            { refId: 'strategy-consultation', metadata: { bookingId: second.body.booking.id } },
          ],
        },
      ),
    );
    const list = await request(app).get('/v1/bookings').set(lee.headers);
    expect(list.body.upcoming).toEqual([
      expect.objectContaining({
        status: 'confirmed',
        visitType: expect.objectContaining({ key: 'strategy' }),
      }),
    ]);
    const stranger = ctx.member();
    expect(
      (await request(app).get(`/v1/bookings/${second.body.booking.id}`).set(stranger.headers))
        .status,
    ).toBe(404);
    const admin = ctx.staff([]);
    expect((await request(app).post('/v1/bookings').set(admin.headers).send({})).status).toBe(403);
  });
});

describe("Dr. Dieter's schedule (staff)", () => {
  it('reads and replaces the weekly hours, and adds time off', async () => {
    const reader = ctx.staff(['consultations:read']);
    const manager = ctx.staff(['consultations:read', 'clinicians:manage']);
    const schedule = await request(app).get('/v1/admin/schedule').set(reader.headers);
    expect(schedule.body).toMatchObject({ clinician: { timeZone: 'America/New_York' } });
    expect(schedule.body.weekly[2].blocks).toEqual([
      { start: '09:00', end: '12:00' },
      { start: '13:00', end: '17:00' },
    ]);
    expect(schedule.body.weekly[4].blocks).toEqual([]);
    const original = schedule.body.weekly as {
      weekday: number;
      blocks: { start: string; end: string }[];
    }[];

    expect(
      (await request(app).put('/v1/admin/schedule').set(reader.headers).send({ weekly: [] }))
        .status,
    ).toBe(403);
    const overlapping = await request(app)
      .put('/v1/admin/schedule')
      .set(manager.headers)
      .send({
        weekly: [
          {
            weekday: 1,
            blocks: [
              { start: '09:00', end: '12:00' },
              { start: '11:00', end: '13:00' },
            ],
          },
        ],
      });
    expect(overlapping.status).toBe(400);
    const thursdays = await request(app)
      .put('/v1/admin/schedule')
      .set(manager.headers)
      .send({
        weekly: [
          ...original.filter((d) => d.weekday !== 4),
          { weekday: 4, blocks: [{ start: '10:00', end: '11:00' }] },
        ],
      });
    expect(thursdays.body.weekly[4].blocks).toEqual([{ start: '10:00', end: '11:00' }]);

    // Time off over the next two weeks: no free times at all.
    const off = await request(app)
      .post('/v1/admin/schedule/time-off')
      .set(manager.headers)
      .send({
        startsAt: new Date().toISOString(),
        endsAt: new Date(Date.now() + 15 * 86_400_000).toISOString(),
        reason: 'Conference',
      });
    expect(off.status).toBe(201);
    expect(off.body.clashingBookings.length).toBeGreaterThanOrEqual(1);
    expect(await freeSlots()).toEqual([]);
    const reversed = await request(app)
      .post('/v1/admin/schedule/time-off')
      .set(manager.headers)
      .send({
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        endsAt: new Date().toISOString(),
      });
    expect(reversed.status).toBe(400);
    expect(
      (
        await request(app)
          .delete(`/v1/admin/schedule/time-off/${off.body.timeOff.id}`)
          .set(manager.headers)
      ).status,
    ).toBe(204);
    expect(
      (
        await request(app)
          .delete(`/v1/admin/schedule/time-off/${off.body.timeOff.id}`)
          .set(manager.headers)
      ).status,
    ).toBe(404);
    expect((await freeSlots()).length).toBeGreaterThan(0);

    // Back to the default week.
    await request(app).put('/v1/admin/schedule').set(manager.headers).send({ weekly: original });

    const list = await request(app)
      .get('/v1/admin/bookings')
      .query({ status: 'confirmed' })
      .set(reader.headers);
    expect(list.body.total).toBeGreaterThanOrEqual(1);
    const one = await request(app)
      .get(`/v1/admin/bookings/${list.body.bookings[0].id}`)
      .set(reader.headers);
    expect(one.body.status).toBe('confirmed');
  });
});
