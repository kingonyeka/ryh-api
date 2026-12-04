import { and, desc, eq, inArray, isNotNull, isNull, lt, or } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { AppError, conflict, notFound } from '@ryh/http';
import type { Logger } from '@ryh/logger';
import {
  assessmentAnswers,
  assessments,
  bookings,
  reports,
  type Booking,
  type ConsultationSchema,
  type Report,
} from '../../db/schema';
import { ConsultationEvents } from '../../shared/events';
import { enqueueEvent } from '../../shared/outbox';
import type { AssessmentService } from '../assessment/assessment.service';
import { CALL_QUESTIONS, QUESTIONS, QUESTIONS_BY_KEY } from '../assessment/question-bank';
import { VISIT_TYPES, type VisitTypeKey } from '../booking/visit-types';
import {
  draftSchema,
  NoteWriterError,
  reportContentSchema,
  type DraftInput,
  type NoteWriter,
  type ReportContent,
  type ReportDraft,
} from './note-writer';
import { formatVisitDate, renderReportPdf } from './report-pdf';

export interface ReportSettings {
  /** Transcripts are deleted this many days after the report is published. */
  transcriptRetentionDays: number;
}

const MINUTE = 60_000;
const MAX_ATTEMPTS = 3;
/** A draft "in progress" for longer than this is assumed lost (restart) and tried again. */
const STUCK_AFTER = 5 * MINUTE;

const reportNotFound = () => notFound('Report not found', 'report_not_found');

/**
 * Reports after the call. The transcript (Daily, or pasted) and Dr. Dieter's notes go to Claude,
 * which drafts the member's report, private notes, flags, and the call answers it heard. Dr.
 * Dieter checks the call answers (they complete the assessment: "12 of 12"), edits the report and
 * publishes it. The member gets "Your report is ready" (never its contents by email) and can
 * read it or download it as a PDF.
 */
export class ReportService {
  constructor(
    private readonly db: NodePgDatabase<ConsultationSchema>,
    private readonly assessments: AssessmentService,
    private readonly writer: NoteWriter,
    private readonly logger: Logger,
    private readonly settings: ReportSettings,
  ) {}

  // ── finding ──────────────────────────────────────────────────────────────────────────────────
  private async booking(id: string) {
    const row = await this.db.query.bookings.findFirst({ where: eq(bookings.id, id) });
    if (!row || row.status !== 'confirmed') throw notFound('Visit not found', 'booking_not_found');
    return row;
  }

  /** The visit's report, made the first time it's needed (after the call). */
  async forBooking(bookingId: string): Promise<Report> {
    const existing = await this.db.query.reports.findFirst({
      where: eq(reports.bookingId, bookingId),
    });
    if (existing) return existing;
    const booking = await this.booking(bookingId);
    if (
      !['in_progress', 'completed', 'admitted', 'missed', 'no_show'].includes(
        booking.visitState ?? '',
      )
    ) {
      throw conflict('The report starts once the call has started', 'visit_not_started');
    }
    await this.db
      .insert(reports)
      .values({ bookingId, userId: booking.userId, assessmentId: booking.assessmentId })
      .onConflictDoNothing();
    return (await this.db.query.reports.findFirst({ where: eq(reports.bookingId, bookingId) }))!;
  }

  // ── transcript ─────────────────────────────────────────────────────────────────────────────
  /**
   * The call's transcript arrived (Daily webhook or pasted by staff). Only if the member agreed
   * at check-in (Daily shouldn't have transcribed otherwise; if it did, the text is dropped).
   * Starts a draft.
   */
  async receiveTranscript(
    bookingId: string,
    transcript: string,
    source: 'daily' | 'manual',
    transcriptId?: string,
  ) {
    const booking = await this.booking(bookingId);
    if (source === 'daily' && booking.transcriptConsent !== true) {
      this.logger.warn({ bookingId }, 'Transcript received without consent: dropped');
      return { stored: false as const };
    }
    const report = await this.forBooking(bookingId);
    if (report.status === 'published') {
      throw conflict('This report is already published', 'report_published');
    }
    if (transcriptId && report.transcriptId === transcriptId) return { stored: true as const };
    await this.db
      .update(reports)
      .set({
        // A second session (the call dropped and restarted) is added to the first.
        transcript:
          source === 'daily' && report.transcript && report.transcriptSource === 'daily'
            ? `${report.transcript}\n\n${transcript}`
            : transcript,
        transcriptSource: source,
        transcriptId: transcriptId ?? null,
        transcriptReceivedAt: new Date(),
      })
      .where(eq(reports.id, report.id));
    await this.requestDraft(bookingId);
    return { stored: true as const };
  }

  /** Dr. Dieter's rough notes from the call (private; the draft uses them). */
  async setNotes(bookingId: string, clinicianNotes: string) {
    const report = await this.forBooking(bookingId);
    await this.db.update(reports).set({ clinicianNotes }).where(eq(reports.id, report.id));
    return this.staffView(bookingId);
  }

  // ── drafting ───────────────────────────────────────────────────────────────────────────────
  /** "Draft with AI" (again): runs in the background; the screen polls for draft_ready. */
  async requestDraft(bookingId: string) {
    const report = await this.forBooking(bookingId);
    if (report.status === 'published')
      throw conflict('This report is already published', 'report_published');
    if (!report.transcript && !report.clinicianNotes.trim()) {
      throw new AppError(
        409,
        'nothing_to_draft',
        'Add the transcript or your notes first',
        undefined,
      );
    }
    await this.db
      .update(reports)
      .set({ status: 'drafting', draftAttempts: 0, draftStartedAt: null, draftError: null })
      .where(eq(reports.id, report.id));
    // Start now; the job picks it up if this process stops first.
    this.inFlight = this.runPendingDrafts()
      .catch((err: unknown) => this.logger.error({ err, bookingId }, 'Drafting failed to start'))
      .then(() => undefined);
    return this.staffView(bookingId);
  }

  private inFlight: Promise<void> = Promise.resolve();

  /** Waits for a draft started in the background (tests, shutdown). */
  idle() {
    return this.inFlight;
  }

  /** Drafts every report waiting for one (also run by the job every minute). */
  async runPendingDrafts(now = new Date()) {
    const due = await this.db
      .select({ id: reports.id })
      .from(reports)
      .where(
        and(
          eq(reports.status, 'drafting'),
          or(
            isNull(reports.draftStartedAt),
            lt(reports.draftStartedAt, new Date(now.getTime() - STUCK_AFTER)),
          ),
        ),
      );
    let drafted = 0;
    for (const { id } of due) {
      if (await this.draftOne(id, now)) drafted += 1;
    }
    return drafted;
  }

  private async draftOne(reportId: string, now = new Date()) {
    // Claim it, so two processes don't draft the same report.
    const [claimed] = await this.db
      .update(reports)
      .set({ draftStartedAt: now })
      .where(
        and(
          eq(reports.id, reportId),
          eq(reports.status, 'drafting'),
          or(
            isNull(reports.draftStartedAt),
            lt(reports.draftStartedAt, new Date(now.getTime() - STUCK_AFTER)),
          ),
        ),
      )
      .returning();
    if (!claimed) return false;
    const attempt = claimed.draftAttempts + 1;
    try {
      const input = await this.draftInput(claimed);
      const result = await this.writer.draft(input);
      const content: ReportContent = reportContentSchema.parse(result.draft);
      await this.db
        .update(reports)
        .set({
          status: 'draft_ready',
          aiDraft: result.draft,
          aiModel: result.model,
          content,
          privateNotes: [
            result.draft.clinicianNotes,
            result.draft.flags.length
              ? `Flags:\n${result.draft.flags.map((f) => `- ${f}`).join('\n')}`
              : '',
          ]
            .filter(Boolean)
            .join('\n\n'),
          draftedAt: new Date(),
          draftAttempts: attempt,
          draftError: null,
        })
        .where(and(eq(reports.id, reportId), eq(reports.status, 'drafting')));
      this.logger.info(
        {
          reportId,
          model: result.model,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
        },
        'Report drafted',
      );
      return true;
    } catch (err) {
      const retry = err instanceof NoteWriterError && err.retryable && attempt < MAX_ATTEMPTS;
      await this.db
        .update(reports)
        .set({
          status: retry ? 'drafting' : 'draft_failed',
          draftAttempts: attempt,
          // Retry in about a minute (the job), not straight away.
          draftStartedAt: retry ? new Date(now.getTime() - STUCK_AFTER + MINUTE) : null,
          draftError:
            err instanceof Error
              ? typeof err.cause === 'string'
                ? err.cause
                : err.message
              : String(err),
        })
        .where(eq(reports.id, reportId));
      this.logger.warn({ err, reportId, attempt, retry }, 'Report draft failed');
      return false;
    }
  }

  private async draftInput(report: Report): Promise<DraftInput> {
    const booking = await this.booking(report.bookingId);
    const type = VISIT_TYPES[booking.visitType as VisitTypeKey];
    let assessment = 'No assessment on file.';
    let openQuestions = CALL_QUESTIONS.map(questionFormat).join('\n');
    if (booking.assessmentId) {
      const answers = await this.db
        .select()
        .from(assessmentAnswers)
        .where(eq(assessmentAnswers.assessmentId, booking.assessmentId));
      const map = Object.fromEntries(
        answers.filter((a) => !a.skipped).map((a) => [a.questionKey, a.value]),
      );
      const lines = QUESTIONS.filter((q) => map[q.key] !== undefined).map(
        (q) => `- ${q.prompt} ${q.summarize(map[q.key], map)}`,
      );
      const row = await this.db.query.assessments.findFirst({
        where: eq(assessments.id, booking.assessmentId),
      });
      const profile = row?.profile;
      assessment = [
        ...lines,
        profile
          ? `Profile: ${profile.level.label} (${profile.score} of ${profile.maxScore}). Stands out: ${profile.standsOut.headline}.`
          : '',
      ]
        .filter(Boolean)
        .join('\n');
      openQuestions = CALL_QUESTIONS.filter((q) => map[q.key] === undefined)
        .map(questionFormat)
        .join('\n');
    }
    return {
      visitName: type.name,
      visitDate: formatVisitDate(booking.startsAt, 'America/New_York'),
      memberFirstName: (booking.fullName ?? 'there').split(' ')[0]!,
      assessment,
      openQuestions,
      transcript: report.transcript,
      clinicianNotes: report.clinicianNotes,
    };
  }

  // ── reviewing ──────────────────────────────────────────────────────────────────────────────
  /** Dr. Dieter's edits (the member's part, and the private notes). */
  async edit(
    bookingId: string,
    input: { content?: ReportContent | undefined; privateNotes?: string | undefined },
  ) {
    const report = await this.forBooking(bookingId);
    if (report.status === 'published')
      throw conflict('This report is already published', 'report_published');
    if (report.status === 'drafting')
      throw conflict('The draft is still being written', 'report_drafting');
    if (input.content === undefined && input.privateNotes === undefined)
      return this.staffView(bookingId);
    await this.db
      .update(reports)
      .set({
        ...(input.content ? { content: input.content, status: 'draft_ready' as const } : {}),
        ...(input.privateNotes !== undefined ? { privateNotes: input.privateNotes } : {}),
      })
      .where(eq(reports.id, report.id));
    return this.staffView(bookingId);
  }

  /**
   * Saves the call answers Dr. Dieter confirmed (from the draft's suggestions, as they are or
   * corrected) into the assessment, and re-scores it. With all 12 answered, the profile is
   * complete ("12 of 12").
   */
  async applyAnswers(
    bookingId: string,
    staffId: string,
    answers: { questionKey: string; value: unknown }[],
  ) {
    const booking = await this.booking(bookingId);
    if (!booking.assessmentId) {
      throw conflict('This visit has no assessment to complete', 'no_assessment');
    }
    for (const { questionKey } of answers) {
      const question = QUESTIONS_BY_KEY.get(questionKey);
      if (!question || question.source !== 'call') {
        throw new AppError(400, 'not_a_call_question', `${questionKey} isn't asked on the call`);
      }
    }
    for (const { questionKey, value } of answers) {
      await this.assessments.recordCallAnswer(booking.assessmentId, staffId, questionKey, value);
    }
    const profile = await this.assessments.complete(booking.assessmentId, staffId);
    const report = await this.forBooking(bookingId);
    await this.db
      .update(reports)
      .set({ answersAppliedAt: new Date() })
      .where(eq(reports.id, report.id));
    return {
      profile: {
        answered: profile.answered,
        total: profile.total,
        stage: profile.stage,
        level: profile.level.key,
        score: profile.score,
      },
    };
  }

  /** "Publish": the member is told their report is ready. */
  async publish(bookingId: string, staffId: string) {
    const report = await this.forBooking(bookingId);
    if (report.status === 'published') return this.staffView(bookingId);
    if (report.status !== 'draft_ready' || !report.content) {
      throw conflict('Write or draft the report first', 'report_not_ready');
    }
    const content = reportContentSchema.parse(report.content);
    const booking = await this.booking(bookingId);
    await this.db.transaction(async (tx) => {
      await tx
        .update(reports)
        .set({ status: 'published', content, publishedAt: new Date(), publishedById: staffId })
        .where(eq(reports.id, report.id));
      await enqueueEvent(tx, ConsultationEvents.reportPublished, {
        reportId: report.id,
        bookingId,
        userId: booking.userId,
        email: booking.email,
        fullName: booking.fullName,
        phone: booking.phone,
        visitName: VISIT_TYPES[booking.visitType as VisitTypeKey].name,
        startsAt: booking.startsAt.toISOString(),
        timeZone: booking.timeZone,
      });
    });
    return this.staffView(bookingId);
  }

  // ── views ──────────────────────────────────────────────────────────────────────────────────
  async staffView(bookingId: string) {
    const report = await this.forBooking(bookingId);
    const draft = report.aiDraft ? draftSchema.safeParse(report.aiDraft) : undefined;
    return {
      id: report.id,
      bookingId: report.bookingId,
      assessmentId: report.assessmentId,
      status: report.status,
      transcript: {
        available: report.transcript !== null,
        source: report.transcriptSource,
        receivedAt: report.transcriptReceivedAt,
        deletedAt: report.transcriptDeletedAt,
        text: report.transcript,
      },
      clinicianNotes: report.clinicianNotes,
      draft: {
        model: report.aiModel,
        draftedAt: report.draftedAt,
        attempts: report.draftAttempts,
        error:
          report.status === 'draft_failed' || report.status === 'drafting'
            ? report.draftError
            : null,
        flags: draft?.success ? draft.data.flags : [],
        /** What the AI heard for Dr. Dieter's questions: confirm with POST …/report/answers. */
        callAnswers: draft?.success ? suggestions(draft.data) : [],
        answersAppliedAt: report.answersAppliedAt,
      },
      content: report.content as ReportContent | null,
      privateNotes: report.privateNotes,
      publishedAt: report.publishedAt,
      updatedAt: report.updatedAt,
    };
  }

  /** The care team's queue: reports to review, newest call first. */
  async queue(status?: Report['status']) {
    const rows = await this.db
      .select({ report: reports, booking: bookings })
      .from(reports)
      .innerJoin(bookings, eq(bookings.id, reports.bookingId))
      .where(
        status
          ? eq(reports.status, status)
          : inArray(reports.status, [
              'awaiting_transcript',
              'drafting',
              'draft_ready',
              'draft_failed',
            ]),
      )
      .orderBy(desc(bookings.startsAt))
      .limit(100);
    return {
      reports: rows.map(({ report, booking }) => ({
        id: report.id,
        bookingId: booking.id,
        reference: booking.reference,
        status: report.status,
        member: booking.fullName,
        visitName: VISIT_TYPES[booking.visitType as VisitTypeKey].shortName,
        startsAt: booking.startsAt,
        transcript: report.transcript !== null,
        draftedAt: report.draftedAt,
        publishedAt: report.publishedAt,
      })),
    };
  }

  private memberView(report: Report, booking: Booking) {
    const type = VISIT_TYPES[booking.visitType as VisitTypeKey];
    return {
      id: report.id,
      bookingId: booking.id,
      visitName: type.name,
      clinician: 'Dr. Dieter',
      visitDate: booking.startsAt,
      timeZone: booking.timeZone,
      publishedAt: report.publishedAt,
      content: report.content as ReportContent,
    };
  }

  private async memberReport(id: string, userId: string) {
    const [row] = await this.db
      .select({ report: reports, booking: bookings })
      .from(reports)
      .innerJoin(bookings, eq(bookings.id, reports.bookingId))
      .where(and(eq(reports.id, id), eq(reports.userId, userId), eq(reports.status, 'published')));
    if (!row) throw reportNotFound();
    return row;
  }

  /** "Reports": the member's published reports, newest first. */
  async listForUser(userId: string) {
    const rows = await this.db
      .select({ report: reports, booking: bookings })
      .from(reports)
      .innerJoin(bookings, eq(bookings.id, reports.bookingId))
      .where(and(eq(reports.userId, userId), eq(reports.status, 'published')))
      .orderBy(desc(bookings.startsAt));
    return {
      reports: rows.map(({ report, booking }) => {
        const view = this.memberView(report, booking);
        return { ...view, content: undefined, summary: view.content.summary };
      }),
    };
  }

  async getForUser(id: string, userId: string) {
    const { report, booking } = await this.memberReport(id, userId);
    return this.memberView(report, booking);
  }

  /** "Share" / "Download PDF". */
  async pdf(id: string, userId: string) {
    const { report, booking } = await this.memberReport(id, userId);
    const view = this.memberView(report, booking);
    return {
      filename: `Reclaim-report-${booking.reference}.pdf`,
      pdf: await renderReportPdf({
        memberName: booking.fullName ?? 'Member',
        visitName: view.visitName,
        visitDate: booking.startsAt,
        timeZone: booking.timeZone,
        reference: booking.reference,
        publishedAt: report.publishedAt!,
        content: view.content,
      }),
    };
  }

  // ── housekeeping ───────────────────────────────────────────────────────────────────────────
  /** Transcripts are kept only for a while after publishing (the report and notes stay). */
  async purgeTranscripts(now = new Date()) {
    const cutoff = new Date(
      now.getTime() - this.settings.transcriptRetentionDays * 24 * 60 * MINUTE,
    );
    const rows = await this.db
      .update(reports)
      .set({ transcript: null, transcriptDeletedAt: now })
      .where(
        and(
          eq(reports.status, 'published'),
          isNotNull(reports.transcript),
          lt(reports.publishedAt, cutoff),
        ),
      )
      .returning({ id: reports.id });
    return rows.length;
  }
}

/** One open call question, in the format the AI must answer in. */
function questionFormat(q: (typeof CALL_QUESTIONS)[number]) {
  const format = q.options?.length
    ? `one of ${q.options.map((o) => `"${o.value}" (${o.label})`).join(', ')}${q.type === 'scale' ? ' as a number' : ''}`
    : q.type === 'measurements'
      ? '{"waistCm": number, "goalWeightKg"?: number, "bloodPressure"?: "142/90"}'
      : q.type === 'lifestyle'
        ? '{"activity": "low"|"moderate"|"high", "sleepHours": number, "stress": "low"|"moderate"|"high"}'
        : 'JSON';
  return `- ${q.key}: ${q.prompt} Format: ${format}`;
}

/** The draft's call answers, checked against each question's format. */
function suggestions(draft: ReportDraft) {
  return draft.callAnswers.map((answer) => {
    const question = QUESTIONS_BY_KEY.get(answer.questionKey)!;
    let value: unknown;
    try {
      value = JSON.parse(answer.valueJson);
    } catch {
      value = answer.valueJson;
    }
    const checked = question.schema.safeParse(value);
    return {
      questionKey: answer.questionKey,
      prompt: question.prompt,
      value: checked.success ? checked.data : value,
      valid: checked.success,
      summary: checked.success ? question.summarize(checked.data, {}) : null,
      evidence: answer.evidence,
    };
  });
}
