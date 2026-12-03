import request from 'supertest';
import { eq } from 'drizzle-orm';
import { assessments, outboxMessages } from '../../db/schema';
import { ConsultationEvents } from '../../shared/events';
import {
  answerAll,
  createTestContext,
  latestEvent,
  migrate,
  startGuest,
  TOLU_ANSWERS,
} from '../../test/helpers';

const ctx = createTestContext();
const { app, db } = ctx;

beforeAll(() => migrate(ctx.database));
afterAll(() => ctx.database.close());

describe('GET /v1/assessment/questions', () => {
  it('lists the 6 online questions in 3 sections, publicly', async () => {
    const res = await request(app).get('/v1/assessment/questions');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(6);
    expect(res.body.sections.map((s: { key: string }) => s.key)).toEqual([
      'goals_body',
      'history_health',
      'eating_habits',
    ]);
    expect(res.body.questions[5]).toMatchObject({
      key: 'emotional_eating',
      allowPreferNotToSay: true,
    });
    expect(res.body.scale.levels).toHaveLength(4);
  });
});

describe('a guest takes the assessment', () => {
  it('start → answer (saved each time) → review → submit → profile', async () => {
    const guest = await startGuest(app);
    expect(guest.token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const first = await request(app)
      .put(`/v1/assessments/${guest.id}/answers/body`)
      .set(guest.headers)
      .send({ value: { heightCm: 170, weightKg: 105, dateOfBirth: '1984-03-14' } });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      skipped: false,
      derived: { bmi: 36.3 },
      progress: { answered: 1, total: 6, nextQuestion: 'main_goal' },
    });
    await answerAll(app, guest.id, guest.headers);

    const review = await request(app).get(`/v1/assessments/${guest.id}`).set(guest.headers);
    expect(review.body).toMatchObject({
      status: 'draft',
      progress: { answered: 6, skipped: 0, nextQuestion: null },
      hasProfile: false,
      claimed: false,
      reference: expect.stringMatching(/^RYH-A-[0-9A-F]{6}$/),
    });
    expect(review.body.answers.map((a: { questionKey: string }) => a.questionKey)).toEqual([
      'main_goal',
      'body',
      'tried_before',
      'high_blood_pressure',
      'late_eating',
      'emotional_eating',
    ]);

    const early = await request(app).get(`/v1/assessments/${guest.id}/profile`).set(guest.headers);
    expect(early.body.code).toBe('assessment_not_submitted');

    const submitted = await request(app)
      .post(`/v1/assessments/${guest.id}/submit`)
      .set(guest.headers);
    expect(submitted.status).toBe(200);
    expect(submitted.body).toMatchObject({ stage: 'preliminary', score: 15, answered: 6 });
    const event = await latestEvent(db, ConsultationEvents.assessmentSubmitted, guest.id);
    expect(event).toMatchObject({
      userId: null,
      level: 'moderate',
      recommendation: 'fit-consultation',
    });

    const profile = await request(app)
      .get(`/v1/assessments/${guest.id}/profile`)
      .set(guest.headers);
    expect(profile.body.level.key).toBe('moderate');

    // Changing an answer after submitting re-scores (Edit on the review page).
    await request(app)
      .put(`/v1/assessments/${guest.id}/answers/late_eating`)
      .set(guest.headers)
      .send({ value: 1 });
    const again = await request(app).get(`/v1/assessments/${guest.id}/profile`).set(guest.headers);
    expect(again.body.score).toBe(12);
    // Submitting again doesn't announce it twice.
    await request(app).post(`/v1/assessments/${guest.id}/submit`).set(guest.headers);
    const events = await db
      .select()
      .from(outboxMessages)
      .where(eq(outboxMessages.type, ConsultationEvents.assessmentSubmitted));
    expect(
      events.filter((e) => (e.payload as { assessmentId: string }).assessmentId === guest.id),
    ).toHaveLength(1);
  });

  it('only the token holder can see it (others get 404)', async () => {
    const guest = await startGuest(app);
    const other = await startGuest(app);
    expect((await request(app).get(`/v1/assessments/${guest.id}`)).status).toBe(404);
    expect(
      (await request(app).get(`/v1/assessments/${guest.id}`).set(other.headers)).body.code,
    ).toBe('assessment_not_found');
    const stranger = ctx.member();
    expect(
      (await request(app).get(`/v1/assessments/${guest.id}`).set(stranger.headers)).status,
    ).toBe(404);
    expect((await request(app).get('/v1/assessments/not-an-id')).status).toBe(400);
  });

  it('checks every answer, skips, "prefer not to say", and keeps call questions for the call', async () => {
    const guest = await startGuest(app);
    const put = (key: string, value: unknown) =>
      request(app)
        .put(`/v1/assessments/${guest.id}/answers/${key}`)
        .set(guest.headers)
        .send({ value });

    expect((await put('main_goal', 'get_rich')).status).toBe(400);
    expect(
      (await put('body', { heightCm: 170, weightKg: 105, dateOfBirth: '2015-01-01' })).body.errors,
    ).toEqual([expect.objectContaining({ field: 'dateOfBirth' })]);
    expect(
      (await put('body', { heightCm: 20, weightKg: 105, dateOfBirth: '1990-02-30' })).status,
    ).toBe(400);
    expect((await put('tried_before', ['nothing_yet', 'keto_low_carb'])).status).toBe(400);
    expect((await put('tried_before', [])).status).toBe(400);
    expect((await put('late_eating', 6)).status).toBe(400);
    expect((await put('no_such_question', 1)).body.code).toBe('question_not_found');
    expect((await put('readiness', 4)).body.code).toBe('question_for_call');
    expect(
      (
        await request(app)
          .put(`/v1/assessments/${guest.id}/answers/main_goal`)
          .set(guest.headers)
          .send({})
      ).status,
    ).toBe(400);

    const bp = await put('high_blood_pressure', { answer: 'no', medication: 'yes_prescribed' });
    expect(bp.body.value).toEqual({ answer: 'no' });
    const skipped = await put('emotional_eating', null);
    expect(skipped.body).toMatchObject({ skipped: true, progress: { answered: 1, skipped: 1 } });

    // Nothing but skips: nothing to score.
    const empty = await startGuest(app);
    await request(app)
      .put(`/v1/assessments/${empty.id}/answers/main_goal`)
      .set(empty.headers)
      .send({ value: null });
    expect(
      (await request(app).post(`/v1/assessments/${empty.id}/submit`).set(empty.headers)).body.code,
    ).toBe('nothing_answered');
  });

  it('PDF download and "Email my profile" (with the PDF, limited per hour)', async () => {
    const guest = await startGuest(app);
    await answerAll(app, guest.id, guest.headers);
    await request(app).post(`/v1/assessments/${guest.id}/submit`).set(guest.headers);

    const pdf = await request(app)
      .get(`/v1/assessments/${guest.id}/profile/pdf`)
      .set(guest.headers)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toMatch(
      /attachment; filename="reclaim-assessment-RYH-A-/,
    );
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');

    const noEmail = await request(app)
      .post(`/v1/assessments/${guest.id}/profile/email`)
      .set(guest.headers)
      .send({});
    expect(noEmail.status).toBe(400);
    const sent = await request(app)
      .post(`/v1/assessments/${guest.id}/profile/email`)
      .set(guest.headers)
      .send({ email: 'tolu@example.com', fullName: 'Tolu Adebayo' });
    expect(sent.status).toBe(202);
    expect(sent.body).toEqual({ sentTo: 'tolu@example.com' });
    const event = await latestEvent(db, ConsultationEvents.profileEmailRequested, guest.id);
    expect(event).toMatchObject({
      email: 'tolu@example.com',
      fullName: 'Tolu Adebayo',
      levelTitle: 'Moderate metabolic-weight pattern',
      attachment: { contentType: 'application/pdf', filename: expect.stringMatching(/\.pdf$/) },
    });
    expect(
      Buffer.from((event!.attachment as { contentBase64: string }).contentBase64, 'base64')
        .subarray(0, 5)
        .toString(),
    ).toBe('%PDF-');
    // The name is kept for the PDF now.
    const row = await db.query.assessments.findFirst({ where: eq(assessments.id, guest.id) });
    expect(row).toMatchObject({ fullName: 'Tolu Adebayo', email: 'tolu@example.com' });

    for (let i = 0; i < 2; i += 1) {
      await request(app)
        .post(`/v1/assessments/${guest.id}/profile/email`)
        .set(guest.headers)
        .send({});
    }
    const limited = await request(app)
      .post(`/v1/assessments/${guest.id}/profile/email`)
      .set(guest.headers)
      .send({});
    expect(limited.status).toBe(429);
    expect(limited.body).toMatchObject({ code: 'too_many_emails', retryAfterSeconds: 3600 });
  });
});

describe('a member takes the assessment', () => {
  it('resumes an unfinished one, can restart, and finds the latest profile', async () => {
    const lee = ctx.member('Lee Owonikoko');
    expect((await request(app).get('/v1/assessments/latest').set(lee.headers)).status).toBe(404);
    const first = await request(app).post('/v1/assessments').set(lee.headers).send({});
    expect(first.status).toBe(201);
    expect(first.body.guestToken).toBeUndefined();
    const id = first.body.assessment.id as string;

    const resumed = await request(app).post('/v1/assessments').set(lee.headers);
    expect(resumed.status).toBe(200);
    expect(resumed.body.assessment.id).toBe(id);

    await answerAll(app, id, lee.headers);
    await request(app).post(`/v1/assessments/${id}/submit`).set(lee.headers);
    const latest = await request(app).get('/v1/assessments/latest').set(lee.headers);
    expect(latest.body).toMatchObject({ assessment: { id }, profile: { score: 15 } });

    // Email goes to the account address, whatever the body says.
    const sent = await request(app)
      .post(`/v1/assessments/${id}/profile/email`)
      .set(lee.headers)
      .send({ email: 'someone@else.com' });
    expect(sent.body.sentTo).toBe(lee.email);
    expect(await latestEvent(db, ConsultationEvents.profileEmailRequested, id)).toMatchObject({
      userId: lee.id,
      fullName: 'Lee Owonikoko',
    });

    const fresh = await request(app)
      .post('/v1/assessments')
      .set(lee.headers)
      .send({ restart: true });
    expect(fresh.status).toBe(201);
    expect(fresh.body.assessment.id).not.toBe(id);
    const list = await request(app).get('/v1/assessments').set(lee.headers);
    expect(list.body.assessments).toHaveLength(2);
    expect(list.body.assessments[1]).toMatchObject({ id, status: 'submitted', score: 15 });
  });

  it('claims a guest assessment after signing up; the guest token stops working', async () => {
    const guest = await startGuest(app);
    await answerAll(app, guest.id, guest.headers);
    const tolu = ctx.member();

    const missing = await request(app).post(`/v1/assessments/${guest.id}/claim`).set(tolu.headers);
    expect(missing.body.code).toBe('guest_token_required');
    const wrong = await request(app)
      .post(`/v1/assessments/${guest.id}/claim`)
      .set(tolu.headers)
      .set('x-assessment-token', 'nope');
    expect(wrong.status).toBe(404);

    const claimed = await request(app)
      .post(`/v1/assessments/${guest.id}/claim`)
      .set(tolu.headers)
      .set(guest.headers);
    expect(claimed.status).toBe(200);
    expect(claimed.body.claimed).toBe(true);
    expect((await request(app).get(`/v1/assessments/${guest.id}`).set(guest.headers)).status).toBe(
      404,
    );
    expect((await request(app).get(`/v1/assessments/${guest.id}`).set(tolu.headers)).status).toBe(
      200,
    );
    const row = await db.query.assessments.findFirst({ where: eq(assessments.id, guest.id) });
    expect(row).toMatchObject({ userId: tolu.id, fullName: 'Tolu Adebayo', email: tolu.email });
  });

  it('staff tokens use the admin endpoints instead', async () => {
    const admin = ctx.staff(['consultations:read']);
    expect((await request(app).post('/v1/assessments').set(admin.headers)).status).toBe(403);
    expect((await request(app).get('/v1/assessments/latest')).status).toBe(401);
  });
});

describe("Dr. Dieter's side", () => {
  const prepared = async () => {
    const tolu = ctx.member();
    const start = await request(app).post('/v1/assessments').set(tolu.headers);
    const id = start.body.assessment.id as string;
    await answerAll(app, id, tolu.headers, TOLU_ANSWERS);
    await request(app).post(`/v1/assessments/${id}/submit`).set(tolu.headers);
    return { tolu, id };
  };

  it('records the call answers, completes the profile, and locks member edits', async () => {
    const { tolu, id } = await prepared();
    const reader = ctx.staff(['consultations:read']);
    const doctor = ctx.staff(['consultations:read', 'consultations:manage']);

    const questions = await request(app).get('/v1/admin/assessment/questions').set(reader.headers);
    expect(questions.body.questions).toHaveLength(12);
    const list = await request(app)
      .get('/v1/admin/assessments')
      .query({ userId: tolu.id })
      .set(reader.headers);
    expect(list.body).toMatchObject({
      total: 1,
      assessments: [{ id, status: 'submitted', level: 'moderate' }],
    });
    const detail = await request(app).get(`/v1/admin/assessments/${id}`).set(reader.headers);
    expect(detail.body.callQuestionsOpen).toEqual([
      'measurements',
      'energy_crashes',
      'lifestyle',
      'life_stage',
      'blood_sugar_history',
      'readiness',
    ]);

    const call = {
      measurements: { waistCm: 108, goalWeightKg: 85 },
      energy_crashes: 4,
      lifestyle: { activity: 'low', sleepHours: 6, stress: 'high' },
      life_stage: 'none',
      blood_sugar_history: 'normal',
      readiness: 4,
    };
    const forbidden = await request(app)
      .put(`/v1/admin/assessments/${id}/answers/readiness`)
      .set(reader.headers)
      .send({ value: 4 });
    expect(forbidden.status).toBe(403);
    for (const [key, value] of Object.entries(call)) {
      const res = await request(app)
        .put(`/v1/admin/assessments/${id}/answers/${key}`)
        .set(doctor.headers)
        .send({ value });
      expect(res.status).toBe(200);
    }
    // Already submitted: the profile follows the new answers (all 12 answered now).
    const midway = await request(app).get(`/v1/assessments/${id}/profile`).set(tolu.headers);
    expect(midway.body).toMatchObject({ answered: 12, stage: 'complete' });

    const done = await request(app)
      .post(`/v1/admin/assessments/${id}/complete`)
      .set(doctor.headers);
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ stage: 'complete', readiness: { score: 4 } });
    expect(await latestEvent(db, ConsultationEvents.assessmentCompleted, id)).toMatchObject({
      userId: tolu.id,
    });
    const locked = await request(app)
      .put(`/v1/assessments/${id}/answers/late_eating`)
      .set(tolu.headers)
      .send({ value: 2 });
    expect(locked.body.code).toBe('assessment_completed');
    // Staff can still correct it; the profile stays complete.
    await request(app)
      .put(`/v1/admin/assessments/${id}/answers/late_eating`)
      .set(doctor.headers)
      .send({ value: 2 });
    const after = await request(app).get(`/v1/assessments/${id}/profile`).set(tolu.headers);
    expect(after.body.stage).toBe('complete');

    const pdf = await request(app)
      .get(`/v1/admin/assessments/${id}/profile/pdf`)
      .set(reader.headers);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
  });

  it('refuses members, unknown assessments and empty ones', async () => {
    const doctor = ctx.staff(['consultations:read', 'consultations:manage']);
    const member = ctx.member();
    expect((await request(app).get('/v1/admin/assessments').set(member.headers)).status).toBe(403);
    expect(
      (
        await request(app)
          .get('/v1/admin/assessments/00000000-0000-4000-8000-000000000000')
          .set(doctor.headers)
      ).body.code,
    ).toBe('assessment_not_found');
    expect(
      (
        await request(app)
          .post('/v1/admin/assessments/00000000-0000-4000-8000-000000000000/complete')
          .set(doctor.headers)
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .put('/v1/admin/assessments/00000000-0000-4000-8000-000000000000/answers/readiness')
          .set(doctor.headers)
          .send({ value: 3 })
      ).status,
    ).toBe(404);
    const guest = await startGuest(app);
    expect(
      (await request(app).post(`/v1/admin/assessments/${guest.id}/complete`).set(doctor.headers))
        .body.code,
    ).toBe('nothing_answered');
    const page = await request(app)
      .get('/v1/admin/assessments')
      .query({ status: 'draft', limit: 1 })
      .set(doctor.headers);
    expect(page.body.assessments).toHaveLength(1);
  });
});

describe('clean-up', () => {
  it('deletes old guest assessments and empties sent profile emails', async () => {
    const guest = await startGuest(app);
    await answerAll(app, guest.id, guest.headers);
    await request(app).post(`/v1/assessments/${guest.id}/submit`).set(guest.headers);
    await request(app)
      .post(`/v1/assessments/${guest.id}/profile/email`)
      .set(guest.headers)
      .send({ email: 'x@example.com' });
    await db.update(outboxMessages).set({ publishedAt: new Date(Date.now() - 2 * 86_400_000) });

    const later = new Date(Date.now() + 31 * 86_400_000);
    const result = await ctx.services.jobs.runOnce(later);
    expect(result.deletedGuestAssessments).toBeGreaterThanOrEqual(1);
    expect(result.emptiedEvents).toBeGreaterThanOrEqual(1);
    expect(
      await db.query.assessments.findFirst({ where: eq(assessments.id, guest.id) }),
    ).toBeUndefined();
    expect(
      await latestEvent(db, ConsultationEvents.profileEmailRequested, guest.id),
    ).toBeUndefined();
    // Members' assessments are kept.
    const again = await ctx.services.jobs.runOnce(later);
    expect(again.emptiedEvents).toBe(0);
  });
});
