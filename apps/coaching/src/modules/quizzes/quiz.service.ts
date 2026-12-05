import { and, asc, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { badRequest, conflict, notFound } from '@ryh/http';
import {
  cohortSessions,
  enrolments,
  quizAttempts,
  quizzes,
  type Cohort,
  type Quiz,
  type QuizAttempt,
} from '../../db/schema';
import { type Ctx } from '../../shared/context';
import { weekDates, weeklyClasses } from '../../shared/timeline';
import type { EnrolmentService } from '../enrolments/enrolment.service';

export type QuizState = 'opens_with_week' | 'open' | 'in_progress' | 'passed' | 'not_passed';

/** The best result per quiz (what the stats and the week list show). */
export function bestAttempts(attempts: QuizAttempt[]) {
  const best = new Map<string, QuizAttempt>();
  for (const a of attempts.filter((x) => x.submittedAt)) {
    const current = best.get(a.quizId);
    if (!current || (a.scorePercent ?? 0) > (current.scorePercent ?? 0)) best.set(a.quizId, a);
  }
  return best;
}

/** The weekly check-in quizzes: 5 questions, pass with 80%, retake any time. */
export class QuizService {
  constructor(
    private readonly ctx: Ctx,
    private readonly enrolments: EnrolmentService,
  ) {}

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

  /** The Quizzes tab: each week's quiz with its state, and "Your quiz scores". */
  async list(enrolmentId: string, userId: string) {
    const { enrolment, cohort } = await this.enrolments.forMember(enrolmentId, userId, {
      allowPaused: true,
    });
    const [rows, dates, attempts] = await Promise.all([
      this.ctx.db
        .select()
        .from(quizzes)
        .where(eq(quizzes.programId, cohort.programId))
        .orderBy(asc(quizzes.week)),
      this.weeks(cohort),
      this.ctx.db.select().from(quizAttempts).where(eq(quizAttempts.enrolmentId, enrolment.id)),
    ]);
    const best = bestAttempts(attempts);
    const now = this.ctx.now();
    const items = rows.map((q) => {
      const d = dates.get(q.week);
      const mine = attempts.filter((a) => a.quizId === q.id);
      const top = best.get(q.id);
      const inProgress = mine.find((a) => !a.submittedAt);
      let state: QuizState;
      if (!d || d.opensAt > now) state = 'opens_with_week';
      else if (top?.passed) state = 'passed';
      else if (inProgress) state = 'in_progress';
      else if (top) state = 'not_passed';
      else state = 'open';
      return {
        week: q.week,
        title: q.title,
        questionCount: q.questions.length,
        passPercent: q.passPercent,
        opensAt: d?.opensAt ?? null,
        closesAt: d?.quizClosesAt ?? null,
        state,
        bestScorePercent: top?.scorePercent ?? null,
        bestCorrect: top?.correct ?? null,
        attempts: mine.filter((a) => a.submittedAt).length,
        lastAttemptId:
          [...mine].sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())[0]?.id ?? null,
        inProgressAttemptId: inProgress?.id ?? null,
      };
    });
    const scored = [...best.values()];
    const average = scored.length
      ? Math.round(scored.reduce((sum, a) => sum + (a.scorePercent ?? 0), 0) / scored.length)
      : null;
    const top = scored.sort((a, b) => (b.scorePercent ?? 0) - (a.scorePercent ?? 0))[0];
    const submittedCount = attempts.filter((a) => a.submittedAt).length;
    return {
      quizzes: items,
      stats: {
        total: items.length,
        passed: items.filter((i) => i.state === 'passed').length,
        averagePercent: average,
        best: top
          ? { percent: top.scorePercent, week: rows.find((q) => q.id === top.quizId)?.week ?? null }
          : null,
        retakesUsed: Math.max(0, submittedCount - best.size),
        nextClosesAt:
          items.find((i) => i.state === 'open' || i.state === 'in_progress')?.closesAt ?? null,
      },
    };
  }

  private questionsFor(quiz: Quiz) {
    return quiz.questions.map((q) => ({ key: q.key, prompt: q.prompt, options: q.options }));
  }

  private attemptView(quiz: Quiz, attempt: QuizAttempt) {
    return {
      attemptId: attempt.id,
      week: quiz.week,
      title: quiz.title,
      passPercent: quiz.passPercent,
      total: quiz.questions.length,
      questions: this.questionsFor(quiz),
      answers: attempt.answers,
      startedAt: attempt.startedAt,
      submitted: Boolean(attempt.submittedAt),
    };
  }

  /** "Start quiz" (or carry on where they saved & exited). */
  async start(enrolmentId: string, userId: string, week: number) {
    const { enrolment, cohort } = await this.enrolments.forMember(enrolmentId, userId);
    const quiz = await this.ctx.db.query.quizzes.findFirst({
      where: and(eq(quizzes.programId, cohort.programId), eq(quizzes.week, week)),
    });
    if (!quiz || quiz.questions.length === 0)
      throw notFound('No quiz for that week', 'quiz_not_found');
    const opens = (await this.weeks(cohort)).get(week)?.opensAt;
    if (!opens || opens > this.ctx.now())
      throw conflict('This quiz opens after the live class', 'quiz_not_open');
    const open = await this.ctx.db.query.quizAttempts.findFirst({
      where: and(
        eq(quizAttempts.quizId, quiz.id),
        eq(quizAttempts.enrolmentId, enrolment.id),
        isNull(quizAttempts.submittedAt),
      ),
    });
    const attempt =
      open ??
      (
        await this.ctx.db
          .insert(quizAttempts)
          .values({ quizId: quiz.id, enrolmentId: enrolment.id, userId, startedAt: this.ctx.now() })
          .returning()
      )[0]!;
    return this.attemptView(quiz, attempt);
  }

  private async attempt(attemptId: string, userId: string) {
    const attempt = await this.ctx.db.query.quizAttempts.findFirst({
      where: and(eq(quizAttempts.id, attemptId), eq(quizAttempts.userId, userId)),
    });
    if (!attempt) throw notFound('Quiz attempt not found', 'attempt_not_found');
    const enrolment = await this.ctx.db.query.enrolments.findFirst({
      where: eq(enrolments.id, attempt.enrolmentId),
    });
    if (!enrolment || enrolment.status === 'cancelled' || enrolment.status === 'refunded') {
      throw notFound('Quiz attempt not found', 'attempt_not_found');
    }
    const quiz = (await this.ctx.db.query.quizzes.findFirst({
      where: eq(quizzes.id, attempt.quizId),
    }))!;
    return { attempt, quiz, enrolment };
  }

  /** Each answer is saved as they go ("answers save as you go"). */
  async answer(attemptId: string, userId: string, questionKey: string, option: string) {
    const { attempt, quiz } = await this.attempt(attemptId, userId);
    if (attempt.submittedAt)
      throw conflict('This attempt is finished. Retake the quiz.', 'attempt_submitted');
    const question = quiz.questions.find((q) => q.key === questionKey);
    if (!question) throw notFound('No such question', 'question_not_found');
    if (!question.options.some((o) => o.key === option)) {
      throw badRequest('Not one of the options', undefined, 'not_an_option');
    }
    const [row] = await this.ctx.db
      .update(quizAttempts)
      .set({ answers: { ...attempt.answers, [questionKey]: option } })
      .where(eq(quizAttempts.id, attempt.id))
      .returning();
    return {
      answers: row!.answers,
      answered: Object.keys(row!.answers).length,
      total: quiz.questions.length,
    };
  }

  /** "Finish": marks it and returns the results with the right answers and why. */
  async submit(attemptId: string, userId: string) {
    const { attempt, quiz } = await this.attempt(attemptId, userId);
    if (attempt.submittedAt) return this.result(attemptId, userId);
    const missing = quiz.questions.filter((q) => !attempt.answers[q.key]);
    if (missing.length) {
      throw badRequest(
        'Answer every question first',
        missing.map((q) => ({ field: `answers.${q.key}`, message: 'Required' })),
        'answers_missing',
      );
    }
    const correct = quiz.questions.filter((q) => attempt.answers[q.key] === q.answer).length;
    const total = quiz.questions.length;
    const scorePercent = Math.round((correct / total) * 100);
    await this.ctx.db
      .update(quizAttempts)
      .set({
        submittedAt: this.ctx.now(),
        correct,
        total,
        scorePercent,
        passed: scorePercent >= quiz.passPercent,
      })
      .where(and(eq(quizAttempts.id, attempt.id), isNull(quizAttempts.submittedAt)));
    return this.result(attemptId, userId);
  }

  /** "Nice work, Tolu — 4/5": the score, the member's quiz average, and every answer reviewed. */
  async result(attemptId: string, userId: string) {
    const { attempt, quiz, enrolment } = await this.attempt(attemptId, userId);
    if (!attempt.submittedAt) return { ...this.attemptView(quiz, attempt), result: null };
    const all = await this.ctx.db
      .select()
      .from(quizAttempts)
      .where(and(eq(quizAttempts.enrolmentId, enrolment.id), isNotNull(quizAttempts.submittedAt)));
    const best = [...bestAttempts(all).values()];
    const average = best.length
      ? Math.round(best.reduce((sum, a) => sum + (a.scorePercent ?? 0), 0) / best.length)
      : null;
    const option = (q: Quiz['questions'][number], key: string | undefined) => {
      const found = q.options.find((o) => o.key === key);
      return found ? { key: found.key, text: found.text } : null;
    };
    return {
      ...this.attemptView(quiz, attempt),
      result: {
        correct: attempt.correct,
        total: attempt.total,
        scorePercent: attempt.scorePercent,
        passed: attempt.passed,
        quizAveragePercent: average,
        submittedAt: attempt.submittedAt,
        review: quiz.questions.map((q) => ({
          key: q.key,
          prompt: q.prompt,
          yourAnswer: option(q, attempt.answers[q.key]),
          correct: attempt.answers[q.key] === q.answer,
          correctAnswer: option(q, q.answer),
          explanation: q.explanation,
        })),
      },
    };
  }

  // ── staff ────────────────────────────────────────────────────────────────────────────────

  /** "Dr. Dieter sees your results before the next class": best scores per member and week. */
  async cohortResults(cohortId: string) {
    const members = await this.ctx.db
      .select()
      .from(enrolments)
      .where(
        and(eq(enrolments.cohortId, cohortId), inArray(enrolments.status, ['active', 'paused'])),
      );
    const attempts = members.length
      ? await this.ctx.db
          .select({ a: quizAttempts, week: quizzes.week })
          .from(quizAttempts)
          .innerJoin(quizzes, eq(quizzes.id, quizAttempts.quizId))
          .where(
            and(
              inArray(
                quizAttempts.enrolmentId,
                members.map((m) => m.id),
              ),
              isNotNull(quizAttempts.submittedAt),
            ),
          )
          .orderBy(desc(quizAttempts.submittedAt))
      : [];
    return {
      members: members.map((m) => {
        const mine = attempts.filter((x) => x.a.enrolmentId === m.id);
        const best = bestAttempts(mine.map((x) => x.a));
        return {
          enrolmentId: m.id,
          displayName: m.displayName,
          weeks: [...best.values()].map((a) => ({
            week: mine.find((x) => x.a.id === a.id)!.week,
            scorePercent: a.scorePercent,
            passed: a.passed,
            attempts: mine.filter((x) => x.a.quizId === a.quizId).length,
          })),
        };
      }),
    };
  }
}
