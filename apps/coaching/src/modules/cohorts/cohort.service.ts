import { and, asc, count, eq, gt, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { AppError, badRequest, conflict, notFound } from '@ryh/http';
import {
  attendance,
  cohorts,
  cohortSessions,
  enrolments,
  programWeeks,
  seatHolds,
  waitlist,
  type Cohort,
  type CohortSession,
} from '../../db/schema';
import { loadProgram, type Ctx } from '../../shared/context';
import { CoachingEvents } from '../../shared/events';
import { enqueueEvent, type Db } from '../../shared/outbox';
import { addLocalDays, cohortName, localDate, scheduleLabel, seasonOf } from '../../shared/time';
import { endsAt, weeklyClasses } from '../../shared/timeline';

/** How long a place is held while the member pays ("Place held 14:52"). */
export const HOLD_MINUTES = 15;
/** Waitlisted members may sign up this long before everyone else. */
export const PRIORITY_HOURS = 48;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export interface CohortInput {
  name?: string | undefined;
  /** The date the cohort starts ("Starts Mon 11 Jan 2027"). */
  startsOn: string;
  /** The week 1 class (date and time); the other 11 follow weekly at the same local time. */
  firstClassAt: Date;
  /** Optional welcome call before week 1 ("Meet Dr. Dieter and your group"). */
  welcomeCallAt?: Date | null | undefined;
  classMinutes?: number | undefined;
  capacity?: number | undefined;
  timeZone?: string | undefined;
  signupsOpenAt?: Date | null | undefined;
  status?: 'draft' | 'open' | undefined;
}

export interface CohortChanges {
  name?: string | undefined;
  capacity?: number | undefined;
  status?: Cohort['status'] | undefined;
  signupsOpenAt?: Date | null | undefined;
}

const ACTIVE = ['active', 'paused'] as const;

/** Cohorts, their classes, and places: who may sign up, and holding a place while they pay. */
export class CohortService {
  constructor(private readonly ctx: Ctx) {}

  async load(id: string) {
    const cohort = await this.ctx.db.query.cohorts.findFirst({ where: eq(cohorts.id, id) });
    if (!cohort) throw notFound('Cohort not found', 'cohort_not_found');
    return cohort;
  }

  sessionsOf(cohortId: string, db: Db = this.ctx.db) {
    return db
      .select()
      .from(cohortSessions)
      .where(eq(cohortSessions.cohortId, cohortId))
      .orderBy(asc(cohortSessions.week));
  }

  /** Places taken: members (active or paused) and other people's unexpired holds. */
  async placesTaken(cohortId: string, exceptUserId?: string, db: Db = this.ctx.db) {
    const [members] = await db
      .select({ n: count() })
      .from(enrolments)
      .where(and(eq(enrolments.cohortId, cohortId), inArray(enrolments.status, [...ACTIVE])));
    const [held] = await db
      .select({ n: count() })
      .from(seatHolds)
      .where(
        and(
          eq(seatHolds.cohortId, cohortId),
          gt(seatHolds.expiresAt, this.ctx.now()),
          isNull(seatHolds.convertedAt),
          isNull(seatHolds.releasedAt),
          exceptUserId ? ne(seatHolds.userId, exceptUserId) : undefined,
        ),
      );
    return { members: members?.n ?? 0, held: held?.n ?? 0 };
  }

  /** What the sign-up screens show about a cohort. */
  async view(cohort: Cohort, sessions?: CohortSession[]) {
    const list = sessions ?? (await this.sessionsOf(cohort.id));
    const classes = weeklyClasses(list);
    const first = classes[0];
    const last = classes[classes.length - 1];
    const { members, held } = await this.placesTaken(cohort.id);
    const now = this.ctx.now();
    const opensToEveryoneAt = cohort.signupsOpenAt
      ? new Date(cohort.signupsOpenAt.getTime() + PRIORITY_HOURS * HOUR)
      : null;
    return {
      id: cohort.id,
      name: cohort.name,
      season: cohort.season,
      startsOn: cohort.startsOn,
      timeZone: cohort.timeZone,
      schedule: first ? scheduleLabel(first.startsAt, cohort.timeZone) : null,
      firstClassAt: first?.startsAt ?? null,
      lastClassAt: last?.startsAt ?? null,
      classCount: classes.length,
      classMinutes: first?.minutes ?? 60,
      welcomeCallAt: list.find((s) => s.week === 0 && !s.cancelledAt)?.startsAt ?? null,
      capacity: cohort.capacity,
      members,
      placesLeft: Math.max(0, cohort.capacity - members - held),
      status: cohort.status,
      signupsOpenAt: cohort.signupsOpenAt,
      opensToEveryoneAt,
      /** Whether this cohort takes sign-ups right now (for anyone, or the waitlist first). */
      signupsOpen:
        cohort.status === 'open' &&
        (!cohort.signupsOpenAt || cohort.signupsOpenAt <= now) &&
        (!first || first.startsAt > now),
      started: Boolean(first && first.startsAt <= now),
      finished: Boolean(last && endsAt(last) <= now),
    };
  }

  // ── public ───────────────────────────────────────────────────────────────────────────────

  /** Cohorts members can pick ("Pick your start date"): open and not started yet. */
  async upcoming() {
    const program = await loadProgram(this.ctx);
    const rows = await this.ctx.db
      .select()
      .from(cohorts)
      .where(and(eq(cohorts.programId, program.id), eq(cohorts.status, 'open')))
      .orderBy(asc(cohorts.startsOn));
    const views = await Promise.all(rows.map((c) => this.view(c)));
    return views.filter((v) => !v.started);
  }

  /** The landing page: the program, its 12 weeks, the next start dates and a few numbers. */
  async landing() {
    const program = await loadProgram(this.ctx);
    const [weeks, upcoming, stats] = await Promise.all([
      this.ctx.db
        .select()
        .from(programWeeks)
        .where(eq(programWeeks.programId, program.id))
        .orderBy(asc(programWeeks.week)),
      this.upcoming(),
      this.stats(program.id),
    ]);
    const open = upcoming.filter((c) => c.placesLeft > 0);
    // "No cohort is open right now": when the next one opens for sign-ups.
    const [nextDraft] = await this.ctx.db
      .select()
      .from(cohorts)
      .where(
        and(
          eq(cohorts.programId, program.id),
          inArray(cohorts.status, ['draft', 'open']),
          isNotNull(cohorts.signupsOpenAt),
          gt(cohorts.signupsOpenAt, this.ctx.now()),
        ),
      )
      .orderBy(asc(cohorts.signupsOpenAt))
      .limit(1);
    const lessonCounts = weeks.map((w) => w.lessons.length).filter((n) => n > 0);
    return {
      program: {
        slug: program.slug,
        title: program.title,
        tagline: program.tagline,
        description: program.description,
        productSlug: program.productSlug,
        weeks: program.weeks,
        maxPeople: program.defaultCapacity,
        coach: { name: program.coachName, title: program.coachTitle },
      },
      /** "What a week looks like". */
      week: {
        liveClassMinutes: upcoming[0]?.classMinutes ?? 60,
        lessons: lessonCounts.length
          ? { min: Math.min(...lessonCounts), max: Math.max(...lessonCounts) }
          : null,
        assignment: true,
        quizQuestions: 5,
      },
      weeks: weeks.map((w) => ({ week: w.week, title: w.title, summary: w.summary })),
      nextCohort: open[0] ?? null,
      otherCohorts: open.slice(1),
      /** Every upcoming cohort, full ones included ("4 of 15 places left"). */
      cohorts: upcoming,
      nextSignupsOpenAt: nextDraft?.signupsOpenAt ?? null,
      nextSignupsCohortStartsOn: nextDraft?.startsOn ?? null,
      stats,
    };
  }

  /** "5 cohorts so far · members finished 84% of classes on average · rated 4.8 out of 5". */
  async stats(programId: string) {
    const now = this.ctx.now();
    const rows = await this.ctx.db
      .select({ cohortId: cohorts.id })
      .from(cohorts)
      .where(and(eq(cohorts.programId, programId), ne(cohorts.status, 'cancelled')));
    const finished: string[] = [];
    for (const { cohortId } of rows) {
      const sessions = weeklyClasses(await this.sessionsOf(cohortId));
      const last = sessions[sessions.length - 1];
      if (last && endsAt(last) <= now) finished.push(cohortId);
    }
    if (finished.length === 0) {
      return { cohortsCompleted: 0, attendanceRate: null, averageRating: null };
    }
    const [held] = await this.ctx.db
      .select({ classes: count() })
      .from(cohortSessions)
      .where(
        and(
          inArray(cohortSessions.cohortId, finished),
          isNull(cohortSessions.cancelledAt),
          gt(cohortSessions.week, 0),
        ),
      );
    const [people] = await this.ctx.db
      .select({ n: count() })
      .from(enrolments)
      .where(and(inArray(enrolments.cohortId, finished), inArray(enrolments.status, [...ACTIVE])));
    const [came] = await this.ctx.db
      .select({
        visits: count(),
        rating: sql<string | null>`avg(${attendance.rating})`,
      })
      .from(attendance)
      .innerJoin(cohortSessions, eq(cohortSessions.id, attendance.sessionId))
      .where(and(inArray(cohortSessions.cohortId, finished), gt(cohortSessions.week, 0)));
    const perCohortClasses = (held?.classes ?? 0) / finished.length;
    const possible = perCohortClasses * (people?.n ?? 0);
    return {
      cohortsCompleted: finished.length,
      attendanceRate: possible > 0 ? Math.round(((came?.visits ?? 0) / possible) * 100) : null,
      averageRating: came?.rating ? Math.round(Number(came.rating) * 10) / 10 : null,
    };
  }

  // ── holding a place ──────────────────────────────────────────────────────────────────────

  /**
   * "Continue" on "Join the 12-Week Metabolic Reset": holds a place for 15 minutes and returns
   * what to send to commerce's checkout. One hold per member at a time.
   */
  async hold(cohortId: string, userId: string, displayName: string | null) {
    const now = this.ctx.now();
    return this.ctx.db.transaction(async (tx) => {
      // One sign-up at a time per cohort, so the last place can't be sold twice.
      const [cohort] = await tx
        .select()
        .from(cohorts)
        .where(eq(cohorts.id, cohortId))
        .for('update');
      if (!cohort) throw notFound('Cohort not found', 'cohort_not_found');
      const program = await loadProgram({ db: tx });
      const sessions = await this.sessionsOf(cohort.id, tx);
      const first = weeklyClasses(sessions)[0];
      if (cohort.status !== 'open' || (first && first.startsAt <= now)) {
        throw conflict('This cohort is not taking sign-ups', 'signups_closed');
      }
      if (cohort.signupsOpenAt && cohort.signupsOpenAt > now) {
        throw new AppError(
          409,
          'signups_not_open',
          'Sign-ups for this cohort are not open yet',
          undefined,
          {
            signupsOpenAt: cohort.signupsOpenAt.toISOString(),
          },
        );
      }
      const everyoneFrom = cohort.signupsOpenAt
        ? new Date(cohort.signupsOpenAt.getTime() + PRIORITY_HOURS * HOUR)
        : null;
      if (everyoneFrom && everyoneFrom > now) {
        const onList = await tx.query.waitlist.findFirst({
          where: and(
            eq(waitlist.programId, program.id),
            eq(waitlist.userId, userId),
            isNull(waitlist.leftAt),
          ),
        });
        if (!onList) {
          throw new AppError(
            409,
            'waitlist_priority',
            'Waitlist members choose first. Sign-ups open to everyone soon.',
            undefined,
            { opensToEveryoneAt: everyoneFrom.toISOString() },
          );
        }
      }
      const enrolled = await tx.query.enrolments.findFirst({
        where: and(
          eq(enrolments.cohortId, cohort.id),
          eq(enrolments.userId, userId),
          inArray(enrolments.status, [...ACTIVE]),
        ),
      });
      if (enrolled) throw conflict("You're already in this cohort", 'already_enrolled');

      // A new choice replaces the member's earlier hold (another date, or a retry).
      await tx
        .update(seatHolds)
        .set({ releasedAt: now })
        .where(
          and(
            eq(seatHolds.userId, userId),
            isNull(seatHolds.convertedAt),
            isNull(seatHolds.releasedAt),
          ),
        );
      const { members, held } = await this.placesTaken(cohort.id, userId, tx);
      if (members + held >= cohort.capacity) {
        throw conflict('This cohort is full. Pick another start date.', 'cohort_full');
      }
      const [hold] = await tx
        .insert(seatHolds)
        .values({
          cohortId: cohort.id,
          userId,
          displayName,
          expiresAt: new Date(now.getTime() + HOLD_MINUTES * MINUTE),
        })
        .returning();
      return {
        holdId: hold!.id,
        cohortId: cohort.id,
        expiresAt: hold!.expiresAt,
        /** Send these to POST /v1/checkout as the item's productSlug and metadata. */
        checkout: {
          productSlug: program.productSlug,
          metadata: { coachingHoldId: hold!.id, cohortId: cohort.id },
        },
      };
    });
  }

  /** "Back": gives the place up. */
  async release(holdId: string, userId: string) {
    const rows = await this.ctx.db
      .update(seatHolds)
      .set({ releasedAt: this.ctx.now() })
      .where(
        and(
          eq(seatHolds.id, holdId),
          eq(seatHolds.userId, userId),
          isNull(seatHolds.convertedAt),
          isNull(seatHolds.releasedAt),
        ),
      )
      .returning();
    if (rows.length === 0) throw notFound('No such hold', 'hold_not_found');
  }

  /** The member's current hold, if any (to resume checkout). */
  async activeHold(userId: string) {
    const hold = await this.ctx.db.query.seatHolds.findFirst({
      where: and(
        eq(seatHolds.userId, userId),
        isNull(seatHolds.convertedAt),
        isNull(seatHolds.releasedAt),
        gt(seatHolds.expiresAt, this.ctx.now()),
      ),
    });
    return hold ? { holdId: hold.id, cohortId: hold.cohortId, expiresAt: hold.expiresAt } : null;
  }

  // ── staff ────────────────────────────────────────────────────────────────────────────────

  /**
   * A new cohort and its classes: week 1 at `firstClassAt`, then every 7 days at the same local
   * time (7:00 PM stays 7:00 PM when the clocks change), plus the welcome call if given.
   */
  async create(input: CohortInput) {
    const program = await loadProgram(this.ctx);
    const timeZone = input.timeZone ?? 'America/New_York';
    if (localDate(input.firstClassAt, timeZone) < input.startsOn) {
      throw badRequest(
        'The first class must be on or after the start date',
        undefined,
        'bad_dates',
      );
    }
    const weeks = await this.ctx.db
      .select()
      .from(programWeeks)
      .where(eq(programWeeks.programId, program.id))
      .orderBy(asc(programWeeks.week));
    const minutes = input.classMinutes ?? 60;
    return this.ctx.db.transaction(async (tx) => {
      const [cohort] = await tx
        .insert(cohorts)
        .values({
          programId: program.id,
          name: input.name ?? cohortName(input.startsOn),
          season: seasonOf(input.startsOn),
          startsOn: input.startsOn,
          timeZone,
          capacity: input.capacity ?? program.defaultCapacity,
          status: input.status ?? 'draft',
          signupsOpenAt: input.signupsOpenAt ?? null,
        })
        .returning();
      const rows = weeks.map((w, i) => ({
        cohortId: cohort!.id,
        week: w.week,
        title: w.title,
        startsAt: i === 0 ? input.firstClassAt : addLocalDays(input.firstClassAt, 7 * i, timeZone),
        minutes,
      }));
      if (input.welcomeCallAt) {
        rows.unshift({
          cohortId: cohort!.id,
          week: 0,
          title: 'Welcome call · Meet your cohort',
          startsAt: input.welcomeCallAt,
          minutes: 30,
        });
      }
      const sessions = await tx.insert(cohortSessions).values(rows).returning();
      return this.adminView(cohort!, sessions);
    });
  }

  async update(id: string, changes: CohortChanges) {
    const cohort = await this.load(id);
    if (changes.capacity !== undefined) {
      const { members } = await this.placesTaken(id);
      if (changes.capacity < members) {
        throw conflict(`${members} members are already in this cohort`, 'capacity_below_members');
      }
    }
    const [row] = await this.ctx.db
      .update(cohorts)
      .set({
        name: changes.name ?? cohort.name,
        capacity: changes.capacity ?? cohort.capacity,
        status: changes.status ?? cohort.status,
        signupsOpenAt:
          changes.signupsOpenAt === undefined ? cohort.signupsOpenAt : changes.signupsOpenAt,
      })
      .where(eq(cohorts.id, id))
      .returning();
    return this.adminView(row!);
  }

  async list() {
    const program = await loadProgram(this.ctx);
    const rows = await this.ctx.db
      .select()
      .from(cohorts)
      .where(eq(cohorts.programId, program.id))
      .orderBy(asc(cohorts.startsOn));
    return { cohorts: await Promise.all(rows.map((c) => this.view(c))) };
  }

  /** A cohort for the admin app: its classes and members. */
  async adminView(cohort: Cohort, sessions?: CohortSession[]) {
    const list = sessions ?? (await this.sessionsOf(cohort.id));
    const members = await this.ctx.db
      .select()
      .from(enrolments)
      .where(eq(enrolments.cohortId, cohort.id))
      .orderBy(asc(enrolments.joinedAt));
    return {
      ...(await this.view(cohort, list)),
      sessions: list
        .sort((a, b) => a.week - b.week)
        .map((s) => ({
          id: s.id,
          week: s.week,
          title: s.title,
          startsAt: s.startsAt,
          minutes: s.minutes,
          cancelledAt: s.cancelledAt,
          endedAt: s.endedAt,
          replayStatus: s.replayStatus,
        })),
      enrolments: members.map((e) => ({
        id: e.id,
        userId: e.userId,
        email: e.email,
        displayName: e.displayName,
        status: e.status,
        orderId: e.orderId,
        paymentPlan: e.paymentPlan,
        joinedAt: e.joinedAt,
      })),
    };
  }

  async detail(id: string) {
    return this.adminView(await this.load(id));
  }

  private async session(id: string, db: Db = this.ctx.db) {
    const [session] = await db.select().from(cohortSessions).where(eq(cohortSessions.id, id));
    if (!session) throw notFound('Class not found', 'class_not_found');
    return session;
  }

  /** Members of a cohort who should hear about its classes. */
  async activeMembers(cohortId: string, db: Db = this.ctx.db) {
    return db
      .select()
      .from(enrolments)
      .where(
        and(
          eq(enrolments.cohortId, cohortId),
          eq(enrolments.status, 'active'),
          isNotNull(enrolments.userId),
        ),
      );
  }

  /** Moves a class (another day or time); members are told. */
  async moveSession(id: string, changes: { startsAt?: Date; minutes?: number; title?: string }) {
    return this.ctx.db.transaction(async (tx) => {
      const session = await this.session(id, tx);
      if (session.cancelledAt) throw conflict('This class was cancelled', 'class_cancelled');
      if (endsAt(session) <= this.ctx.now() || session.endedAt) {
        throw conflict('This class has already taken place', 'class_over');
      }
      const moved = changes.startsAt && changes.startsAt.getTime() !== session.startsAt.getTime();
      const [updated] = await tx
        .update(cohortSessions)
        .set({
          startsAt: changes.startsAt ?? session.startsAt,
          minutes: changes.minutes ?? session.minutes,
          title: changes.title ?? session.title,
          // A new time: new reminders, and a new room (the old one opened at the old time).
          ...(moved
            ? {
                remindedDayAt: null,
                remindedHourAt: null,
                roomName: null,
                roomUrl: null,
                roomId: null,
              }
            : {}),
        })
        .where(eq(cohortSessions.id, id))
        .returning();
      if (moved) {
        const cohort = await this.load(session.cohortId);
        for (const member of await this.activeMembers(session.cohortId, tx)) {
          await enqueueEvent(tx, CoachingEvents.classRescheduled, {
            userId: member.userId,
            sessionId: id,
            cohortId: session.cohortId,
            week: session.week,
            title: updated!.title,
            previousStartsAt: session.startsAt.toISOString(),
            startsAt: updated!.startsAt.toISOString(),
            minutes: updated!.minutes,
            timeZone: cohort.timeZone,
          });
        }
      }
      return updated!;
    });
  }

  async cancelSession(id: string, reason: string | undefined) {
    return this.ctx.db.transaction(async (tx) => {
      const session = await this.session(id, tx);
      if (session.cancelledAt) return session;
      const [updated] = await tx
        .update(cohortSessions)
        .set({ cancelledAt: this.ctx.now(), replayStatus: 'none' })
        .where(eq(cohortSessions.id, id))
        .returning();
      const cohort = await this.load(session.cohortId);
      for (const member of await this.activeMembers(session.cohortId, tx)) {
        await enqueueEvent(tx, CoachingEvents.classCancelled, {
          userId: member.userId,
          sessionId: id,
          cohortId: session.cohortId,
          week: session.week,
          title: session.title,
          startsAt: session.startsAt.toISOString(),
          minutes: session.minutes,
          timeZone: cohort.timeZone,
          reason: reason ?? null,
        });
      }
      return updated!;
    });
  }
}
