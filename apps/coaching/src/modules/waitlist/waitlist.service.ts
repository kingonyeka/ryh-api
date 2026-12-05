import { and, asc, count, eq, gt, isNull, lt, lte, ne, or } from 'drizzle-orm';
import { isUniqueViolation } from '@ryh/db';
import { notFound } from '@ryh/http';
import { cohorts, waitlist } from '../../db/schema';
import { loadProgram, type Ctx } from '../../shared/context';
import { CoachingEvents } from '../../shared/events';
import { enqueueEvent } from '../../shared/outbox';
import { PRIORITY_HOURS } from '../cohorts/cohort.service';

const HOUR = 3_600_000;

/**
 * "Join the waitlist" (no payment): when the next cohort's sign-ups open, waitlisted members
 * are told first and get 48 hours to choose a start date before everyone else.
 */
export class WaitlistService {
  constructor(private readonly ctx: Ctx) {}

  private async entry(userId: string) {
    const program = await loadProgram(this.ctx);
    const row = await this.ctx.db.query.waitlist.findFirst({
      where: and(
        eq(waitlist.programId, program.id),
        eq(waitlist.userId, userId),
        isNull(waitlist.leftAt),
      ),
    });
    return { program, row };
  }

  /** The next cohort taking (or about to take) sign-ups. */
  private async nextCohort(programId: string) {
    const [row] = await this.ctx.db
      .select()
      .from(cohorts)
      .where(
        and(
          eq(cohorts.programId, programId),
          or(eq(cohorts.status, 'draft'), eq(cohorts.status, 'open')),
          gt(cohorts.startsOn, this.ctx.now().toISOString().slice(0, 10)),
        ),
      )
      .orderBy(asc(cohorts.startsOn))
      .limit(1);
    return row;
  }

  /** "You're on the waitlist · #7 on the list · Sign-ups open Mon 15 Mar · Cohort starts Mon 12 Apr". */
  async status(userId: string) {
    const { program, row } = await this.entry(userId);
    if (!row) return { onWaitlist: false as const };
    const [ahead] = await this.ctx.db
      .select({ n: count() })
      .from(waitlist)
      .where(
        and(
          eq(waitlist.programId, program.id),
          isNull(waitlist.leftAt),
          lt(waitlist.createdAt, row.createdAt),
        ),
      );
    const next = await this.nextCohort(program.id);
    return {
      onWaitlist: true as const,
      position: (ahead?.n ?? 0) + 1,
      joinedAt: row.createdAt,
      signupsOpenAt: next?.signupsOpenAt ?? null,
      priorityHours: PRIORITY_HOURS,
      cohort: next ? { id: next.id, name: next.name, startsOn: next.startsOn } : null,
    };
  }

  async join(userId: string, email: string | undefined) {
    const { program, row } = await this.entry(userId);
    if (!row) {
      try {
        await this.ctx.db.insert(waitlist).values({
          programId: program.id,
          userId,
          email: email ?? null,
          createdAt: this.ctx.now(),
        });
      } catch (err) {
        if (!isUniqueViolation(err)) throw err; // joined twice at once
      }
    }
    return this.status(userId);
  }

  async leave(userId: string) {
    const { row } = await this.entry(userId);
    if (!row) throw notFound("You're not on the waitlist", 'not_on_waitlist');
    await this.ctx.db
      .update(waitlist)
      .set({ leftAt: this.ctx.now() })
      .where(eq(waitlist.id, row.id));
  }

  /** Job: sign-ups just opened → tell everyone on the waitlist (once per cohort). */
  async notifyOpenings() {
    const now = this.ctx.now();
    const opening = await this.ctx.db
      .select()
      .from(cohorts)
      .where(
        and(
          eq(cohorts.status, 'open'),
          lte(cohorts.signupsOpenAt, now),
          gt(cohorts.signupsOpenAt, new Date(now.getTime() - PRIORITY_HOURS * HOUR)),
        ),
      )
      .orderBy(asc(cohorts.startsOn));
    let told = 0;
    for (const cohort of opening) {
      await this.ctx.db.transaction(async (tx) => {
        const people = await tx
          .select()
          .from(waitlist)
          .where(
            and(
              eq(waitlist.programId, cohort.programId),
              isNull(waitlist.leftAt),
              or(isNull(waitlist.notifiedCohortId), ne(waitlist.notifiedCohortId, cohort.id)),
            ),
          )
          .orderBy(asc(waitlist.createdAt))
          .for('update', { skipLocked: true });
        for (const person of people) {
          await tx
            .update(waitlist)
            .set({ notifiedCohortId: cohort.id, notifiedAt: now })
            .where(eq(waitlist.id, person.id));
          await enqueueEvent(tx, CoachingEvents.waitlistOpened, {
            userId: person.userId,
            email: person.email,
            cohortId: cohort.id,
            cohortName: cohort.name,
            startsOn: cohort.startsOn,
            signupsOpenAt: cohort.signupsOpenAt!.toISOString(),
            priorityEndsAt: new Date(
              cohort.signupsOpenAt!.getTime() + PRIORITY_HOURS * HOUR,
            ).toISOString(),
          });
          told += 1;
        }
      });
    }
    return told;
  }

  /** Staff: who's waiting, in order. */
  async list() {
    const program = await loadProgram(this.ctx);
    const rows = await this.ctx.db
      .select()
      .from(waitlist)
      .where(and(eq(waitlist.programId, program.id), isNull(waitlist.leftAt)))
      .orderBy(asc(waitlist.createdAt));
    return {
      waitlist: rows.map((r, i) => ({
        position: i + 1,
        userId: r.userId,
        email: r.email,
        joinedAt: r.createdAt,
        notifiedAt: r.notifiedAt,
      })),
    };
  }
}
