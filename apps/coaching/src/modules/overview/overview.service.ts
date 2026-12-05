import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import {
  assignments,
  attendance,
  cohorts,
  cohortSessions,
  enrolments,
  lessonProgress,
  programs,
  programWeeks,
  quizAttempts,
  quizzes,
  replayProgress,
  submissions,
  waitlist,
  type Cohort,
  type CohortSession,
  type Enrolment,
} from '../../db/schema';
import { type Ctx } from '../../shared/context';
import { scheduleLabel } from '../../shared/time';
import {
  currentWeek,
  endsAt,
  initials,
  programProgress,
  shortName,
  weekDates,
  weeklyClasses,
} from '../../shared/timeline';
import { fileView } from '../../storage/private-files';
import type { ClassService } from '../classes/class.service';
import type { CohortService } from '../cohorts/cohort.service';
import type { EnrolmentService } from '../enrolments/enrolment.service';
import { bestAttempts } from '../quizzes/quiz.service';

type LiveMark =
  'attended' | 'watched_replay' | 'missed' | 'cancelled' | 'live' | 'tonight' | 'upcoming';

/**
 * The read side of coaching: the dashboard ("Good afternoon, Tolu"), the Overview tab
 * (week by week, your cohort, replays, resources), the Schedule and Replays tabs.
 */
export class OverviewService {
  constructor(
    private readonly ctx: Ctx,
    private readonly enrolments: EnrolmentService,
    private readonly classes: ClassService,
    private readonly cohortsService: CohortService,
  ) {}

  /** Where the member stands: their enrolments, the current one, a hold, the waitlist. */
  async me(userId: string) {
    const rows = await this.ctx.db
      .select({ e: enrolments, c: cohorts })
      .from(enrolments)
      .innerJoin(cohorts, eq(cohorts.id, enrolments.cohortId))
      .where(and(eq(enrolments.userId, userId), inArray(enrolments.status, ['active', 'paused'])))
      .orderBy(asc(cohorts.startsOn));
    const sessions = await this.classes.sessionsOf(rows.map((r) => r.c.id));
    const now = this.ctx.now();
    const list = rows.map(({ e, c }) => {
      const classes = weeklyClasses(sessions.filter((s) => s.cohortId === c.id));
      const first = classes[0];
      const last = classes[classes.length - 1];
      const state =
        last && endsAt(last) <= now
          ? 'finished'
          : first && first.startsAt <= now
            ? 'running'
            : 'upcoming';
      return {
        id: e.id,
        status: e.status,
        state,
        cohort: {
          id: c.id,
          name: c.name,
          startsOn: c.startsOn,
          schedule: first ? scheduleLabel(first.startsAt, c.timeZone) : null,
        },
      };
    });
    const current =
      list.find((x) => x.state === 'running') ?? list.find((x) => x.state === 'upcoming') ?? null;
    const program = await this.ctx.db.query.programs.findFirst();
    const onList = program
      ? await this.ctx.db.query.waitlist.findFirst({
          where: and(
            eq(waitlist.programId, program.id),
            eq(waitlist.userId, userId),
            isNull(waitlist.leftAt),
          ),
        })
      : undefined;
    return {
      enrolments: list,
      currentEnrolmentId: current?.id ?? null,
      hold: await this.cohortsService.activeHold(userId),
      onWaitlist: Boolean(onList),
    };
  }

  private async loadAll(enrolment: Enrolment, cohort: Cohort) {
    const [
      sessions,
      weeks,
      assignmentRows,
      quizRows,
      attended,
      replays,
      mySubmissions,
      myAttempts,
      members,
    ] = await Promise.all([
      this.ctx.db
        .select()
        .from(cohortSessions)
        .where(eq(cohortSessions.cohortId, cohort.id))
        .orderBy(asc(cohortSessions.week)),
      this.ctx.db
        .select()
        .from(programWeeks)
        .where(eq(programWeeks.programId, cohort.programId))
        .orderBy(asc(programWeeks.week)),
      this.ctx.db.select().from(assignments).where(eq(assignments.programId, cohort.programId)),
      this.ctx.db.select().from(quizzes).where(eq(quizzes.programId, cohort.programId)),
      this.ctx.db
        .select({ sessionId: attendance.sessionId })
        .from(attendance)
        .innerJoin(cohortSessions, eq(cohortSessions.id, attendance.sessionId))
        .where(
          and(eq(cohortSessions.cohortId, cohort.id), eq(attendance.userId, enrolment.userId!)),
        ),
      this.ctx.db
        .select()
        .from(replayProgress)
        .innerJoin(cohortSessions, eq(cohortSessions.id, replayProgress.sessionId))
        .where(
          and(eq(cohortSessions.cohortId, cohort.id), eq(replayProgress.userId, enrolment.userId!)),
        ),
      this.ctx.db.select().from(submissions).where(eq(submissions.enrolmentId, enrolment.id)),
      this.ctx.db.select().from(quizAttempts).where(eq(quizAttempts.enrolmentId, enrolment.id)),
      this.ctx.db
        .select()
        .from(enrolments)
        .where(
          and(eq(enrolments.cohortId, cohort.id), inArray(enrolments.status, ['active', 'paused'])),
        )
        .orderBy(asc(enrolments.joinedAt)),
    ]);
    const lessonVideoIds = weeks
      .flatMap((w) => w.lessons.map((l) => l.videoId))
      .filter((v): v is string => Boolean(v));
    const watchedLessons = lessonVideoIds.length
      ? await this.ctx.db
          .select()
          .from(lessonProgress)
          .where(
            and(
              eq(lessonProgress.userId, enrolment.userId!),
              inArray(lessonProgress.videoId, lessonVideoIds),
            ),
          )
      : [];
    return {
      sessions,
      weeks,
      assignmentRows,
      quizRows,
      attendedIds: new Set(attended.map((a) => a.sessionId)),
      replayDone: new Map(replays.map((r) => [r.replay_progress.sessionId, r.replay_progress])),
      mySubmissions,
      bestQuiz: bestAttempts(myAttempts),
      myAttempts,
      members,
      watched: new Set(watchedLessons.map((l) => l.videoId)),
    };
  }

  private liveMark(
    session: CohortSession | undefined,
    cohort: Cohort,
    data: Awaited<ReturnType<OverviewService['loadAll']>>,
  ): LiveMark {
    if (!session) return 'upcoming';
    if (data.attendedIds.has(session.id)) return 'attended';
    if (data.replayDone.get(session.id)?.completedAt) return 'watched_replay';
    const state = this.classes.view(session, cohort).state;
    if (state === 'cancelled') return 'cancelled';
    if (state === 'ended') return 'missed';
    if (state === 'live' || state === 'joinable') return 'live';
    if (state === 'today') return 'tonight';
    return 'upcoming';
  }

  /** The dashboard and the Overview tab, in one answer. */
  async overview(enrolmentId: string, userId: string) {
    const { enrolment, cohort } = await this.enrolments.forMember(enrolmentId, userId, {
      allowPaused: true,
    });
    const data = await this.loadAll(enrolment, cohort);
    const program = (await this.ctx.db.query.programs.findFirst({
      where: eq(programs.id, cohort.programId),
    }))!;
    const now = this.ctx.now();
    const classes = weeklyClasses(data.sessions);
    const first = classes[0];
    const weekNo = currentWeek(data.sessions, now);
    const started = Boolean(first && first.startsAt <= now);

    const weekRows = data.weeks.map((w) => {
      const index = classes.findIndex((s) => s.week === w.week);
      const session = classes[index];
      const dates = session ? weekDates(session, classes[index - 1], cohort.timeZone) : undefined;
      const assignment = data.assignmentRows.find((a) => a.week === w.week);
      const submission = assignment
        ? data.mySubmissions.find((s) => s.assignmentId === assignment.id)
        : undefined;
      const quiz = data.quizRows.find((q) => q.week === w.week);
      const best = quiz ? data.bestQuiz.get(quiz.id) : undefined;
      const opened = Boolean(dates && dates.opensAt <= now);
      return {
        week: w.week,
        title: w.title,
        classAt: session?.startsAt ?? null,
        sessionId: session?.id ?? null,
        live: this.liveMark(session, cohort, data),
        assignment: !assignment
          ? null
          : {
              title: assignment.title,
              dueAt: dates?.assignmentDueAt ?? null,
              status:
                submission?.status === 'reviewed'
                  ? 'reviewed'
                  : submission?.status === 'submitted'
                    ? 'submitted'
                    : opened
                      ? 'due'
                      : 'opens_with_week',
            },
        quiz: !quiz
          ? null
          : {
              title: quiz.title,
              closesAt: dates?.quizClosesAt ?? null,
              status: best
                ? best.passed
                  ? 'passed'
                  : 'not_passed'
                : opened
                  ? 'open'
                  : 'opens_with_week',
              scorePercent: best?.scorePercent ?? null,
            },
        lessons: w.lessons.map((l) => ({
          ...l,
          watched: Boolean(l.videoId && data.watched.has(l.videoId)),
        })),
        contentOpen: Boolean(!dates?.contentOpensAt || dates.contentOpensAt <= now),
      };
    });

    const thisWeek = weekRows.find((w) => w.week === weekNo);
    const thisSession = classes.find((s) => s.week === weekNo);
    const weekData = data.weeks.find((w) => w.week === weekNo);
    const todo = thisWeek
      ? [
          {
            kind: 'lessons',
            title: `Watch the Week ${weekNo} lessons`,
            detail: `${thisWeek.lessons.length} lessons`,
            done: thisWeek.lessons.length > 0 && thisWeek.lessons.every((l) => l.watched),
          },
          {
            kind: 'live',
            title: `Live class with ${program.coachName}`,
            at: thisSession?.startsAt ?? null,
            done: thisWeek.live === 'attended' || thisWeek.live === 'watched_replay',
          },
          ...(thisWeek.assignment
            ? [
                {
                  kind: 'assignment',
                  title: `Assignment: ${thisWeek.assignment.title}`,
                  at: thisWeek.assignment.dueAt,
                  done:
                    thisWeek.assignment.status === 'submitted' ||
                    thisWeek.assignment.status === 'reviewed',
                },
              ]
            : []),
          ...(thisWeek.quiz
            ? [
                {
                  kind: 'quiz',
                  title: `Quiz: ${thisWeek.quiz.title}`,
                  at: thisWeek.quiz.closesAt,
                  done: thisWeek.quiz.status === 'passed',
                },
              ]
            : []),
        ]
      : [];

    // "Coming up": classes, assignment due dates and quiz targets still ahead.
    const comingUp = weekRows
      .flatMap((w) => [
        ...(w.classAt && w.classAt > now
          ? [
              {
                kind: 'class',
                at: w.classAt,
                title: `Live class · Week ${w.week}`,
                detail: w.title,
                week: w.week,
              },
            ]
          : []),
        ...(w.assignment?.dueAt && w.assignment.dueAt > now && w.assignment.status === 'due'
          ? [
              {
                kind: 'assignment_due',
                at: w.assignment.dueAt,
                title: `Assignment due · ${w.assignment.title}`,
                detail: null,
                week: w.week,
              },
            ]
          : []),
        ...(w.quiz?.closesAt && w.quiz.closesAt > now && w.quiz.status === 'open'
          ? [
              {
                kind: 'quiz_closes',
                at: w.quiz.closesAt,
                title: `Quiz closes · Week ${w.week} check-in`,
                detail: null,
                week: w.week,
              },
            ]
          : []),
      ])
      .sort((a, b) => a.at.getTime() - b.at.getTime())
      .slice(0, 4);

    const held = classes.filter((s) => !s.cancelledAt && endsAt(s) <= now);
    const reviewed = data.mySubmissions.filter((s) => s.status === 'reviewed').length;
    const submitted = data.mySubmissions.filter((s) => s.status !== 'draft').length;
    const scores = [...data.bestQuiz.values()].map((a) => a.scorePercent ?? 0);
    const readyReplays = data.sessions
      .filter((s) => s.replayStatus === 'ready')
      .sort((a, b) => b.startsAt.getTime() - a.startsAt.getTime());
    const welcome = data.sessions.find((s) => s.week === 0 && !s.cancelledAt);

    return {
      id: enrolment.id,
      status: enrolment.status,
      program: {
        title: program.title,
        weeks: program.weeks,
        coach: { name: program.coachName, title: program.coachTitle },
      },
      cohort: {
        id: cohort.id,
        name: cohort.name,
        startsOn: cohort.startsOn,
        timeZone: cohort.timeZone,
        schedule: first ? scheduleLabel(first.startsAt, cohort.timeZone) : null,
        members: data.members.length,
        capacity: cohort.capacity,
      },
      progress: {
        week: weekNo,
        of: classes.length,
        percent: programProgress(data.sessions, now),
        started,
        startsInDays:
          !started && first
            ? Math.max(0, Math.ceil((first.startsAt.getTime() - now.getTime()) / 86_400_000))
            : null,
      },
      thisWeek: thisWeek
        ? {
            week: weekNo,
            title: thisWeek.title,
            session: thisSession ? this.classes.view(thisSession, cohort) : null,
            todo,
            done: todo.filter((t) => t.done).length,
            resources: await Promise.all(
              (weekData?.resources ?? []).map((f) => fileView(this.ctx.files, f)),
            ),
          }
        : null,
      welcomeCall: welcome ? this.classes.view(welcome, cohort) : null,
      weeks: weekRows,
      comingUp,
      stats: {
        classesAttended: held.filter((s) => data.attendedIds.has(s.id)).length,
        classesHeld: held.length,
        assignmentsSubmitted: submitted,
        assignmentsReviewed: reviewed,
        quizAveragePercent: scores.length
          ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)
          : null,
      },
      members: data.members.map((m) => ({
        initials: initials(m.displayName),
        name: shortName(m.displayName),
        you: m.id === enrolment.id,
      })),
      replays: readyReplays.slice(0, 2).map((s) => ({
        sessionId: s.id,
        week: s.week,
        title: s.title,
        startsAt: s.startsAt,
        durationSeconds: s.replayDurationSeconds,
        thumbnailUrl: s.replayThumbnailUrl,
      })),
    };
  }

  /** The Schedule tab: every class with what the member did. */
  async schedule(enrolmentId: string, userId: string) {
    const { enrolment, cohort } = await this.enrolments.forMember(enrolmentId, userId, {
      allowPaused: true,
    });
    const sessions = await this.ctx.db
      .select()
      .from(cohortSessions)
      .where(eq(cohortSessions.cohortId, cohort.id))
      .orderBy(asc(cohortSessions.startsAt));
    const came = await this.ctx.db
      .select()
      .from(attendance)
      .where(
        and(
          eq(attendance.userId, enrolment.userId!),
          inArray(
            attendance.sessionId,
            sessions.map((s) => s.id).concat(['00000000-0000-0000-0000-000000000000']),
          ),
        ),
      );
    const first = weeklyClasses(sessions)[0];
    return {
      timeZone: cohort.timeZone,
      schedule: first ? scheduleLabel(first.startsAt, cohort.timeZone) : null,
      sessions: sessions.map((s) => ({
        ...this.classes.view(s, cohort),
        attended: came.some((a) => a.sessionId === s.id),
      })),
    };
  }

  /** The Replays tab: every recorded class, what the member watched, and how long they're kept. */
  async replays(enrolmentId: string, userId: string) {
    const { enrolment, cohort } = await this.enrolments.forMember(enrolmentId, userId, {
      allowPaused: true,
    });
    const sessions = await this.ctx.db
      .select()
      .from(cohortSessions)
      .where(eq(cohortSessions.cohortId, cohort.id))
      .orderBy(desc(cohortSessions.startsAt));
    const progress = await this.ctx.db
      .select()
      .from(replayProgress)
      .where(
        and(
          eq(replayProgress.userId, enrolment.userId!),
          inArray(
            replayProgress.sessionId,
            sessions.map((s) => s.id).concat(['00000000-0000-0000-0000-000000000000']),
          ),
        ),
      );
    const now = this.ctx.now();
    const last = weeklyClasses(sessions).at(-1);
    const items = sessions
      .filter((s) => !s.cancelledAt && s.startsAt <= new Date(now.getTime() + 24 * 3_600_000))
      .map((s) => {
        const p = progress.find((x) => x.sessionId === s.id);
        return {
          ...this.classes.view(s, cohort),
          watched: p?.completedAt ? 'watched' : p ? 'in_progress' : 'not_watched',
          positionSeconds: p?.positionSeconds ?? 0,
          hasSlides: Boolean(s.slides),
          hasTranscript: Boolean(s.transcript),
        };
      });
    return {
      replays: items,
      stats: {
        watched: items.filter((i) => i.watched === 'watched').length,
        available: items.filter((i) => i.replay.ready).length,
        watchedSeconds: progress.reduce((sum, p) => sum + p.positionSeconds, 0),
      },
      availableUntil: last ? new Date(last.startsAt.getTime() + 365 * 86_400_000) : null,
      readyWithinHours: 2,
    };
  }
}
