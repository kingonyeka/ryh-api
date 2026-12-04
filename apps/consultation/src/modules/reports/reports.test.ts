import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import { eq, inArray } from 'drizzle-orm';
import { bookings, clinicians, outboxMessages, reports } from '../../db/schema';
import { ConsultationEvents } from '../../shared/events';
import { answerAll, createTestContext, migrate, startGuest } from '../../test/helpers';
import type { FakeRooms } from '../visits/video';
import type { FakeNoteWriter } from './note-writer';

const SECRET = Buffer.from('daily-webhook-secret-for-tests').toString('base64');
const ctx = createTestContext({ dailyWebhookSecret: SECRET });
const { app, db } = ctx;
const writer = ctx.services.writer as FakeNoteWriter;
const video = ctx.services.video as FakeRooms;
const MIN = 60_000;
const created: string[] = [];

beforeAll(async () => {
  await migrate(ctx.database);
  await db.delete(bookings);
});
afterEach(async () => {
  if (created.length) {
    await db.update(bookings).set({ status: 'cancelled' }).where(inArray(bookings.id, created));
    created.length = 0;
  }
});
afterAll(() => ctx.database.close());

const VTT = `WEBVTT

1
00:00:01.000 --> 00:00:04.000
<v Dr. Dieter>How are you sleeping?</v>

2
00:00:04.500 --> 00:00:08.000
<v Tolu>About six hours. My waist is 98 cm.</v>

3
00:00:08.500 --> 00:00:09.000
<v Tolu>And I'm stressed at work.</v>
`;

/** A visit that has just ended, with Tolu's assessment, for a new member. */
async function endedVisit(consent: boolean | null = true) {
  const who = ctx.member();
  const guest = await startGuest(app);
  await answerAll(app, guest.id, guest.headers);
  await request(app).post(`/v1/assessments/${guest.id}/submit`).set(guest.headers).expect(200);
  const clinician = await db.query.clinicians.findFirst({
    where: eq(clinicians.displayName, 'Dr. Dieter'),
  });
  const startsAt = new Date(Date.now() - (created.length + 1) * 45 * MIN);
  const [row] = await db
    .insert(bookings)
    .values({
      reference: `BK-R${randomUUID().slice(0, 5).toUpperCase()}`,
      userId: who.id,
      clinicianId: clinician!.id,
      visitType: 'fit',
      startsAt,
      endsAt: new Date(startsAt.getTime() + 30 * MIN),
      timeZone: 'America/Chicago',
      fullName: 'Tolu Adebayo',
      email: who.email,
      status: 'confirmed',
      visitState: 'in_progress',
      transcriptConsent: consent,
      roomName: `ryh-test-${randomUUID().slice(0, 8)}`,
      roomUrl: 'https://example.test/room',
      assessmentId: guest.id,
      confirmedAt: new Date(),
    })
    .returning();
  created.push(row!.id);
  const dr = ctx.staff(['consultations:read', 'visits:conduct']);
  await request(app).post(`/v1/admin/visits/${row!.id}/complete`).set(dr.headers).expect(200);
  return { booking: row!, who, dr, assessmentId: guest.id };
}

const signed = (body: unknown, secret = SECRET) => {
  const raw = JSON.stringify(body);
  const ts = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', Buffer.from(secret, 'base64'))
    .update(`${ts}.${raw}`)
    .digest('base64');
  return request(app)
    .post('/v1/webhooks/daily')
    .set('content-type', 'application/json')
    .set('x-webhook-timestamp', ts)
    .set('x-webhook-signature', signature)
    .send(raw);
};

describe('after the call: transcript → AI draft → review → publish', () => {
  it('drafts from the transcript, Dr. Dieter confirms the answers, edits, publishes', async () => {
    const { booking, who, dr, assessmentId } = await endedVisit();
    const report = `/v1/admin/visits/${booking.id}/report`;

    const empty = await request(app).get(report).set(dr.headers);
    expect(empty.body).toMatchObject({
      status: 'awaiting_transcript',
      transcript: { available: false },
      content: null,
    });
    expect((await request(app).post(`${report}/draft`).set(dr.headers)).body.code).toBe(
      'nothing_to_draft',
    );
    expect((await request(app).post(`${report}/publish`).set(dr.headers)).body.code).toBe(
      'report_not_ready',
    );

    // Dr. Dieter's notes, then the transcript (pasted as WebVTT).
    await request(app)
      .put(`${report}/notes`)
      .set(dr.headers)
      .send({ clinicianNotes: 'Agreed: protein breakfast, walk after dinner.' })
      .expect(200);
    const pasted = await request(app)
      .put(`/v1/admin/visits/${booking.id}/transcript`)
      .set(dr.headers)
      .send({ text: VTT });
    expect(pasted.body.status).toBe('drafting');
    expect(pasted.body.transcript).toMatchObject({ available: true, source: 'manual' });
    expect(pasted.body.transcript.text).toBe(
      "Dr. Dieter: How are you sleeping?\nTolu: About six hours. My waist is 98 cm. And I'm stressed at work.",
    );

    await ctx.services.reports.idle();
    const drafted = await request(app).get(report).set(dr.headers);
    expect(drafted.body).toMatchObject({
      status: 'draft_ready',
      draft: { model: 'fake', attempts: 1, error: null },
      content: { summary: expect.stringContaining('Tolu'), recommendation: { offerSlug: 'none' } },
      privateNotes: expect.stringContaining('protein breakfast'),
    });
    expect(drafted.body.draft.callAnswers).toEqual([
      expect.objectContaining({
        questionKey: 'measurements',
        value: { waistCm: 98 },
        valid: true,
        summary: 'Waist 98 cm · blood pressure not measured yet',
        evidence: 'waist 98',
      }),
    ]);
    // What the AI was given: the assessment, the open call questions, notes and transcript.
    const input = writer.inputs.at(-1)!;
    expect(input.memberFirstName).toBe('Tolu');
    expect(input.assessment).toContain('Profile: ');
    expect(input.openQuestions).toContain('- measurements:');
    expect(input.openQuestions).not.toContain('main_goal');
    expect(input.clinicianNotes).toContain('protein breakfast');

    // Confirm the six call answers: the assessment is complete, 12 of 12.
    const wrong = await request(app)
      .post(`${report}/answers`)
      .set(dr.headers)
      .send({ answers: [{ questionKey: 'main_goal', value: 'lose_weight' }] });
    expect(wrong.body.code).toBe('not_a_call_question');
    const applied = await request(app)
      .post(`${report}/answers`)
      .set(dr.headers)
      .send({
        answers: [
          { questionKey: 'measurements', value: { waistCm: 98, bloodPressure: '138/88' } },
          { questionKey: 'energy_crashes', value: 4 },
          { questionKey: 'lifestyle', value: { activity: 'low', sleepHours: 6, stress: 'high' } },
          { questionKey: 'life_stage', value: 'none' },
          { questionKey: 'blood_sugar_history', value: 'not_checked' },
          { questionKey: 'readiness', value: 4 },
        ],
      });
    expect(applied.status).toBe(200);
    expect(applied.body.profile).toMatchObject({ answered: 12, total: 12, stage: 'complete' });
    const assessment = await request(app)
      .get(`/v1/admin/assessments/${assessmentId}`)
      .set(ctx.staff(['consultations:read']).headers);
    expect(assessment.body.callQuestionsOpen).toEqual([]);

    // Dr. Dieter edits, then publishes.
    const content = {
      ...drafted.body.content,
      summary: 'Thanks for a great call, Tolu. Small, steady changes first.',
      recommendation: { offerSlug: '12-week-reset', reason: 'We agreed the Reset fits.' },
      followUp: 'Check in after 4 weeks.',
    };
    expect(
      (
        await request(app)
          .put(report)
          .set(dr.headers)
          .send({ content: { summary: '' } })
      ).status,
    ).toBe(400);
    const edited = await request(app).put(report).set(dr.headers).send({ content });
    expect(edited.body.content.summary).toBe(content.summary);
    expect(edited.body.draft.callAnswers).toHaveLength(1);
    // Nothing for the member until it's published.
    expect((await request(app).get('/v1/reports').set(who.headers)).body.reports).toEqual([]);
    expect((await request(app).get(`/v1/reports/${edited.body.id}`).set(who.headers)).status).toBe(
      404,
    );

    const published = await request(app).post(`${report}/publish`).set(dr.headers);
    expect(published.body).toMatchObject({ status: 'published', publishedAt: expect.any(String) });
    expect((await request(app).post(`${report}/publish`).set(dr.headers)).body.status).toBe(
      'published',
    );
    const events = (
      await db
        .select()
        .from(outboxMessages)
        .where(eq(outboxMessages.type, ConsultationEvents.reportPublished))
    ).filter((e) => (e.payload as { bookingId: string }).bookingId === booking.id);
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).not.toHaveProperty('content');
    expect((await request(app).put(report).set(dr.headers).send({ content })).body.code).toBe(
      'report_published',
    );
    expect(
      (
        await request(app)
          .put(`/v1/admin/visits/${booking.id}/transcript`)
          .set(dr.headers)
          .send({ text: 'A second transcript, far too late to use.' })
      ).body.code,
    ).toBe('report_published');

    // The member: list, read (no private notes), PDF; nobody else.
    const list = await request(app).get('/v1/reports').set(who.headers);
    expect(list.body.reports).toEqual([
      expect.objectContaining({
        id: published.body.id,
        summary: content.summary,
        visitName: 'Metabolic Reset Fit Consultation',
      }),
    ]);
    const read = await request(app).get(`/v1/reports/${published.body.id}`).set(who.headers);
    expect(read.body.content).toMatchObject({ followUp: 'Check in after 4 weeks.' });
    expect(read.body).not.toHaveProperty('privateNotes');
    expect(JSON.stringify(read.body)).not.toContain('protein breakfast, walk');
    const pdf = await request(app)
      .get(`/v1/reports/${published.body.id}/pdf`)
      .set(who.headers)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toContain(`Reclaim-report-${booking.reference}.pdf`);
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    expect(
      (await request(app).get(`/v1/reports/${published.body.id}`).set(ctx.member().headers)).status,
    ).toBe(404);

    // The queue, and the transcript deleted after the retention period.
    const queue = await request(app)
      .get('/v1/admin/reports')
      .set(dr.headers)
      .query({ status: 'published' });
    expect(queue.body.reports).toContainEqual(expect.objectContaining({ bookingId: booking.id }));
    const in100days = new Date(Date.now() + 100 * 24 * 60 * MIN);
    expect(await ctx.services.reports.purgeTranscripts(in100days)).toBeGreaterThanOrEqual(1);
    const after = await request(app).get(report).set(dr.headers);
    expect(after.body.transcript).toMatchObject({
      available: false,
      deletedAt: expect.any(String),
    });
  });

  it('retries a failed draft, then gives up; Dr. Dieter can try again', async () => {
    const { booking, dr } = await endedVisit();
    const report = `/v1/admin/visits/${booking.id}/report`;
    writer.failNext = 3;
    await request(app)
      .put(`${report}/notes`)
      .set(dr.headers)
      .send({ clinicianNotes: 'Short call.' })
      .expect(200);
    await request(app).post(`${report}/draft`).set(dr.headers).expect(202);
    await ctx.services.reports.idle();
    const first = await request(app).get(report).set(dr.headers);
    expect(first.body).toMatchObject({
      status: 'drafting',
      draft: { attempts: 1, error: 'Fake writer told to fail' },
    });
    // Not straight away…
    expect(await ctx.services.reports.runPendingDrafts()).toBe(0);
    // …but on the next job runs.
    const later = (n: number) => new Date(Date.now() + n * 2 * MIN);
    await ctx.services.reports.runPendingDrafts(later(1));
    await db
      .update(reports)
      .set({ draftStartedAt: new Date(0) })
      .where(eq(reports.bookingId, booking.id));
    await ctx.services.reports.runPendingDrafts(later(2));
    expect((await request(app).get(report).set(dr.headers)).body).toMatchObject({
      status: 'draft_failed',
      draft: { attempts: 3 },
    });
    await request(app).post(`${report}/draft`).set(dr.headers).expect(202);
    await ctx.services.reports.idle();
    expect((await request(app).get(report).set(dr.headers)).body.status).toBe('draft_ready');
  });

  it('staff rules', async () => {
    const { booking } = await endedVisit();
    const reader = ctx.staff(['consultations:read']);
    expect(
      (await request(app).get(`/v1/admin/visits/${booking.id}/report`).set(reader.headers)).status,
    ).toBe(200);
    expect(
      (await request(app).post(`/v1/admin/visits/${booking.id}/report/draft`).set(reader.headers))
        .status,
    ).toBe(403);
    expect(
      (await request(app).get(`/v1/admin/visits/${randomUUID()}/report`).set(reader.headers)).body
        .code,
    ).toBe('booking_not_found');
    // A visit that hasn't started has no report yet.
    const [future] = await db
      .update(bookings)
      .set({ visitState: 'scheduled' })
      .where(eq(bookings.id, booking.id))
      .returning();
    await db.delete(reports).where(eq(reports.bookingId, future!.id));
    expect(
      (await request(app).get(`/v1/admin/visits/${booking.id}/report`).set(reader.headers)).body
        .code,
    ).toBe('visit_not_started');
  });
});

describe('Daily webhook', () => {
  it('checks the signature, downloads the transcript (with consent only), once', async () => {
    const { booking, dr } = await endedVisit(true);
    expect((await signed({ test: 'test' })).body).toEqual({ ok: true });
    expect((await signed({ test: 'test' }, Buffer.from('wrong').toString('base64'))).status).toBe(
      401,
    );
    video.transcripts.set('tr-1', VTT);
    const event = {
      version: '1.1.0',
      type: 'transcript.ready-to-download',
      id: `evt-${randomUUID()}`,
      payload: { id: 'tr-1', room_name: booking.roomName, status: 't_finished' },
      event_ts: Date.now() / 1000,
    };
    expect((await signed(event)).body).toEqual({ ok: true });
    expect((await signed(event)).body).toEqual({ duplicate: true });
    const report = await request(app).get(`/v1/admin/visits/${booking.id}/report`).set(dr.headers);
    expect(report.body.transcript).toMatchObject({ available: true, source: 'daily' });
    expect(['drafting', 'draft_ready']).toContain(report.body.status);

    // Without consent the transcript is dropped.
    const { booking: noConsent, dr: dr2 } = await endedVisit(false);
    video.transcripts.set('tr-2', VTT);
    await signed({
      ...event,
      id: `evt-${randomUUID()}`,
      payload: { id: 'tr-2', room_name: noConsent.roomName },
    }).expect(200);
    expect(
      (await request(app).get(`/v1/admin/visits/${noConsent.id}/report`).set(dr2.headers)).body
        .transcript.available,
    ).toBe(false);

    // Unknown rooms and other events are acknowledged.
    expect(
      (
        await signed({
          ...event,
          id: `evt-${randomUUID()}`,
          payload: { id: 'x', room_name: 'nope' },
        })
      ).body,
    ).toEqual({ ok: true });
    expect(
      (
        await signed({
          type: 'recording.ready-to-download',
          id: `evt-${randomUUID()}`,
          payload: {},
        })
      ).body,
    ).toEqual({ ok: true });
    expect((await signed({ type: 'meeting.started' })).body).toEqual({ ignored: true });
    // Daily down: 502, so Daily retries.
    expect(
      (
        await signed({
          ...event,
          id: `evt-${randomUUID()}`,
          payload: { id: 'missing', room_name: booking.roomName },
        })
      ).status,
    ).toBe(502);
  });

  it('answers 503 until the secret is set', async () => {
    const other = createTestContext();
    const res = await request(other.app).post('/v1/webhooks/daily').send({ test: 'test' });
    expect(res.status).toBe(503);
    await other.database.close();
  });
});
