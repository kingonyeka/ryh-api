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
  pdf,
  reset,
} from '../../test/helpers';

const ctx = createTestContext();
const FIRST_CLASS = new Date('2027-01-13T00:00:00Z'); // Tue 12 Jan, 7:00 PM ET
const MIN = 60_000;

beforeAll(() => migrate(ctx.database));
beforeEach(async () => {
  await reset(ctx);
  ctx.rooms.recordingsReady = true;
  ctx.rooms.tokens.length = 0;
  ctx.clock.set('2027-01-04T15:00:00Z');
});
afterAll(() => ctx.database.close());

const auth = (userId: string) => ({ authorization: `Bearer ${ctx.tokenFor(userId)}` });
const staff = (permissions = STAFF) => ({ authorization: `Bearer ${ctx.staffToken(permissions)}` });

async function setup() {
  const cohort = await createCohort(ctx, { firstClassAt: FIRST_CLASS });
  const member = await enrol(ctx, cohort.id);
  const week1 = cohort.sessions.find((s) => s.week === 1)!;
  return { cohort, member, week1 };
}

describe('the lobby and joining', () => {
  it('opens the room 10 minutes before and lets members join until it ends', async () => {
    const { member, week1 } = await setup();
    const lobby = await request(ctx.app)
      .get(`/v1/coaching/sessions/${week1.id}`)
      .set(auth(member.userId))
      .expect(200);
    expect(lobby.body).toMatchObject({
      week: 1,
      title: 'Why weight settles in the middle',
      state: 'upcoming',
      coach: { name: 'Dr. Dieter' },
      classmates: { joined: 0, members: 1 },
      recorded: true,
    });

    ctx.clock.set(new Date(FIRST_CLASS.getTime() - 20 * MIN));
    const early = await request(ctx.app)
      .post(`/v1/coaching/sessions/${week1.id}/join`)
      .set(auth(member.userId))
      .expect(409);
    expect(early.body.code).toBe('class_not_open');

    ctx.clock.set(new Date(FIRST_CLASS.getTime() - 5 * MIN));
    const joined = await request(ctx.app)
      .post(`/v1/coaching/sessions/${week1.id}/join`)
      .set(auth(member.userId))
      .send({ name: 'Tolu A.' })
      .expect(200);
    expect(joined.body.roomUrl).toContain('/v1/coaching/dev-room/ryh-class-');
    expect(ctx.rooms.tokens[0]).toMatchObject({
      host: false,
      userName: 'Tolu A.',
      userId: member.userId,
    });

    // Joining again (dropped connection) counts once.
    await request(ctx.app)
      .post(`/v1/coaching/sessions/${week1.id}/join`)
      .set(auth(member.userId))
      .expect(200);
    const after = await request(ctx.app)
      .get(`/v1/coaching/sessions/${week1.id}`)
      .set(auth(member.userId))
      .expect(200);
    expect(after.body.classmates.joined).toBe(1);
    expect(after.body.you.attended).toBe(true);
    expect(ctx.rooms.rooms.size).toBe(1);

    ctx.clock.set(new Date(FIRST_CLASS.getTime() + 3 * HOUR));
    const late = await request(ctx.app)
      .post(`/v1/coaching/sessions/${week1.id}/join`)
      .set(auth(member.userId))
      .expect(409);
    expect(late.body.code).toBe('class_over');
  });

  it("is only for the cohort's members", async () => {
    const { week1 } = await setup();
    await request(ctx.app)
      .get(`/v1/coaching/sessions/${week1.id}`)
      .set(auth(randomUUID()))
      .expect(404);
    await request(ctx.app)
      .get(`/v1/coaching/sessions/${randomUUID()}`)
      .set(auth(randomUUID()))
      .expect(404);
  });

  it('rates the class after joining (1–5)', async () => {
    const { member, week1 } = await setup();
    const rate = () =>
      request(ctx.app).put(`/v1/coaching/sessions/${week1.id}/rating`).set(auth(member.userId));
    expect((await rate().send({ rating: 5 }).expect(409)).body.code).toBe('not_attended');
    ctx.clock.set(FIRST_CLASS);
    await request(ctx.app)
      .post(`/v1/coaching/sessions/${week1.id}/join`)
      .set(auth(member.userId))
      .expect(200);
    await rate().send({ rating: 9 }).expect(400);
    await rate().send({ rating: 4 }).expect(200);

    const list = await request(ctx.app)
      .get(`/v1/admin/coaching/sessions/${week1.id}/attendance`)
      .set(staff())
      .expect(200);
    expect(list.body).toMatchObject({ attended: 1, members: 1, averageRating: 4 });
    expect(list.body.people[0]).toMatchObject({ attended: true, rating: 4 });
  });
});

describe("Dr. Dieter's side", () => {
  it('opens the class from 30 minutes before as host, and ends it', async () => {
    const { member, week1 } = await setup();
    ctx.clock.set(new Date(FIRST_CLASS.getTime() - 40 * MIN));
    await request(ctx.app)
      .post(`/v1/admin/coaching/sessions/${week1.id}/join`)
      .set(staff())
      .expect(409);
    await request(ctx.app)
      .post(`/v1/admin/coaching/sessions/${week1.id}/end`)
      .set(staff())
      .expect(409);

    ctx.clock.set(new Date(FIRST_CLASS.getTime() - 25 * MIN));
    const host = await request(ctx.app)
      .post(`/v1/admin/coaching/sessions/${week1.id}/join`)
      .set(staff())
      .expect(200);
    expect(host.body.token).toBeDefined();
    expect(ctx.rooms.tokens.at(-1)).toMatchObject({ host: true, userName: 'Dr. Dieter' });

    ctx.clock.set(new Date(FIRST_CLASS.getTime() + 50 * MIN));
    await request(ctx.app)
      .post(`/v1/admin/coaching/sessions/${week1.id}/end`)
      .set(staff())
      .expect(200);
    await request(ctx.app)
      .post(`/v1/admin/coaching/sessions/${week1.id}/end`)
      .set(staff())
      .expect(200);
    const res = await request(ctx.app)
      .post(`/v1/coaching/sessions/${week1.id}/join`)
      .set(auth(member.userId))
      .expect(409);
    expect(res.body.code).toBe('class_over');
    await request(ctx.app)
      .post(`/v1/admin/coaching/sessions/${week1.id}/join`)
      .set(staff())
      .expect(409);
  });

  it('needs coaching:teach', async () => {
    const { week1 } = await setup();
    await request(ctx.app)
      .post(`/v1/admin/coaching/sessions/${week1.id}/join`)
      .set(staff(['programs:manage']))
      .expect(403);
    await request(ctx.app)
      .post(`/v1/admin/coaching/sessions/${randomUUID()}/join`)
      .set(staff())
      .expect(404);
  });

  it('moves a class (members told), and cancels one', async () => {
    const { week1, cohort } = await setup();
    const week2 = cohort.sessions.find((s) => s.week === 2)!;
    const moved = await request(ctx.app)
      .patch(`/v1/admin/coaching/sessions/${week2.id}`)
      .set(staff())
      .send({ startsAt: '2027-01-21T00:00:00Z' })
      .expect(200);
    expect(moved.body.startsAt).toBe('2027-01-21T00:00:00.000Z');
    expect(await outboxOf(ctx, 'coaching.class.rescheduled.v1')).toHaveLength(1);

    await request(ctx.app)
      .post(`/v1/admin/coaching/sessions/${week1.id}/cancel`)
      .set(staff())
      .send({ reason: 'Dr. Dieter is unwell' })
      .expect(200);
    const [cancelled] = await outboxOf(ctx, 'coaching.class.cancelled.v1');
    expect(cancelled).toMatchObject({ sessionId: week1.id, reason: 'Dr. Dieter is unwell' });
    ctx.clock.set(FIRST_CLASS);
    const member = (await ctx.services.cohorts.detail(cohort.id)).enrolments[0]!;
    const res = await request(ctx.app)
      .post(`/v1/coaching/sessions/${week1.id}/join`)
      .set(auth(member.userId!))
      .expect(409);
    expect(res.body.code).toBe('class_cancelled');
    await request(ctx.app)
      .post(`/v1/admin/coaching/sessions/${week1.id}/end`)
      .set(staff())
      .expect(409);
  });

  it('adds slides (pdf or pptx)', async () => {
    const { week1 } = await setup();
    const res = await request(ctx.app)
      .post(`/v1/admin/coaching/sessions/${week1.id}/slides`)
      .set(staff())
      .attach('file', pdf, 'week-1.pdf')
      .expect(201);
    expect(res.body).toMatchObject({ name: 'week-1.pdf', contentType: 'application/pdf' });
    await request(ctx.app)
      .post(`/v1/admin/coaching/sessions/${week1.id}/slides`)
      .set(staff())
      .attach('file', pdf, 'week-1-v2.pdf')
      .expect(201);
    expect(ctx.files.files.size).toBe(1);
  });
});

describe('reminders', () => {
  it('reminds members the day before and an hour before, once each', async () => {
    await setup();
    ctx.clock.set(new Date(FIRST_CLASS.getTime() - 20 * HOUR));
    expect(await ctx.services.classes.sendReminders()).toBe(1);
    expect(await ctx.services.classes.sendReminders()).toBe(0);
    ctx.clock.set(new Date(FIRST_CLASS.getTime() - 50 * MIN));
    expect(await ctx.services.classes.sendReminders()).toBe(1);
    expect(await ctx.services.classes.sendReminders()).toBe(0);
    const reminders = await outboxOf(ctx, 'coaching.class.reminder.v1');
    expect(reminders.map((r) => r.when)).toEqual(['day', 'hour']);
  });
});

describe('replays', () => {
  async function recordedClass() {
    const s = await setup();
    ctx.clock.set(FIRST_CLASS);
    await request(ctx.app)
      .post(`/v1/coaching/sessions/${s.week1.id}/join`)
      .set(auth(s.member.userId))
      .expect(200);
    return s;
  }

  it('sends the recording to the video service once the class is over', async () => {
    const { week1, member } = await recordedClass();
    ctx.rooms.recordingsReady = false;
    ctx.clock.set(new Date(FIRST_CLASS.getTime() + 70 * MIN));
    expect(await ctx.services.classes.fetchRecordings()).toBe(0);

    ctx.rooms.recordingsReady = true;
    expect(await ctx.services.classes.fetchRecordings()).toBe(1);
    const [recorded] = await outboxOf(ctx, 'coaching.replay.recorded.v1');
    expect(recorded).toMatchObject({
      sessionId: week1.id,
      week: 1,
      title: 'January cohort · Week 1 · Why weight settles in the middle',
      durationSeconds: 3600,
    });
    expect(String(recorded!.downloadUrl)).toContain('/dev-recording/');
    expect(await ctx.services.classes.fetchRecordings()).toBe(0);

    const notYet = await request(ctx.app)
      .post(`/v1/coaching/sessions/${week1.id}/replay`)
      .set(auth(member.userId))
      .expect(409);
    expect(notYet.body.code).toBe('replay_not_ready');
  });

  it('plays the replay once Vimeo has it, remembers where they stopped, shows the transcript', async () => {
    const { week1, member } = await recordedClass();
    ctx.clock.set(new Date(FIRST_CLASS.getTime() + 70 * MIN));
    await ctx.services.classes.fetchRecordings();
    await ctx.services.events.handle(
      envelope('video.replay.ready.v1', {
        sessionId: week1.id,
        videoId: randomUUID(),
        playerUrl: 'https://player.vimeo.com/video/1?h=abc',
        durationSeconds: 3540,
        thumbnailUrl: null,
      }),
    );
    const play = await request(ctx.app)
      .post(`/v1/coaching/sessions/${week1.id}/replay`)
      .set(auth(member.userId))
      .expect(200);
    expect(play.body).toMatchObject({
      playerUrl: 'https://player.vimeo.com/video/1?h=abc',
      positionSeconds: 0,
      transcriptAvailable: true,
    });

    const progress = (s: number) =>
      request(ctx.app)
        .put(`/v1/coaching/sessions/${week1.id}/replay/progress`)
        .set(auth(member.userId))
        .send({ positionSeconds: s });
    expect((await progress(600).expect(200)).body.watched).toBe(false);
    const again = await request(ctx.app)
      .post(`/v1/coaching/sessions/${week1.id}/replay`)
      .set(auth(member.userId))
      .expect(200);
    expect(again.body.positionSeconds).toBe(600);
    expect((await progress(3300).expect(200)).body.watched).toBe(true);

    const transcript = await request(ctx.app)
      .get(`/v1/coaching/sessions/${week1.id}/transcript`)
      .set(auth(member.userId))
      .expect(200);
    expect(transcript.body.text).toContain('Dr. Dieter: Welcome back');

    const replays = await request(ctx.app)
      .get(`/v1/coaching/enrolments/${member.enrolmentId}/replays`)
      .set(auth(member.userId))
      .expect(200);
    expect(replays.body.stats).toMatchObject({ watched: 1, available: 1 });

    // Kept 12 months after the last class.
    ctx.clock.set(new Date(FIRST_CLASS.getTime() + 500 * DAY));
    const gone = await request(ctx.app)
      .post(`/v1/coaching/sessions/${week1.id}/replay`)
      .set(auth(member.userId))
      .expect(409);
    expect(gone.body.code).toBe('replay_expired');
  });

  it('marks failed imports, and gives up when nobody joined', async () => {
    const { week1, cohort } = await recordedClass();
    ctx.clock.set(new Date(FIRST_CLASS.getTime() + 70 * MIN));
    await ctx.services.classes.fetchRecordings();
    await ctx.services.events.handle(
      envelope('video.replay.failed.v1', { sessionId: week1.id, reason: 'x' }),
    );
    const view = await request(ctx.app)
      .post(`/v1/admin/coaching/sessions/${week1.id}/replay/check`)
      .set(staff())
      .expect(200);
    expect(view.body.replay.status).toBe('failed');

    const week2 = cohort.sessions.find((s) => s.week === 2)!;
    ctx.clock.set(new Date(new Date(week2.startsAt).getTime() + 2 * HOUR));
    await ctx.services.classes.fetchRecordings();
    const after = await ctx.services.cohorts.detail(cohort.id);
    expect(after.sessions.find((s) => s.week === 2)!.replayStatus).toBe('none');
  });

  it('logs and carries on when Daily fails', async () => {
    await recordedClass();
    ctx.clock.set(new Date(FIRST_CLASS.getTime() + 70 * MIN));
    const spy = jest.spyOn(ctx.rooms, 'finishedRecording').mockRejectedValueOnce(new Error('down'));
    expect(await ctx.services.classes.fetchRecordings()).toBe(0);
    spy.mockRestore();
    expect(await ctx.services.classes.fetchRecordings()).toBe(1);
  });
});
