import { and, asc, eq, inArray } from 'drizzle-orm';
import { badRequest, conflict, notFound } from '@ryh/http';
import {
  assignments,
  cohortSessions,
  enrolments,
  submissions,
  type Assignment,
  type Cohort,
  type Enrolment,
  type Submission,
} from '../../db/schema';
import { type Ctx } from '../../shared/context';
import { CoachingEvents } from '../../shared/events';
import { enqueueEvent } from '../../shared/outbox';
import { weekDates, weeklyClasses } from '../../shared/timeline';
import { fileView, MEMBER_KINDS, storeFile } from '../../storage/private-files';
import type { EnrolmentService } from '../enrolments/enrolment.service';

/** Files per assignment ("Attach your log"). */
const MAX_FILES = 5;
const HOUR = 3_600_000;

export type AssignmentState = 'opens_with_week' | 'open' | 'draft' | 'submitted' | 'reviewed';

/** The weekly assignments: drafts, uploads, submitting, and Dr. Dieter's written feedback. */
export class AssignmentService {
  constructor(
    private readonly ctx: Ctx,
    private readonly enrolments: EnrolmentService,
  ) {}

  /** Week → its class and the one before (for the dates). */
  private async weeks(cohort: Cohort) {
    const sessions = await this.ctx.db
      .select()
      .from(cohortSessions)
      .where(eq(cohortSessions.cohortId, cohort.id));
    const classes = weeklyClasses(sessions);
    return new Map(
      classes.map((s, i) => [s.week, weekDates(s, classes[i - 1], cohort.timeZone)] as const),
    );
  }

  private state(
    dates: ReturnType<typeof weekDates> | undefined,
    submission: Submission | undefined,
  ): AssignmentState {
    if (submission?.status === 'reviewed') return 'reviewed';
    if (submission?.status === 'submitted') return 'submitted';
    if (!dates || dates.opensAt > this.ctx.now()) return 'opens_with_week';
    return submission ? 'draft' : 'open';
  }

  /** The Assignments tab: every week's assignment with its state, and "Your progress". */
  async list(enrolmentId: string, userId: string) {
    const { enrolment, cohort } = await this.enrolments.forMember(enrolmentId, userId, {
      allowPaused: true,
    });
    const [rows, dates, mine] = await Promise.all([
      this.ctx.db
        .select()
        .from(assignments)
        .where(eq(assignments.programId, cohort.programId))
        .orderBy(asc(assignments.week)),
      this.weeks(cohort),
      this.ctx.db.select().from(submissions).where(eq(submissions.enrolmentId, enrolment.id)),
    ]);
    const items = rows.map((a) => {
      const d = dates.get(a.week);
      const s = mine.find((x) => x.assignmentId === a.id);
      return {
        week: a.week,
        title: a.title,
        minutes: a.minutes,
        opensAt: d?.opensAt ?? null,
        dueAt: d?.assignmentDueAt ?? null,
        state: this.state(d, s),
        submittedAt: s?.submittedAt ?? null,
        reviewedAt: s?.reviewedAt ?? null,
        late: Boolean(s?.submittedAt && d && s.submittedAt > d.assignmentDueAt),
      };
    });
    const submitted = items.filter((i) => i.state === 'submitted' || i.state === 'reviewed');
    const reviewTimes = mine
      .filter((s) => s.reviewedAt && s.submittedAt)
      .map((s) => (s.reviewedAt!.getTime() - s.submittedAt!.getTime()) / HOUR);
    const now = this.ctx.now();
    const next = items.find((i) => (i.state === 'open' || i.state === 'draft') && i.dueAt);
    return {
      assignments: items,
      dueThisWeek: items.filter((i) => i.state === 'open' || i.state === 'draft'),
      stats: {
        total: items.length,
        submitted: submitted.length,
        reviewed: items.filter((i) => i.state === 'reviewed').length,
        onTime: submitted.filter((i) => !i.late).length,
        averageReviewHours: reviewTimes.length
          ? Math.round(reviewTimes.reduce((a, b) => a + b, 0) / reviewTimes.length)
          : null,
        nextDueAt: next?.dueAt ?? items.find((i) => i.dueAt && i.dueAt > now)?.dueAt ?? null,
      },
    };
  }

  private async load(enrolmentId: string, userId: string, week: number) {
    const { enrolment, cohort } = await this.enrolments.forMember(enrolmentId, userId);
    const assignment = await this.ctx.db.query.assignments.findFirst({
      where: and(eq(assignments.programId, cohort.programId), eq(assignments.week, week)),
    });
    if (!assignment) throw notFound('No assignment for that week', 'assignment_not_found');
    const dates = (await this.weeks(cohort)).get(week);
    const submission = await this.ctx.db.query.submissions.findFirst({
      where: and(
        eq(submissions.assignmentId, assignment.id),
        eq(submissions.enrolmentId, enrolment.id),
      ),
    });
    return { enrolment, cohort, assignment, dates, submission };
  }

  private async submissionView(s: Submission | undefined) {
    if (!s) return null;
    return {
      id: s.id,
      status: s.status,
      answers: s.answers,
      files: await Promise.all(s.files.map((f) => fileView(this.ctx.files, f))),
      submittedAt: s.submittedAt,
      feedback: s.feedback,
      focusNext: s.focusNext,
      reviewerName: s.reviewerName,
      reviewedAt: s.reviewedAt,
      updatedAt: s.updatedAt,
    };
  }

  private async detailView(
    assignment: Assignment,
    dates: ReturnType<typeof weekDates> | undefined,
    submission: Submission | undefined,
  ) {
    return {
      week: assignment.week,
      title: assignment.title,
      instructions: assignment.instructions,
      questions: assignment.questions,
      lookFor: assignment.lookFor,
      minutes: assignment.minutes,
      template: assignment.template ? await fileView(this.ctx.files, assignment.template) : null,
      opensAt: dates?.opensAt ?? null,
      dueAt: dates?.assignmentDueAt ?? null,
      state: this.state(dates, submission),
      reviewWithinHours: 48,
      submission: await this.submissionView(submission),
    };
  }

  /** The assignment page: instructions, the template, and the member's draft or feedback. */
  async detail(enrolmentId: string, userId: string, week: number) {
    const { assignment, dates, submission } = await this.load(enrolmentId, userId, week);
    return this.detailView(assignment, dates, submission);
  }

  /** A draft the member can change until they submit (open from the end of that week's class). */
  private async editable(enrolmentId: string, userId: string, week: number) {
    const loaded = await this.load(enrolmentId, userId, week);
    if (!loaded.dates || loaded.dates.opensAt > this.ctx.now()) {
      throw conflict('This assignment opens after the live class', 'assignment_not_open');
    }
    if (loaded.submission && loaded.submission.status !== 'draft') {
      throw conflict('Already submitted', 'already_submitted');
    }
    return loaded;
  }

  private async draft(
    enrolment: Enrolment,
    assignment: Assignment,
    existing: Submission | undefined,
  ) {
    if (existing) return existing;
    const [row] = await this.ctx.db
      .insert(submissions)
      .values({ assignmentId: assignment.id, enrolmentId: enrolment.id, userId: enrolment.userId! })
      .onConflictDoNothing()
      .returning();
    return (
      row ??
      (await this.ctx.db.query.submissions.findFirst({
        where: and(
          eq(submissions.assignmentId, assignment.id),
          eq(submissions.enrolmentId, enrolment.id),
        ),
      }))!
    );
  }

  /** "Save draft" (also saved as they type). */
  async saveDraft(
    enrolmentId: string,
    userId: string,
    week: number,
    answers: Record<string, string>,
  ) {
    const { enrolment, assignment, dates, submission } = await this.editable(
      enrolmentId,
      userId,
      week,
    );
    const keys = new Set(assignment.questions.map((q) => q.key));
    const unknown = Object.keys(answers).filter((k) => !keys.has(k));
    if (unknown.length)
      throw badRequest(`Unknown question: ${unknown.join(', ')}`, undefined, 'unknown_question');
    const row = await this.draft(enrolment, assignment, submission);
    const [saved] = await this.ctx.db
      .update(submissions)
      .set({ answers: { ...row.answers, ...answers } })
      .where(eq(submissions.id, row.id))
      .returning();
    return this.detailView(assignment, dates, saved);
  }

  /** "Attach your log": PDF, JPG or PNG up to 10 MB. */
  async addFile(
    enrolmentId: string,
    userId: string,
    week: number,
    upload: { buffer: Buffer; originalname: string },
  ) {
    const { enrolment, assignment, submission } = await this.editable(enrolmentId, userId, week);
    const row = await this.draft(enrolment, assignment, submission);
    if (row.files.length >= MAX_FILES) throw conflict(`Up to ${MAX_FILES} files`, 'too_many_files');
    const file = await storeFile(this.ctx.files, `submissions/${userId}`, upload, MEMBER_KINDS);
    await this.ctx.db
      .update(submissions)
      .set({ files: [...row.files, file] })
      .where(eq(submissions.id, row.id));
    return fileView(this.ctx.files, file);
  }

  async removeFile(enrolmentId: string, userId: string, week: number, fileId: string) {
    const { submission } = await this.editable(enrolmentId, userId, week);
    const file = submission?.files.find((f) => f.id === fileId);
    if (!submission || !file) throw notFound('No such file', 'file_not_found');
    await this.ctx.db
      .update(submissions)
      .set({ files: submission.files.filter((f) => f.id !== fileId) })
      .where(eq(submissions.id, submission.id));
    await this.ctx.files.delete(file.key).catch(() => undefined);
  }

  /** "Submit assignment": every question answered. Late is fine ("just mention why"). */
  async submit(enrolmentId: string, userId: string, week: number) {
    const { assignment, dates, submission } = await this.editable(enrolmentId, userId, week);
    const missing = assignment.questions.filter((q) => !submission?.answers[q.key]?.trim());
    if (!submission || missing.length) {
      throw badRequest(
        'Answer every question before submitting',
        missing.map((q) => ({ field: `answers.${q.key}`, message: 'Required' })),
        'answers_missing',
      );
    }
    const [row] = await this.ctx.db
      .update(submissions)
      .set({ status: 'submitted', submittedAt: this.ctx.now() })
      .where(and(eq(submissions.id, submission.id), eq(submissions.status, 'draft')))
      .returning();
    return this.detailView(assignment, dates, row);
  }

  // ── staff ────────────────────────────────────────────────────────────────────────────────

  /** Dr. Dieter's queue: submitted and waiting for feedback (oldest first), or reviewed. */
  async queue(status: 'submitted' | 'reviewed', cohortId?: string) {
    const rows = await this.ctx.db
      .select({ s: submissions, a: assignments, e: enrolments })
      .from(submissions)
      .innerJoin(assignments, eq(assignments.id, submissions.assignmentId))
      .innerJoin(enrolments, eq(enrolments.id, submissions.enrolmentId))
      .where(
        and(
          eq(submissions.status, status),
          cohortId ? eq(enrolments.cohortId, cohortId) : undefined,
        ),
      )
      .orderBy(asc(submissions.submittedAt))
      .limit(200);
    return {
      submissions: rows.map(({ s, a, e }) => ({
        id: s.id,
        week: a.week,
        title: a.title,
        cohortId: e.cohortId,
        enrolmentId: e.id,
        userId: s.userId,
        displayName: e.displayName,
        submittedAt: s.submittedAt,
        reviewedAt: s.reviewedAt,
        files: s.files.length,
      })),
    };
  }

  private async submission(id: string) {
    const row = await this.ctx.db.query.submissions.findFirst({ where: eq(submissions.id, id) });
    if (!row) throw notFound('Submission not found', 'submission_not_found');
    const assignment = (await this.ctx.db.query.assignments.findFirst({
      where: eq(assignments.id, row.assignmentId),
    }))!;
    const enrolment = (await this.ctx.db.query.enrolments.findFirst({
      where: eq(enrolments.id, row.enrolmentId),
    }))!;
    return { row, assignment, enrolment };
  }

  async staffView(id: string) {
    const { row, assignment, enrolment } = await this.submission(id);
    return {
      ...(await this.submissionView(row)),
      week: assignment.week,
      title: assignment.title,
      questions: assignment.questions,
      lookFor: assignment.lookFor,
      member: {
        enrolmentId: enrolment.id,
        userId: enrolment.userId,
        displayName: enrolment.displayName,
      },
    };
  }

  /** "Feedback from Dr. Dieter" (and the focus for next week); the member is told. */
  async review(
    id: string,
    reviewer: { id: string; name: string },
    input: { feedback: string; focusNext?: string | undefined },
  ) {
    const { row, assignment, enrolment } = await this.submission(id);
    await this.ctx.db.transaction(async (tx) => {
      if (row.status === 'draft') throw conflict('Not submitted yet', 'not_submitted');
      const first = row.status === 'submitted';
      const [updated] = await tx
        .update(submissions)
        .set({
          status: 'reviewed' as const,
          feedback: input.feedback,
          focusNext: input.focusNext ?? null,
          reviewerId: reviewer.id,
          reviewerName: reviewer.name,
          reviewedAt: first ? this.ctx.now() : row.reviewedAt,
        })
        .where(eq(submissions.id, id))
        .returning();
      if (first && updated) {
        await enqueueEvent(tx, CoachingEvents.assignmentReviewed, {
          userId: row.userId,
          enrolmentId: enrolment.id,
          submissionId: row.id,
          week: assignment.week,
          title: assignment.title,
          reviewerName: reviewer.name,
        });
      }
    });
    return this.staffView(id);
  }

  /** For the overview: this member's submissions. */
  forEnrolments(enrolmentIds: string[]) {
    if (enrolmentIds.length === 0) return Promise.resolve([] as Submission[]);
    return this.ctx.db
      .select()
      .from(submissions)
      .where(inArray(submissions.enrolmentId, enrolmentIds));
  }
}
