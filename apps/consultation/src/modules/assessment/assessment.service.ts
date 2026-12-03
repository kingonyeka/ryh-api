import { createHash, randomBytes } from 'node:crypto';
import { and, count, desc, eq, gte, inArray, isNull, lt, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { AppError, badRequest, conflict, notFound, parse, tooManyRequests } from '@ryh/http';
import {
  assessmentAnswers,
  assessments,
  outboxMessages,
  type Assessment,
  type AssessmentAnswer,
  type ConsultationSchema,
} from '../../db/schema';
import { ConsultationEvents } from '../../shared/events';
import { enqueueEvent, type Db } from '../../shared/outbox';
import { buildProfile, type Profile } from './profile';
import { renderProfilePdf } from './profile-pdf';
import {
  ASSESSMENT_VERSION,
  ONLINE_QUESTIONS,
  QUESTIONS,
  QUESTIONS_BY_KEY,
  type AnswerMap,
  type Derived,
} from './question-bank';

/** Who is asking: a signed-in member, a guest with the token from "start", or both. */
export interface Access {
  userId?: string | undefined;
  guestToken?: string | undefined;
  /** Set by the admin routes only (after the permission check), never from a request. */
  asStaff?: boolean;
}

export interface Person {
  fullName?: string | undefined;
  email?: string | undefined;
}

export interface AssessmentSettings {
  profileEmailsPerHour: number;
  guestAssessmentDays: number;
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const assessmentNotFound = () => notFound('Assessment not found', 'assessment_not_found');

/** "RYH-A-1A2B3C": a short reference for the PDF and support. */
export const referenceOf = (id: string) =>
  `RYH-A-${id.replace(/-/g, '').slice(0, 6).toUpperCase()}`;

/**
 * The health assessment. Anyone can take the online half, signed in or not: guests get a
 * secret token to come back with. Every answer is saved as it's given ("Saved"), so leaving
 * and coming back loses nothing. Submitting scores the answers into a preliminary profile;
 * after the consultation, Dr. Dieter's team adds the call answers and completes it.
 */
export class AssessmentService {
  constructor(
    private readonly db: NodePgDatabase<ConsultationSchema>,
    private readonly settings: AssessmentSettings,
  ) {}

  // ── access ─────────────────────────────────────────────────────────────────────────────────
  /** The assessment, if the caller may see it. Anyone else gets 404, so IDs reveal nothing. */
  async load(id: string, access: Access, db: Db = this.db): Promise<Assessment> {
    const row = await db.query.assessments.findFirst({ where: eq(assessments.id, id) });
    if (!row) throw assessmentNotFound();
    if (access.asStaff) return row;
    const asMember = access.userId !== undefined && row.userId === access.userId;
    const asGuest =
      access.guestToken !== undefined &&
      row.guestTokenHash !== null &&
      row.guestTokenHash === hashToken(access.guestToken);
    if (!asMember && !asGuest) throw assessmentNotFound();
    return row;
  }

  private answersOf(assessmentId: string, db: Db = this.db) {
    return db
      .select()
      .from(assessmentAnswers)
      .where(eq(assessmentAnswers.assessmentId, assessmentId));
  }

  // ── member / guest ─────────────────────────────────────────────────────────────────────────
  /**
   * "Start assessment". A signed-in member with an unfinished one gets it back (resume) unless
   * they ask for a fresh start. A guest always gets a new one, plus the token to reach it.
   */
  async start(access: Access, person: Person, restart = false) {
    if (access.userId && !restart) {
      const draft = await this.db.query.assessments.findFirst({
        where: and(eq(assessments.userId, access.userId), eq(assessments.status, 'draft')),
        orderBy: desc(assessments.createdAt),
      });
      if (draft) return { created: false, guestToken: null, assessment: await this.view(draft) };
    }
    const guestToken = access.userId ? null : randomBytes(32).toString('base64url');
    const [row] = await this.db
      .insert(assessments)
      .values({
        userId: access.userId ?? null,
        guestTokenHash: guestToken ? hashToken(guestToken) : null,
        version: ASSESSMENT_VERSION,
        fullName: person.fullName ?? null,
        email: person.email ?? null,
      })
      .returning();
    return { created: true, guestToken, assessment: await this.view(row!) };
  }

  /** Progress, answers so far and what they work out to (BMI…). */
  async view(row: Assessment, answers?: AssessmentAnswer[]) {
    const list = answers ?? (await this.answersOf(row.id));
    const map: AnswerMap = {};
    for (const a of list) if (!a.skipped) map[a.questionKey] = a.value;
    const derived: Derived = {};
    for (const q of QUESTIONS) {
      if (map[q.key] !== undefined) Object.assign(derived, q.derive?.(map[q.key], map) ?? {});
    }
    const online = new Set(ONLINE_QUESTIONS.map((q) => q.key));
    const onlineRows = list.filter((a) => online.has(a.questionKey));
    return {
      id: row.id,
      reference: referenceOf(row.id),
      status: row.status,
      version: row.version,
      progress: {
        answered: onlineRows.filter((a) => !a.skipped).length,
        skipped: onlineRows.filter((a) => a.skipped).length,
        total: ONLINE_QUESTIONS.length,
        nextQuestion:
          ONLINE_QUESTIONS.find((q) => !list.some((a) => a.questionKey === q.key))?.key ?? null,
      },
      answers: list
        .map((a) => ({
          questionKey: a.questionKey,
          value: a.value,
          skipped: a.skipped,
          source: a.source,
          position: QUESTIONS_BY_KEY.get(a.questionKey)?.position ?? 99,
          updatedAt: a.updatedAt,
        }))
        .sort((a, b) => a.position - b.position),
      derived,
      hasProfile: row.profile !== null,
      claimed: row.userId !== null,
      createdAt: row.createdAt,
      submittedAt: row.submittedAt,
      completedAt: row.completedAt,
    };
  }

  /** Saves (or replaces) one answer. `null` value = skipped ("Skip" / "Prefer not to say"). */
  async answer(
    id: string,
    access: Access,
    questionKey: string,
    raw: unknown,
    options: { source: 'member' | 'call'; staffId?: string } = { source: 'member' },
  ) {
    const question = QUESTIONS_BY_KEY.get(questionKey);
    if (!question) throw notFound('No such question', 'question_not_found');
    if (options.source === 'member' && question.source !== 'online') {
      throw new AppError(
        403,
        'question_for_call',
        'Dr. Dieter asks this one during your consultation',
        undefined,
      );
    }
    const skipped = raw === null;
    const value: unknown = skipped ? null : parse(question.schema, raw);

    return this.db.transaction(async (tx) => {
      const row =
        options.source === 'call'
          ? await tx.query.assessments.findFirst({ where: eq(assessments.id, id) })
          : await this.load(id, access, tx);
      if (!row) throw assessmentNotFound();
      await tx.execute(sql`SELECT id FROM assessments WHERE id = ${row.id} FOR UPDATE`);
      if (row.status === 'completed' && options.source === 'member') {
        throw conflict(
          'Dr. Dieter has completed this assessment; it can no longer be changed',
          'assessment_completed',
        );
      }
      const values = {
        value: value as object | null,
        skipped,
        source: options.source,
        recordedById: options.staffId ?? null,
      };
      await tx
        .insert(assessmentAnswers)
        .values({ assessmentId: row.id, questionKey, ...values })
        .onConflictDoUpdate({
          target: [assessmentAnswers.assessmentId, assessmentAnswers.questionKey],
          set: { ...values, updatedAt: new Date() },
        });
      const answers = await this.answersOf(row.id, tx);
      // Already scored: keep the profile in step with the answers.
      if (row.status !== 'draft') await this.rescore(tx, row, answers);
      const view = await this.view(row, answers);
      return {
        questionKey,
        skipped,
        value,
        derived: view.derived,
        progress: view.progress,
      };
    });
  }

  private async rescore(tx: Db, row: Assessment, answers: AssessmentAnswer[]) {
    const profile = buildProfile(answers, { completedByDoctor: row.status === 'completed' });
    await tx
      .update(assessments)
      .set({ profile, score: profile.score, level: profile.level.key })
      .where(eq(assessments.id, row.id));
    return profile;
  }

  /** "Submit answers": scores the online half into a preliminary profile. */
  async submit(id: string, access: Access) {
    return this.db.transaction(async (tx) => {
      const row = await this.load(id, access, tx);
      await tx.execute(sql`SELECT id FROM assessments WHERE id = ${row.id} FOR UPDATE`);
      const answers = await this.answersOf(row.id, tx);
      if (!answers.some((a) => !a.skipped)) {
        throw badRequest('Answer at least one question first', undefined, 'nothing_answered');
      }
      const profile = await this.rescore(tx, row, answers);
      if (row.status === 'draft') {
        await tx
          .update(assessments)
          .set({ status: 'submitted', submittedAt: new Date() })
          .where(eq(assessments.id, row.id));
        await enqueueEvent(tx, ConsultationEvents.assessmentSubmitted, {
          assessmentId: row.id,
          userId: row.userId,
          score: profile.score,
          level: profile.level.key,
          recommendation: profile.recommendation.primary.slug,
        });
      }
      return profile;
    });
  }

  async profile(id: string, access: Access): Promise<{ assessment: Assessment; profile: Profile }> {
    const row = await this.load(id, access);
    if (!row.profile) {
      throw conflict('Submit your answers to see your profile', 'assessment_not_submitted');
    }
    return { assessment: row, profile: row.profile };
  }

  async pdf(id: string, access: Access) {
    const { assessment, profile } = await this.profile(id, access);
    return {
      filename: `reclaim-assessment-${referenceOf(assessment.id)}.pdf`,
      pdf: await renderProfilePdf({
        profile,
        reference: referenceOf(assessment.id),
        fullName: assessment.fullName,
        createdAt: assessment.submittedAt ?? assessment.createdAt,
      }),
    };
  }

  /**
   * "Email my profile": comms sends the PDF. Members get it at their account email; guests
   * say where. Limited per assessment per hour, so it can't be used to send spam.
   */
  async emailProfile(
    id: string,
    access: Access,
    to: { email?: string | undefined; fullName?: string | undefined },
  ) {
    const { assessment, profile } = await this.profile(id, access);
    const email = to.email ?? assessment.email;
    if (!email) {
      throw badRequest('Tell us where to send it', [{ field: 'email', message: 'Required' }]);
    }
    const since = new Date(Date.now() - 3_600_000);
    const [sent] = await this.db
      .select({ value: count() })
      .from(outboxMessages)
      .where(
        and(
          eq(outboxMessages.type, ConsultationEvents.profileEmailRequested),
          gte(outboxMessages.createdAt, since),
          sql`${outboxMessages.payload}->>'assessmentId' = ${assessment.id}`,
        ),
      );
    if ((sent?.value ?? 0) >= this.settings.profileEmailsPerHour) {
      throw tooManyRequests(
        'You can email your profile a few times an hour. Try again later.',
        'too_many_emails',
        {
          retryAfterSeconds: 3600,
        },
      );
    }
    const { pdf, filename } = await this.pdf(id, access);
    const fullName = to.fullName ?? assessment.fullName ?? '';
    await this.db.transaction(async (tx) => {
      if (!assessment.email || (to.fullName && !assessment.fullName)) {
        await tx
          .update(assessments)
          .set({
            email: assessment.email ?? email,
            fullName: assessment.fullName ?? to.fullName ?? null,
          })
          .where(eq(assessments.id, assessment.id));
      }
      await enqueueEvent(tx, ConsultationEvents.profileEmailRequested, {
        assessmentId: assessment.id,
        userId: assessment.userId,
        email,
        fullName,
        score: profile.score,
        maxScore: profile.maxScore,
        levelTitle: profile.level.title,
        stage: profile.stage,
        recommendation: profile.recommendation.primary.title,
        attachment: {
          filename,
          contentType: 'application/pdf',
          contentBase64: pdf.toString('base64'),
        },
      });
    });
    return { sentTo: email };
  }

  /**
   * A guest's assessment becomes a member's: after they sign up or pay. Needs the guest token
   * (proof it's theirs). The token stops working afterwards.
   */
  async claim(id: string, userId: string, guestToken: string, person: Person) {
    return this.db.transaction(async (tx) => {
      const row = await this.load(id, { guestToken }, tx);
      if (row.userId && row.userId !== userId) throw assessmentNotFound();
      const [updated] = await tx
        .update(assessments)
        .set({
          userId,
          guestTokenHash: null,
          claimedAt: new Date(),
          fullName: row.fullName ?? person.fullName ?? null,
          email: row.email ?? person.email ?? null,
        })
        .where(eq(assessments.id, row.id))
        .returning();
      return this.view(updated!);
    });
  }

  /** The member's most recent profile (dashboard "Your assessment profile"). */
  async latestForUser(userId: string) {
    const row = await this.db.query.assessments.findFirst({
      where: and(
        eq(assessments.userId, userId),
        inArray(assessments.status, ['submitted', 'completed']),
      ),
      orderBy: desc(assessments.submittedAt),
    });
    if (!row?.profile) throw notFound('No assessment yet', 'assessment_not_found');
    return { assessment: await this.view(row), profile: row.profile };
  }

  /** Every assessment of the member, newest first (Reports). */
  async listForUser(userId: string) {
    const rows = await this.db
      .select()
      .from(assessments)
      .where(eq(assessments.userId, userId))
      .orderBy(desc(assessments.createdAt));
    return rows.map((row) => ({
      id: row.id,
      reference: referenceOf(row.id),
      status: row.status,
      score: row.score,
      level: row.level,
      stage: row.profile?.stage ?? null,
      answered: row.profile?.answered ?? null,
      createdAt: row.createdAt,
      submittedAt: row.submittedAt,
      completedAt: row.completedAt,
    }));
  }

  // ── staff ──────────────────────────────────────────────────────────────────────────────────
  async adminList(query: {
    userId?: string | undefined;
    status?: Assessment['status'] | undefined;
    limit: number;
    offset: number;
  }) {
    const filters: SQL[] = [];
    if (query.userId) filters.push(eq(assessments.userId, query.userId));
    if (query.status) filters.push(eq(assessments.status, query.status));
    const where = filters.length ? and(...filters) : undefined;
    const [rows, [total]] = await Promise.all([
      this.db
        .select()
        .from(assessments)
        .where(where)
        .orderBy(desc(assessments.createdAt))
        .limit(query.limit)
        .offset(query.offset),
      this.db.select({ value: count() }).from(assessments).where(where),
    ]);
    return {
      assessments: rows.map((row) => ({
        id: row.id,
        reference: referenceOf(row.id),
        userId: row.userId,
        fullName: row.fullName,
        email: row.email,
        status: row.status,
        score: row.score,
        level: row.level,
        createdAt: row.createdAt,
        submittedAt: row.submittedAt,
        completedAt: row.completedAt,
      })),
      total: total?.value ?? 0,
    };
  }

  async adminGet(id: string) {
    const row = await this.db.query.assessments.findFirst({ where: eq(assessments.id, id) });
    if (!row) throw assessmentNotFound();
    const answers = await this.answersOf(row.id);
    const view = await this.view(row, answers);
    const answered = new Set(answers.map((a) => a.questionKey));
    return {
      ...view,
      userId: row.userId,
      fullName: row.fullName,
      email: row.email,
      profile: row.profile,
      /** Dr. Dieter's questions still to ask on the call. */
      callQuestionsOpen: QUESTIONS.filter((q) => q.source === 'call' && !answered.has(q.key)).map(
        (q) => q.key,
      ),
      completedById: row.completedById,
    };
  }

  /** Dr. Dieter's team records an answer given out loud on the call (or corrects one). */
  async recordCallAnswer(id: string, staffId: string, questionKey: string, raw: unknown) {
    return this.answer(id, {}, questionKey, raw, { source: 'call', staffId });
  }

  /** "Finish": the full profile, reviewed by Dr. Dieter. Can be repeated to re-score. */
  async complete(id: string, staffId: string) {
    return this.db.transaction(async (tx) => {
      const row = await tx.query.assessments.findFirst({ where: eq(assessments.id, id) });
      if (!row) throw assessmentNotFound();
      await tx.execute(sql`SELECT id FROM assessments WHERE id = ${row.id} FOR UPDATE`);
      const answers = await this.answersOf(row.id, tx);
      if (!answers.some((a) => !a.skipped)) {
        throw badRequest('There are no answers to score yet', undefined, 'nothing_answered');
      }
      const profile = buildProfile(answers, { completedByDoctor: true });
      const first = row.status !== 'completed';
      await tx
        .update(assessments)
        .set({
          status: 'completed',
          profile,
          score: profile.score,
          level: profile.level.key,
          completedAt: row.completedAt ?? new Date(),
          completedById: staffId,
          submittedAt: row.submittedAt ?? new Date(),
        })
        .where(eq(assessments.id, row.id));
      if (first) {
        await enqueueEvent(tx, ConsultationEvents.assessmentCompleted, {
          assessmentId: row.id,
          userId: row.userId,
          score: profile.score,
          level: profile.level.key,
          recommendation: profile.recommendation.primary.slug,
        });
      }
      return profile;
    });
  }

  // ── housekeeping ───────────────────────────────────────────────────────────────────────────
  /**
   * Guests who never signed up or paid: their answers are deleted after GUEST_ASSESSMENT_DAYS.
   * Published "email my profile" events are emptied after a day (they carried the PDF).
   */
  async cleanUp(now = new Date()) {
    const cutoff = new Date(now.getTime() - this.settings.guestAssessmentDays * 86_400_000);
    const deleted = await this.db
      .delete(assessments)
      .where(and(isNull(assessments.userId), lt(assessments.createdAt, cutoff)))
      .returning({ id: assessments.id });
    const dayAgo = new Date(now.getTime() - 86_400_000);
    const emptied = await this.db
      .update(outboxMessages)
      .set({ payload: { redacted: true } })
      .where(
        and(
          eq(outboxMessages.type, ConsultationEvents.profileEmailRequested),
          lt(outboxMessages.publishedAt, dayAgo),
          sql`NOT (${outboxMessages.payload} ? 'redacted')`,
        ),
      )
      .returning({ id: outboxMessages.id });
    return { deletedGuestAssessments: deleted.length, emptiedEvents: emptied.length };
  }
}
