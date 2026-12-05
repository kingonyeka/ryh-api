import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createTestAuth } from '@ryh/testing';
import { createApp } from '../../app';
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

beforeAll(() => migrate(ctx.database));
beforeEach(async () => {
  await reset(ctx);
  ctx.clock.set(NOW);
});
afterAll(() => ctx.database.close());

const auth = (userId: string) => ({ authorization: `Bearer ${ctx.tokenFor(userId)}` });
const staff = (permissions = STAFF) => ({ authorization: `Bearer ${ctx.staffToken(permissions)}` });

describe('cohorts (admin)', () => {
  it('creates a cohort with 12 weekly classes and a welcome call', async () => {
    const res = await request(ctx.app)
      .post('/v1/admin/coaching/cohorts')
      .set(staff())
      .send({
        startsOn: '2027-04-05',
        firstClassAt: '2027-04-06T23:00:00Z',
        welcomeCallAt: '2027-04-03T15:00:00Z',
        signupsOpenAt: '2027-03-01T14:00:00Z',
        status: 'open',
      })
      .expect(201);
    expect(res.body).toMatchObject({
      name: 'April cohort',
      season: 'spring',
      classCount: 12,
      capacity: 15,
    });
    expect(res.body.sessions).toHaveLength(13);
    expect(res.body.sessions[0]).toMatchObject({ week: 0, minutes: 30 });

    const list = await request(ctx.app).get('/v1/admin/coaching/cohorts').set(staff()).expect(200);
    expect(list.body.cohorts).toHaveLength(1);
    await request(ctx.app)
      .get(`/v1/admin/coaching/cohorts/${res.body.id}`)
      .set(staff())
      .expect(200);
    await request(ctx.app)
      .get(`/v1/admin/coaching/cohorts/${randomUUID()}`)
      .set(staff())
      .expect(404);
  });

  it('checks the dates and the changes', async () => {
    const bad = await request(ctx.app)
      .post('/v1/admin/coaching/cohorts')
      .set(staff())
      .send({ startsOn: '2027-04-10', firstClassAt: '2027-04-06T23:00:00Z' })
      .expect(400);
    expect(bad.body.code).toBe('bad_dates');

    const cohort = await createCohort(ctx, { firstClassAt: new Date('2027-01-13T00:00:00Z') });
    await enrol(ctx, cohort.id);
    await enrol(ctx, cohort.id);
    const tooSmall = await request(ctx.app)
      .patch(`/v1/admin/coaching/cohorts/${cohort.id}`)
      .set(staff())
      .send({ capacity: 1 })
      .expect(409);
    expect(tooSmall.body.code).toBe('capacity_below_members');
    await request(ctx.app)
      .patch(`/v1/admin/coaching/cohorts/${cohort.id}`)
      .set(staff())
      .send({})
      .expect(400);
    const closed = await request(ctx.app)
      .patch(`/v1/admin/coaching/cohorts/${cohort.id}`)
      .set(staff())
      .send({ status: 'closed', name: 'Winter cohort', capacity: 12 })
      .expect(200);
    expect(closed.body).toMatchObject({
      status: 'closed',
      name: 'Winter cohort',
      capacity: 12,
      members: 2,
    });
  });

  it('needs the right permissions', async () => {
    await request(ctx.app).get('/v1/admin/coaching/cohorts').expect(401);
    await request(ctx.app).get('/v1/admin/coaching/cohorts').set(auth(randomUUID())).expect(403);
    await request(ctx.app)
      .post('/v1/admin/coaching/cohorts')
      .set(staff(['enrolments:read']))
      .send({})
      .expect(403);
  });
});

describe('members (admin)', () => {
  it('enrols someone by hand, pauses and cancels', async () => {
    const cohort = await createCohort(ctx, { firstClassAt: new Date('2027-01-13T00:00:00Z') });
    const userId = randomUUID();
    const res = await request(ctx.app)
      .post(`/v1/admin/coaching/cohorts/${cohort.id}/enrolments`)
      .set(staff())
      .send({ userId, email: 'vip@example.com', displayName: 'VIP Guest' })
      .expect(201);
    expect(res.body).toMatchObject({ userId, status: 'active', orderId: null });
    // Again: the same place.
    const again = await request(ctx.app)
      .post(`/v1/admin/coaching/cohorts/${cohort.id}/enrolments`)
      .set(staff())
      .send({ userId })
      .expect(201);
    expect(again.body.id).toBe(res.body.id);

    await request(ctx.app)
      .patch(`/v1/admin/coaching/enrolments/${res.body.id}`)
      .set(staff())
      .send({ status: 'paused' })
      .expect(200);
    await request(ctx.app)
      .patch(`/v1/admin/coaching/enrolments/${res.body.id}`)
      .set(staff())
      .send({ status: 'paused' })
      .expect(200);
    await request(ctx.app)
      .patch(`/v1/admin/coaching/enrolments/${res.body.id}`)
      .set(staff())
      .send({ status: 'cancelled' })
      .expect(200);
    expect(await outboxOf(ctx, 'coaching.enrolment.paused.v1')).toHaveLength(1);
    expect(await outboxOf(ctx, 'coaching.enrolment.cancelled.v1')).toHaveLength(1);
    await request(ctx.app)
      .patch(`/v1/admin/coaching/enrolments/${randomUUID()}`)
      .set(staff())
      .send({ status: 'active' })
      .expect(404);
    await request(ctx.app)
      .post(`/v1/admin/coaching/cohorts/${randomUUID()}/enrolments`)
      .set(staff())
      .send({ userId })
      .expect(404);
    await expect(
      ctx.services.enrolments.changeStatus(res.body.id, 'refunded'),
    ).rejects.toMatchObject({ code: 'refund_in_commerce' });
  });

  it('records lessons watched (video.completed)', async () => {
    const userId = randomUUID();
    const event = envelope('video.completed.v1', { userId, videoId: randomUUID() });
    expect(await ctx.services.events.handle(event)).toBe('handled');
  });
});

describe('waitlist', () => {
  it('joins, shows the place in line, tells people when sign-ups open, leaves', async () => {
    const cohort = await createCohort(ctx, {
      firstClassAt: new Date('2027-04-07T23:00:00Z'),
      signupsOpenAt: new Date(NOW.getTime() + 2 * DAY),
    });
    const first = randomUUID();
    const second = randomUUID();
    await request(ctx.app)
      .post('/v1/coaching/waitlist')
      .set(auth(first))
      .send({ email: 'a@example.com' })
      .expect(201);
    ctx.clock.advance(HOUR);
    const joined = await request(ctx.app)
      .post('/v1/coaching/waitlist')
      .set(auth(second))
      .send({})
      .expect(201);
    expect(joined.body).toMatchObject({
      onWaitlist: true,
      position: 2,
      priorityHours: 48,
      cohort: { id: cohort.id },
    });
    await request(ctx.app).post('/v1/coaching/waitlist').set(auth(second)).expect(201);

    const landing = await request(ctx.app).get('/v1/coaching/program').expect(200);
    expect(landing.body.nextSignupsOpenAt).toBe(new Date(NOW.getTime() + 2 * DAY).toISOString());

    expect(await ctx.services.waitlist.notifyOpenings()).toBe(0);
    ctx.clock.set(new Date(NOW.getTime() + 2 * DAY + HOUR));
    expect(await ctx.services.waitlist.notifyOpenings()).toBe(2);
    expect(await ctx.services.waitlist.notifyOpenings()).toBe(0);
    const [opened] = await outboxOf(ctx, 'coaching.waitlist.opened.v1');
    expect(opened).toMatchObject({ userId: first, email: 'a@example.com', cohortId: cohort.id });

    const list = await request(ctx.app).get('/v1/admin/coaching/waitlist').set(staff()).expect(200);
    expect(list.body.waitlist.map((w: { userId: string }) => w.userId)).toEqual([first, second]);

    await request(ctx.app).delete('/v1/coaching/waitlist').set(auth(first)).expect(204);
    await request(ctx.app).delete('/v1/coaching/waitlist').set(auth(first)).expect(404);
    const status = await request(ctx.app)
      .get('/v1/coaching/waitlist')
      .set(auth(second))
      .expect(200);
    expect(status.body.position).toBe(1);
    const gone = await request(ctx.app).get('/v1/coaching/waitlist').set(auth(first)).expect(200);
    expect(gone.body).toEqual({ onWaitlist: false });

    const me = await request(ctx.app).get('/v1/coaching/me').set(auth(second)).expect(200);
    expect(me.body).toMatchObject({ enrolments: [], currentEnrolmentId: null, onWaitlist: true });
  });
});

describe('jobs', () => {
  it('runs reminders, recordings and waitlist together, and keeps going after an error', async () => {
    const spy = jest
      .spyOn(ctx.services.classes, 'sendReminders')
      .mockRejectedValueOnce(new Error('db down'));
    const waitlist = jest.spyOn(ctx.services.waitlist, 'notifyOpenings');
    expect(await ctx.services.jobs.runOnce()).toEqual({ reminders: 0, recordings: 0, waitlist: 0 });
    expect(waitlist).toHaveBeenCalledTimes(1);
    await ctx.services.jobs.runOnce();
    expect(spy).toHaveBeenCalledTimes(2);
    waitlist.mockRestore();
    spy.mockRestore();
    ctx.services.jobs.start();
    await ctx.services.jobs.stop();
  });
});

describe('the app', () => {
  it('answers health, 404s unknown routes, and checks the gateway secret', async () => {
    await request(ctx.app).get('/health/live').expect(200);
    await request(ctx.app).get('/v1/coaching/nope').expect(404);
    const locked = createApp({
      logger: ctx.services.ctx.logger,
      database: ctx.database,
      verifier: createTestAuth().verifier,
      settings: {
        ...ctx.services.ctx.settings,
        corsOrigins: [],
        corsViaGateway: true,
        gatewaySecret: 'shh',
      },
    });
    await request(locked).get('/v1/coaching/program').expect(403);
    await request(locked).get('/v1/coaching/program').set('x-gateway-secret', 'shh').expect(200);
  });

  it('serves the local test room and recording pages', async () => {
    const room = await request(ctx.app).get('/v1/coaching/dev-room/ryh-class-<x>').expect(200);
    expect(room.text).toContain('ryh-class-x');
    await request(ctx.app).get('/v1/coaching/dev-recording/rec-1.mp4').expect(200);
  });
});
