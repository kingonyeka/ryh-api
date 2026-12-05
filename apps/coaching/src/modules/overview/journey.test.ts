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
  pdf,
  reset,
} from '../../test/helpers';

const ctx = createTestContext();
const FIRST_CLASS = new Date('2027-01-13T00:00:00Z'); // Tue 12 Jan, 7:00 PM ET
const WEEK = 7 * DAY;

beforeAll(() => migrate(ctx.database));
beforeEach(async () => {
  await reset(ctx);
  ctx.rooms.recordingsReady = true;
  ctx.clock.set('2027-01-04T15:00:00Z');
});
afterAll(() => ctx.database.close());

const auth = (userId: string) => ({ authorization: `Bearer ${ctx.tokenFor(userId)}` });
const staff = { authorization: `Bearer ${ctx.staffToken(STAFF)}` };

/** Week 2 of a running cohort: week 1 attended, recorded, assignment reviewed, quiz passed. */
async function midProgram() {
  const lessonVideo = randomUUID();
  await request(ctx.app)
    .patch('/v1/admin/coaching/program/weeks/1')
    .set(staff)
    .send({ lessons: [{ title: 'Where weight settles', minutes: 6, videoId: lessonVideo }] })
    .expect(200);
  await request(ctx.app)
    .patch('/v1/admin/coaching/program/weeks/2')
    .set(staff)
    .send({
      lessons: [
        { title: 'Blood sugar 101', minutes: 8 },
        { title: 'Reading labels', minutes: 5 },
      ],
    })
    .expect(200);
  await request(ctx.app)
    .post('/v1/admin/coaching/program/weeks/2/resources')
    .set(staff)
    .attach('file', pdf, 'Label guide.pdf')
    .expect(201);
  for (const week of [1, 2]) {
    await request(ctx.app)
      .put(`/v1/admin/coaching/program/weeks/${week}/assignment`)
      .set(staff)
      .send({ title: `Log ${week}`, instructions: 'x', questions: [{ prompt: 'How did it go?' }] })
      .expect(200);
    await request(ctx.app)
      .put(`/v1/admin/coaching/program/weeks/${week}/quiz`)
      .set(staff)
      .send({
        title: `Check-in ${week}`,
        questions: [{ prompt: 'Q', options: [{ text: 'A' }, { text: 'B' }], answer: 0 }],
      })
      .expect(200);
  }
  const cohort = await createCohort(ctx, {
    firstClassAt: FIRST_CLASS,
    welcomeCallAt: new Date('2027-01-09T16:00:00Z'),
  });
  const me = await enrol(ctx, cohort.id, randomUUID(), 'Tolu Adebayo');
  await enrol(ctx, cohort.id, randomUUID(), 'Grace');
  const week1 = cohort.sessions.find((s) => s.week === 1)!;

  ctx.clock.set(FIRST_CLASS);
  await request(ctx.app)
    .post(`/v1/coaching/sessions/${week1.id}/join`)
    .set(auth(me.userId))
    .expect(200);
  ctx.clock.set(new Date(FIRST_CLASS.getTime() + 2 * HOUR));
  await ctx.services.classes.fetchRecordings();
  await ctx.services.events.handle(
    envelope('video.replay.ready.v1', {
      sessionId: week1.id,
      videoId: randomUUID(),
      playerUrl: 'https://player.vimeo.com/video/1',
      durationSeconds: 3600,
    }),
  );
  await ctx.services.events.handle(
    envelope('video.completed.v1', { userId: me.userId, videoId: lessonVideo }),
  );

  const base = `/v1/coaching/enrolments/${me.enrolmentId}`;
  await request(ctx.app)
    .put(`${base}/assignments/1`)
    .set(auth(me.userId))
    .send({ answers: { q1: 'Good' } })
    .expect(200);
  await request(ctx.app).post(`${base}/assignments/1/submit`).set(auth(me.userId)).expect(200);
  const [sub] = (await ctx.services.assignments.queue('submitted')).submissions;
  await ctx.services.assignments.review(
    sub!.id,
    { id: randomUUID(), name: 'Dr. Dieter' },
    { feedback: 'Nice' },
  );
  const attempt = await request(ctx.app)
    .post(`${base}/quizzes/1/attempts`)
    .set(auth(me.userId))
    .expect(201);
  await request(ctx.app)
    .put(`/v1/coaching/quiz-attempts/${attempt.body.attemptId}/answers`)
    .set(auth(me.userId))
    .send({ questionKey: 'q1', option: 'a' })
    .expect(200);
  await request(ctx.app)
    .post(`/v1/coaching/quiz-attempts/${attempt.body.attemptId}/submit`)
    .set(auth(me.userId))
    .expect(200);

  ctx.clock.set(new Date(FIRST_CLASS.getTime() + WEEK + 3 * HOUR));
  return { cohort, me, base };
}

describe('a member halfway through week 2', () => {
  it('shows the dashboard', async () => {
    const { me, base } = await midProgram();
    const res = await request(ctx.app).get(base).set(auth(me.userId)).expect(200);
    const body = res.body;
    expect(body.progress).toMatchObject({ week: 2, of: 12, started: true, startsInDays: null });
    expect(body.cohort).toMatchObject({
      members: 2,
      capacity: 15,
      schedule: 'Tuesdays · 7:00 PM ET',
    });
    expect(body.thisWeek.title).toBe('Blood sugar basics');
    expect(body.thisWeek.todo.map((t: { kind: string }) => t.kind)).toEqual([
      'lessons',
      'live',
      'assignment',
      'quiz',
    ]);
    expect(body.thisWeek.resources[0].name).toBe('Label guide.pdf');
    expect(body.weeks[0]).toMatchObject({
      live: 'attended',
      assignment: { status: 'reviewed' },
      quiz: { status: 'passed', scorePercent: 100 },
    });
    expect(body.weeks[0].lessons[0].watched).toBe(true);
    expect(body.weeks[1].assignment.status).toBe('due');
    expect(body.weeks[1].quiz.status).toBe('open');
    expect(body.comingUp.map((c: { kind: string }) => c.kind)).toContain('assignment_due');
    expect(body.stats).toMatchObject({
      classesAttended: 1,
      classesHeld: 2,
      assignmentsSubmitted: 1,
      assignmentsReviewed: 1,
      quizAveragePercent: 100,
    });
    expect(body.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ initials: 'TA', name: 'Tolu A.', you: true }),
      ]),
    );
    expect(body.replays).toHaveLength(1);
    expect(body.welcomeCall.week).toBe(0);

    const me2 = await request(ctx.app).get('/v1/coaching/me').set(auth(me.userId)).expect(200);
    expect(me2.body.enrolments[0].state).toBe('running');
    expect(me2.body.currentEnrolmentId).toBe(me.enrolmentId);
  });

  it('shows the schedule, replays, assignments and quizzes tabs', async () => {
    const { me, base } = await midProgram();
    const schedule = await request(ctx.app)
      .get(`${base}/schedule`)
      .set(auth(me.userId))
      .expect(200);
    expect(schedule.body.sessions.find((s: { week: number }) => s.week === 1)).toMatchObject({
      attended: true,
      state: 'ended',
    });
    const replays = await request(ctx.app).get(`${base}/replays`).set(auth(me.userId)).expect(200);
    expect(replays.body.replays.find((r: { week: number }) => r.week === 1).replay.ready).toBe(
      true,
    );
    expect(replays.body.stats.available).toBe(1);
    const quizzes = await request(ctx.app).get(`${base}/quizzes`).set(auth(me.userId)).expect(200);
    expect(quizzes.body.quizzes.map((q: { state: string }) => q.state)).toEqual(['passed', 'open']);
    expect(quizzes.body.stats.best).toMatchObject({ percent: 100, week: 1 });
    const assignments = await request(ctx.app)
      .get(`${base}/assignments`)
      .set(auth(me.userId))
      .expect(200);
    expect(assignments.body.dueThisWeek).toHaveLength(1);
    expect(assignments.body.stats.averageReviewHours).toBe(0);
  });

  it('puts cancelled classes in the calendar as cancelled', async () => {
    const { me, cohort } = await midProgram();
    const week3 = cohort.sessions.find((s) => s.week === 3)!;
    await ctx.services.cohorts.cancelSession(week3.id, undefined);
    const link = await ctx.services.calendar.link(me.userId);
    const ics = await request(ctx.app).get(new URL(link.url).pathname).expect(200);
    expect(ics.text).toContain('STATUS:CANCELLED');
    expect(ics.text).toContain('Cancelled: ');
  });

  it('shows the program as finished after the last class', async () => {
    const { me } = await midProgram();
    ctx.clock.set(new Date(FIRST_CLASS.getTime() + 13 * WEEK));
    const res = await request(ctx.app).get('/v1/coaching/me').set(auth(me.userId)).expect(200);
    expect(res.body.enrolments[0].state).toBe('finished');
    const landing = await request(ctx.app).get('/v1/coaching/program').expect(200);
    expect(landing.body.stats).toMatchObject({ cohortsCompleted: 1, attendanceRate: 4 });
  });
});
