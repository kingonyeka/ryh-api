import { randomUUID } from 'node:crypto';
import request from 'supertest';
import {
  DAY,
  STAFF,
  createCohort,
  createTestContext,
  enrol,
  migrate,
  outboxOf,
  pdf,
  png,
  reset,
} from '../../test/helpers';

const ctx = createTestContext();
const FIRST_CLASS = new Date('2027-01-13T00:00:00Z'); // Tue 12 Jan, 7:00 PM ET
const AFTER_CLASS = new Date('2027-01-13T02:00:00Z');

beforeAll(() => migrate(ctx.database));
beforeEach(async () => {
  await reset(ctx);
  ctx.clock.set('2027-01-04T15:00:00Z');
});
afterAll(() => ctx.database.close());

const auth = (userId: string) => ({ authorization: `Bearer ${ctx.tokenFor(userId)}` });
const staff = (permissions = STAFF) => ({ authorization: `Bearer ${ctx.staffToken(permissions)}` });

const ASSIGNMENT = {
  title: 'Track your meal timing',
  instructions: 'Log when you eat for 3 days.',
  questions: [
    { prompt: 'When were your cravings strongest?' },
    { prompt: 'What will you change?' },
  ],
  lookFor: ['Late-evening snacking'],
  minutes: 15,
};
const QUIZ = {
  title: 'Meal timing check-in',
  questions: Array.from({ length: 5 }, (_, i) => ({
    prompt: `Question ${i + 1}`,
    options: [{ text: 'Right' }, { text: 'Wrong' }, { text: 'Also wrong' }],
    answer: 0,
    explanation: `Because ${i + 1}`,
  })),
};

async function setup() {
  await request(ctx.app)
    .put('/v1/admin/coaching/program/weeks/1/assignment')
    .set(staff())
    .send(ASSIGNMENT)
    .expect(200);
  await request(ctx.app)
    .put('/v1/admin/coaching/program/weeks/1/quiz')
    .set(staff())
    .send(QUIZ)
    .expect(200);
  const cohort = await createCohort(ctx, { firstClassAt: FIRST_CLASS });
  const member = await enrol(ctx, cohort.id);
  return { cohort, member };
}

describe('program content (admin)', () => {
  it('edits a week, its lessons and resources', async () => {
    const res = await request(ctx.app)
      .patch('/v1/admin/coaching/program/weeks/3')
      .set(staff())
      .send({
        summary: 'When you eat matters.',
        lessons: [{ title: 'Your hunger clock', minutes: 6 }],
      })
      .expect(200);
    expect(res.body).toMatchObject({
      week: 3,
      title: 'Meal timing & cravings',
      summary: 'When you eat matters.',
    });
    expect(res.body.lessons[0]).toMatchObject({ title: 'Your hunger clock', minutes: 6 });

    const file = await request(ctx.app)
      .post('/v1/admin/coaching/program/weeks/3/resources')
      .set(staff())
      .attach('file', pdf, 'Hunger clock.pdf')
      .expect(201);
    const view = await request(ctx.app).get('/v1/admin/coaching/program').set(staff()).expect(200);
    expect(view.body.weeks[2].resources).toHaveLength(1);
    await request(ctx.app)
      .delete(`/v1/admin/coaching/program/weeks/3/resources/${file.body.id}`)
      .set(staff())
      .expect(204);
    await request(ctx.app)
      .delete(`/v1/admin/coaching/program/weeks/3/resources/${file.body.id}`)
      .set(staff())
      .expect(404);
    await request(ctx.app)
      .patch('/v1/admin/coaching/program/weeks/40')
      .set(staff())
      .send({ title: 'x' })
      .expect(404);
  });

  it('rejects files that are not what they claim, and big ones', async () => {
    await request(ctx.app)
      .post('/v1/admin/coaching/program/weeks/1/resources')
      .set(staff())
      .attach('file', Buffer.from('MZ not a pdf'), 'evil.pdf')
      .expect(415);
    await request(ctx.app)
      .post('/v1/admin/coaching/program/weeks/1/resources')
      .set(staff())
      .attach('file', Buffer.concat([pdf, Buffer.alloc(11 * 1024 * 1024)]), 'big.pdf')
      .expect(413);
    await request(ctx.app)
      .post('/v1/admin/coaching/program/weeks/1/resources')
      .set(staff())
      .expect(400);
  });

  it('checks quiz answers and needs programs:manage', async () => {
    const bad = { ...QUIZ, questions: [{ ...QUIZ.questions[0]!, answer: 4 }] };
    const res = await request(ctx.app)
      .put('/v1/admin/coaching/program/weeks/1/quiz')
      .set(staff())
      .send(bad)
      .expect(400);
    expect(res.body.code).toBe('answer_not_an_option');
    await request(ctx.app)
      .get('/v1/admin/coaching/program')
      .set(staff(['coaching:teach']))
      .expect(403);
    await request(ctx.app)
      .post('/v1/admin/coaching/program/weeks/2/assignment/template')
      .set(staff())
      .attach('file', pdf, 't.pdf')
      .expect(404);
  });
});

describe('assignments', () => {
  it('opens after the class; drafts, files, submit, feedback', async () => {
    const { member } = await setup();
    const base = `/v1/coaching/enrolments/${member.enrolmentId}/assignments/1`;
    await request(ctx.app)
      .post('/v1/admin/coaching/program/weeks/1/assignment/template')
      .set(staff())
      .attach('file', pdf, 'Meal timing log template.pdf')
      .expect(201);

    const before = await request(ctx.app).get(base).set(auth(member.userId)).expect(200);
    expect(before.body).toMatchObject({
      title: 'Track your meal timing',
      state: 'opens_with_week',
    });
    expect(before.body.template.name).toBe('Meal timing log template.pdf');
    // Due 5 days after the class, end of the day (Sun 17 Jan, 23:59 ET).
    expect(before.body.dueAt).toBe('2027-01-18T04:59:00.000Z');
    expect(
      (
        await request(ctx.app)
          .put(base)
          .set(auth(member.userId))
          .send({ answers: { q1: 'x' } })
          .expect(409)
      ).body.code,
    ).toBe('assignment_not_open');

    ctx.clock.set(AFTER_CLASS);
    await request(ctx.app)
      .put(base)
      .set(auth(member.userId))
      .send({ answers: { nope: 'x' } })
      .expect(400);
    const draft = await request(ctx.app)
      .put(base)
      .set(auth(member.userId))
      .send({ answers: { q1: 'Around 9 pm' } })
      .expect(200);
    expect(draft.body.state).toBe('draft');

    const file = await request(ctx.app)
      .post(`${base}/files`)
      .set(auth(member.userId))
      .attach('file', png, 'log.png')
      .expect(201);
    await request(ctx.app)
      .delete(`${base}/files/${file.body.id}`)
      .set(auth(member.userId))
      .expect(204);
    await request(ctx.app)
      .post(`${base}/files`)
      .set(auth(member.userId))
      .attach('file', png, 'log.png')
      .expect(201);

    const missing = await request(ctx.app)
      .post(`${base}/submit`)
      .set(auth(member.userId))
      .expect(400);
    expect(missing.body.errors[0].field).toBe('answers.q2');
    await request(ctx.app)
      .put(base)
      .set(auth(member.userId))
      .send({ answers: { q2: 'Eat dinner earlier' } })
      .expect(200);
    const sent = await request(ctx.app).post(`${base}/submit`).set(auth(member.userId)).expect(200);
    expect(sent.body.state).toBe('submitted');
    expect(sent.body.submission.files).toHaveLength(1);
    await request(ctx.app).post(`${base}/submit`).set(auth(member.userId)).expect(409);

    const queue = await request(ctx.app)
      .get('/v1/admin/coaching/submissions')
      .set(staff())
      .expect(200);
    expect(queue.body.submissions).toHaveLength(1);
    const id = queue.body.submissions[0].id;
    const one = await request(ctx.app)
      .get(`/v1/admin/coaching/submissions/${id}`)
      .set(staff())
      .expect(200);
    expect(one.body.answers).toEqual({ q1: 'Around 9 pm', q2: 'Eat dinner earlier' });

    await request(ctx.app)
      .post(`/v1/admin/coaching/submissions/${id}/review`)
      .set(staff())
      .send({ feedback: 'Great log.', focusNext: 'Protein at breakfast' })
      .expect(200);
    await request(ctx.app)
      .post(`/v1/admin/coaching/submissions/${id}/review`)
      .set(staff())
      .send({ feedback: 'Edited.' })
      .expect(200);
    expect(await outboxOf(ctx, 'coaching.assignment.reviewed.v1')).toHaveLength(1);

    const mine = await request(ctx.app).get(base).set(auth(member.userId)).expect(200);
    expect(mine.body.submission).toMatchObject({
      feedback: 'Edited.',
      reviewerName: 'Dr. Dieter',
      focusNext: null,
    });
    const list = await request(ctx.app)
      .get(`/v1/coaching/enrolments/${member.enrolmentId}/assignments`)
      .set(auth(member.userId))
      .expect(200);
    expect(list.body.stats).toMatchObject({ total: 1, submitted: 1, reviewed: 1, onTime: 1 });
  });

  it("can't review a draft or someone else's work", async () => {
    const { member } = await setup();
    ctx.clock.set(AFTER_CLASS);
    const base = `/v1/coaching/enrolments/${member.enrolmentId}/assignments/1`;
    await request(ctx.app)
      .put(base)
      .set(auth(member.userId))
      .send({ answers: { q1: 'a' } })
      .expect(200);
    await request(ctx.app).get(base).set(auth(randomUUID())).expect(404);
    const { submissions } = await ctx.services.assignments.queue('submitted');
    expect(submissions).toHaveLength(0);
    await request(ctx.app)
      .post(`/v1/admin/coaching/submissions/${randomUUID()}/review`)
      .set(staff())
      .send({ feedback: 'x' })
      .expect(404);
    await request(ctx.app)
      .get(`/v1/coaching/enrolments/${member.enrolmentId}/assignments/2`)
      .set(auth(member.userId))
      .expect(404);
  });
});

describe('quizzes', () => {
  it('5 questions, pass at 80%, retake, best score counts', async () => {
    const { member, cohort } = await setup();
    const start = () =>
      request(ctx.app)
        .post(`/v1/coaching/enrolments/${member.enrolmentId}/quizzes/1/attempts`)
        .set(auth(member.userId));
    expect((await start().expect(409)).body.code).toBe('quiz_not_open');

    ctx.clock.set(AFTER_CLASS);
    const attempt = await start().expect(201);
    expect(attempt.body.questions).toHaveLength(5);
    expect(attempt.body.questions[0].options[0]).toEqual({ key: 'a', text: 'Right' });
    expect(JSON.stringify(attempt.body)).not.toContain('Because');
    const id = attempt.body.attemptId;
    expect((await start().expect(201)).body.attemptId).toBe(id);

    const answer = (attemptId: string, q: number, option: string) =>
      request(ctx.app)
        .put(`/v1/coaching/quiz-attempts/${attemptId}/answers`)
        .set(auth(member.userId))
        .send({ questionKey: `q${q}`, option });
    await answer(id, 1, 'z').expect(400);
    await answer(id, 9, 'a').expect(404);
    for (const q of [1, 2, 3]) await answer(id, q, 'a').expect(200);
    await request(ctx.app)
      .post(`/v1/coaching/quiz-attempts/${id}/submit`)
      .set(auth(member.userId))
      .expect(400);
    for (const q of [4, 5]) await answer(id, q, 'b').expect(200);
    const result = await request(ctx.app)
      .post(`/v1/coaching/quiz-attempts/${id}/submit`)
      .set(auth(member.userId))
      .expect(200);
    expect(result.body.result).toMatchObject({
      correct: 3,
      total: 5,
      scorePercent: 60,
      passed: false,
    });
    expect(result.body.result.review[3]).toMatchObject({
      correct: false,
      explanation: 'Because 4',
    });
    await answer(id, 1, 'a').expect(409);

    const retake = await start().expect(201);
    expect(retake.body.attemptId).not.toBe(id);
    for (const q of [1, 2, 3, 4, 5]) await answer(retake.body.attemptId, q, 'a').expect(200);
    const second = await request(ctx.app)
      .post(`/v1/coaching/quiz-attempts/${retake.body.attemptId}/submit`)
      .set(auth(member.userId))
      .expect(200);
    expect(second.body.result).toMatchObject({
      scorePercent: 100,
      passed: true,
      quizAveragePercent: 100,
    });
    await request(ctx.app)
      .get(`/v1/coaching/quiz-attempts/${id}`)
      .set(auth(member.userId))
      .expect(200);
    await request(ctx.app)
      .get(`/v1/coaching/quiz-attempts/${id}`)
      .set(auth(randomUUID()))
      .expect(404);

    const list = await request(ctx.app)
      .get(`/v1/coaching/enrolments/${member.enrolmentId}/quizzes`)
      .set(auth(member.userId))
      .expect(200);
    expect(list.body.stats).toMatchObject({
      total: 1,
      passed: 1,
      averagePercent: 100,
      retakesUsed: 1,
    });

    const results = await request(ctx.app)
      .get(`/v1/admin/coaching/cohorts/${cohort.id}/quiz-results`)
      .set(staff())
      .expect(200);
    expect(results.body.members[0].weeks[0]).toMatchObject({
      week: 1,
      scorePercent: 100,
      passed: true,
      attempts: 2,
    });
  });
});

describe('the dashboard, schedule and calendar', () => {
  it('shows this week, the weeks list and what is coming up', async () => {
    const { member } = await setup();
    ctx.clock.set(new Date(AFTER_CLASS.getTime() + DAY));
    const res = await request(ctx.app)
      .get(`/v1/coaching/enrolments/${member.enrolmentId}`)
      .set(auth(member.userId))
      .expect(200);
    expect(res.body.status).toBe('active');
    expect(res.body.weeks).toHaveLength(12);
    expect(res.body.weeks[0].assignment.status).toBe('due');

    const schedule = await request(ctx.app)
      .get(`/v1/coaching/enrolments/${member.enrolmentId}/schedule`)
      .set(auth(member.userId))
      .expect(200);
    expect(schedule.body.schedule).toBe('Tuesdays · 7:00 PM ET');
    expect(schedule.body.sessions).toHaveLength(12);
  });

  it('gives a private calendar link with classes and due dates', async () => {
    const { member } = await setup();
    const link = await request(ctx.app)
      .post('/v1/coaching/calendar')
      .set(auth(member.userId))
      .expect(200);
    expect(link.body.url).toMatch(/^http:\/\/localhost:8000\/v1\/coaching\/calendar\/[\w-]+\.ics$/);
    expect(link.body.googleUrl).toContain('google.com');
    const path = new URL(link.body.url).pathname;
    const ics = await request(ctx.app).get(path).expect(200);
    expect(ics.headers['content-type']).toContain('text/calendar');
    expect(ics.text).toContain('BEGIN:VCALENDAR');
    expect(ics.text).toContain('Why weight settles in the middle');
    expect(ics.text).toContain('Track your meal timing');
    // A new link replaces the old one.
    await request(ctx.app).post('/v1/coaching/calendar').set(auth(member.userId)).expect(200);
    await request(ctx.app).get(path).expect(404);
    await request(ctx.app).get('/v1/coaching/calendar/bad.ics').expect(400);
  });
});
