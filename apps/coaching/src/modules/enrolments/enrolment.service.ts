import { and, eq, inArray, isNull } from 'drizzle-orm';
import { isUniqueViolation } from '@ryh/db';
import { conflict, forbidden, notFound } from '@ryh/http';
import {
  cohorts,
  cohortSessions,
  enrolments,
  lessonProgress,
  seatHolds,
  type Cohort,
  type Enrolment,
} from '../../db/schema';
import { loadProgram, type Ctx } from '../../shared/context';
import { CoachingEvents } from '../../shared/events';
import { enqueueEvent, type Db } from '../../shared/outbox';
import { scheduleLabel } from '../../shared/time';
import { weeklyClasses } from '../../shared/timeline';

/** commerce's order events, as far as coaching reads them. */
export interface OrderEvent {
  orderId: string;
  userId: string | null;
  email?: string | null;
  guest?: { fullName?: string | null } | null;
  paymentPlan?: string | null;
  lines?: {
    kind: string;
    refId: string | null;
    metadata?: Record<string, string> | null;
  }[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Members' places in cohorts. Made from commerce's events (each handled once, in the same
 * transaction as its changes), or by staff by hand.
 */
export class EnrolmentService {
  constructor(private readonly ctx: Ctx) {}

  /** The program lines of an order, with the cohort (and hold) they were bought for. */
  private async programLines(tx: Db, order: OrderEvent) {
    const program = await loadProgram({ db: tx });
    const found: { cohortId: string; holdId: string | null }[] = [];
    for (const line of order.lines ?? []) {
      if (line.kind !== 'program' || line.refId !== program.productSlug) continue;
      const holdId = line.metadata?.coachingHoldId;
      const cohortId = line.metadata?.cohortId;
      if (holdId && UUID.test(holdId)) {
        const hold = await tx.query.seatHolds.findFirst({ where: eq(seatHolds.id, holdId) });
        if (hold) {
          found.push({ cohortId: hold.cohortId, holdId: hold.id });
          continue;
        }
      }
      if (cohortId && UUID.test(cohortId)) {
        found.push({ cohortId, holdId: null });
        continue;
      }
      this.ctx.logger.warn(
        { orderId: order.orderId },
        'Paid for the program without a cohort: enrol them from the admin app',
      );
    }
    return found;
  }

  /** commerce.order.confirmed (and reinstated): the place is theirs. */
  async confirmFromOrder(tx: Db, order: OrderEvent) {
    let handled = false;
    for (const { cohortId, holdId } of await this.programLines(tx, order)) {
      const cohort = await tx.query.cohorts.findFirst({ where: eq(cohorts.id, cohortId) });
      if (!cohort) {
        this.ctx.logger.warn({ cohortId, orderId: order.orderId }, 'Paid for an unknown cohort');
        continue;
      }
      const hold = holdId
        ? await tx.query.seatHolds.findFirst({ where: eq(seatHolds.id, holdId) })
        : undefined;
      if (hold) {
        await tx
          .update(seatHolds)
          .set({ convertedAt: this.ctx.now() })
          .where(eq(seatHolds.id, hold.id));
      }
      const userId = order.userId ?? hold?.userId ?? null;
      const displayName = hold?.displayName ?? order.guest?.fullName ?? null;
      await this.place(tx, cohort, {
        userId,
        email: order.email ?? null,
        displayName,
        orderId: order.orderId,
        paymentPlan: order.paymentPlan ?? null,
      });
      handled = true;
    }
    return handled;
  }

  /** Makes (or brings back) an enrolment and says "You're in". */
  private async place(
    tx: Db,
    cohort: Cohort,
    person: {
      userId: string | null;
      email: string | null;
      displayName: string | null;
      orderId: string | null;
      paymentPlan: string | null;
    },
  ) {
    const existing = person.userId
      ? await tx.query.enrolments.findFirst({
          where: and(eq(enrolments.cohortId, cohort.id), eq(enrolments.userId, person.userId)),
        })
      : await tx.query.enrolments.findFirst({
          where: and(
            eq(enrolments.cohortId, cohort.id),
            eq(enrolments.orderId, person.orderId ?? ''),
          ),
        });
    if (existing && (existing.status === 'active' || existing.status === 'paused')) {
      if (existing.status === 'paused') await this.setStatus(tx, existing, 'active');
      return existing;
    }
    const values = {
      email: person.email ?? existing?.email ?? null,
      displayName: person.displayName ?? existing?.displayName ?? null,
      orderId: person.orderId,
      paymentPlan: person.paymentPlan,
      status: 'active' as const,
      joinedAt: this.ctx.now(),
      statusChangedAt: this.ctx.now(),
    };
    const [row] = existing
      ? await tx.update(enrolments).set(values).where(eq(enrolments.id, existing.id)).returning()
      : await tx
          .insert(enrolments)
          .values({ cohortId: cohort.id, userId: person.userId, ...values })
          .returning();
    const { members } = await this.countMembers(tx, cohort.id);
    if (members > cohort.capacity) {
      this.ctx.logger.warn(
        { cohortId: cohort.id, members, capacity: cohort.capacity },
        'Cohort is over capacity (a payment came in after the hold ran out)',
      );
    }
    await enqueueEvent(tx, CoachingEvents.enrolmentConfirmed, await this.payload(tx, row!, cohort));
    return row!;
  }

  private async countMembers(tx: Db, cohortId: string) {
    const rows = await tx
      .select({ id: enrolments.id })
      .from(enrolments)
      .where(
        and(eq(enrolments.cohortId, cohortId), inArray(enrolments.status, ['active', 'paused'])),
      );
    return { members: rows.length };
  }

  /** What comms needs for "You're in" (and the other enrolment emails). */
  private async payload(tx: Db, enrolment: Enrolment, cohort: Cohort) {
    const sessions = await tx
      .select()
      .from(cohortSessions)
      .where(eq(cohortSessions.cohortId, cohort.id));
    const classes = weeklyClasses(sessions);
    const program = await loadProgram({ db: tx });
    return {
      enrolmentId: enrolment.id,
      userId: enrolment.userId,
      email: enrolment.email,
      fullName: enrolment.displayName,
      orderId: enrolment.orderId,
      programTitle: program.title,
      cohortId: cohort.id,
      cohortName: cohort.name,
      startsOn: cohort.startsOn,
      timeZone: cohort.timeZone,
      schedule: classes[0] ? scheduleLabel(classes[0].startsAt, cohort.timeZone) : null,
      firstClassAt: classes[0]?.startsAt.toISOString() ?? null,
      welcomeCallAt:
        sessions.find((s) => s.week === 0 && !s.cancelledAt)?.startsAt.toISOString() ?? null,
      classCount: classes.length,
    };
  }

  private async setStatus(tx: Db, enrolment: Enrolment, status: Enrolment['status']) {
    if (enrolment.status === status) return enrolment;
    const [row] = await tx
      .update(enrolments)
      .set({ status, statusChangedAt: this.ctx.now() })
      .where(eq(enrolments.id, enrolment.id))
      .returning();
    const cohort = (await tx.query.cohorts.findFirst({
      where: eq(cohorts.id, enrolment.cohortId),
    }))!;
    const type =
      status === 'paused'
        ? CoachingEvents.enrolmentPaused
        : status === 'active'
          ? CoachingEvents.enrolmentResumed
          : CoachingEvents.enrolmentCancelled;
    await enqueueEvent(tx, type, { ...(await this.payload(tx, row!, cohort)), status });
    return row!;
  }

  private byOrder(tx: Db, orderId: string) {
    return tx.select().from(enrolments).where(eq(enrolments.orderId, orderId));
  }

  /** commerce.installment.overdue: paused until the late payment comes in. */
  async pauseForOrder(tx: Db, orderId: string) {
    const rows = await this.byOrder(tx, orderId);
    for (const row of rows.filter((r) => r.status === 'active')) {
      await this.setStatus(tx, row, 'paused');
    }
    return rows.length > 0;
  }

  /** commerce.order.reinstated: active again (or placed, if we never saw the first payment). */
  async resumeForOrder(tx: Db, order: OrderEvent) {
    const rows = await this.byOrder(tx, order.orderId);
    if (rows.length === 0) return this.confirmFromOrder(tx, order);
    for (const row of rows.filter((r) => r.status === 'paused')) {
      await this.setStatus(tx, row, 'active');
    }
    return true;
  }

  /** commerce.order.cancelled / refunded: the place is given up (and any hold released). */
  async endForOrder(tx: Db, order: OrderEvent, status: 'cancelled' | 'refunded') {
    const holdIds = (order.lines ?? [])
      .map((l) => l.metadata?.coachingHoldId)
      .filter((id): id is string => Boolean(id && UUID.test(id)));
    if (holdIds.length) {
      await tx
        .update(seatHolds)
        .set({ releasedAt: this.ctx.now() })
        .where(and(inArray(seatHolds.id, holdIds), isNull(seatHolds.releasedAt)));
    }
    const rows = await this.byOrder(tx, order.orderId);
    for (const row of rows.filter((r) => r.status === 'active' || r.status === 'paused')) {
      await this.setStatus(tx, row, status);
    }
    return rows.length > 0 || holdIds.length > 0;
  }

  /** identity.guest.provisioned: a guest's place moves to their new account. */
  async claimGuest(tx: Db, payload: { userId: string; orderId: string; fullName?: string | null }) {
    const rows = await tx
      .select()
      .from(enrolments)
      .where(and(eq(enrolments.orderId, payload.orderId), isNull(enrolments.userId)));
    for (const row of rows) {
      try {
        // A savepoint, so a clash (already enrolled with that account) doesn't spoil the rest.
        await tx.transaction((sp) =>
          sp
            .update(enrolments)
            .set({
              userId: payload.userId,
              displayName: row.displayName ?? payload.fullName ?? null,
            })
            .where(eq(enrolments.id, row.id)),
        );
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        this.ctx.logger.warn({ enrolmentId: row.id }, 'Guest already enrolled with that account');
      }
    }
    return rows.length > 0;
  }

  /** video.completed: a lesson watched to the end. */
  async lessonWatched(tx: Db, payload: { userId: string; videoId: string }) {
    await tx
      .insert(lessonProgress)
      .values({ userId: payload.userId, videoId: payload.videoId })
      .onConflictDoNothing();
    return true;
  }

  // ── access ───────────────────────────────────────────────────────────────────────────────

  /** The member's enrolment, or 404 (someone else's looks the same as none). */
  async forMember(enrolmentId: string, userId: string, options: { allowPaused?: boolean } = {}) {
    const row = await this.ctx.db.query.enrolments.findFirst({
      where: and(eq(enrolments.id, enrolmentId), eq(enrolments.userId, userId)),
    });
    if (!row || row.status === 'cancelled' || row.status === 'refunded') {
      throw notFound('Enrolment not found', 'enrolment_not_found');
    }
    if (row.status === 'paused' && !options.allowPaused) {
      throw forbidden('Your place is paused until the late payment is made', 'enrolment_paused');
    }
    const cohort = (await this.ctx.db.query.cohorts.findFirst({
      where: eq(cohorts.id, row.cohortId),
    }))!;
    return { enrolment: row, cohort };
  }

  /** The member's enrolment in the cohort of this class. */
  async forSession(sessionId: string, userId: string) {
    const [session] = await this.ctx.db
      .select()
      .from(cohortSessions)
      .where(eq(cohortSessions.id, sessionId));
    if (!session) throw notFound('Class not found', 'class_not_found');
    const row = await this.ctx.db.query.enrolments.findFirst({
      where: and(eq(enrolments.cohortId, session.cohortId), eq(enrolments.userId, userId)),
    });
    if (!row || row.status === 'cancelled' || row.status === 'refunded') {
      throw notFound('Class not found', 'class_not_found');
    }
    if (row.status === 'paused') {
      throw forbidden('Your place is paused until the late payment is made', 'enrolment_paused');
    }
    const cohort = (await this.ctx.db.query.cohorts.findFirst({
      where: eq(cohorts.id, session.cohortId),
    }))!;
    return { session, enrolment: row, cohort };
  }

  // ── staff ────────────────────────────────────────────────────────────────────────────────

  /** Enrol someone by hand (paid another way, or a guest of Dr. Dieter). */
  async enrolByHand(
    cohortId: string,
    person: { userId: string; email?: string | undefined; displayName?: string | undefined },
  ) {
    return this.ctx.db.transaction(async (tx) => {
      const cohort = await tx.query.cohorts.findFirst({ where: eq(cohorts.id, cohortId) });
      if (!cohort) throw notFound('Cohort not found', 'cohort_not_found');
      const row = await this.place(tx, cohort, {
        userId: person.userId,
        email: person.email ?? null,
        displayName: person.displayName ?? null,
        orderId: null,
        paymentPlan: null,
      });
      return row;
    });
  }

  async changeStatus(enrolmentId: string, status: Enrolment['status']) {
    return this.ctx.db.transaction(async (tx) => {
      const row = await tx.query.enrolments.findFirst({ where: eq(enrolments.id, enrolmentId) });
      if (!row) throw notFound('Enrolment not found', 'enrolment_not_found');
      if (status === 'refunded') {
        throw conflict('Refunds are made in commerce; the place follows', 'refund_in_commerce');
      }
      return this.setStatus(tx, row, status);
    });
  }
}
