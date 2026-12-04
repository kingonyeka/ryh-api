import { createHash, randomBytes } from 'node:crypto';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  type SQL,
} from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { isExclusionViolation } from '@ryh/db';
import { AppError, badRequest, conflict, notFound } from '@ryh/http';
import type { Logger } from '@ryh/logger';
import {
  assessments,
  bookings,
  clinicians,
  type Booking,
  type ConsultationSchema,
} from '../../db/schema';
import { ConsultationEvents } from '../../shared/events';
import { enqueueEvent, type Db } from '../../shared/outbox';
import { formatClock, zoneAbbreviation } from '../../shared/time';
import type { AssessmentService } from '../assessment/assessment.service';
import type { AvailabilityService } from './availability.service';
import { VISIT_TYPES, visitTypeBySlug, type VisitTypeKey } from './visit-types';

export interface BookingAccess {
  userId?: string | undefined;
  guestToken?: string | undefined;
  /** Set by admin routes only. */
  asStaff?: boolean;
}

export interface VisitPolicy {
  /** No reschedule or refund inside this many hours (staff can override). */
  changeCutoffHours: number;
  /** Each booking can be moved this many times by the member. */
  maxReschedules: number;
  /** The waiting room opens this many minutes before. */
  checkInMinutes: number;
}

export const DEFAULT_POLICY: VisitPolicy = {
  changeCutoffHours: 24,
  maxReschedules: 2,
  checkInMinutes: 15,
};

export interface BookingSettings {
  /** "We're holding this time for you for 10 minutes." */
  holdMinutes: number;
  policy?: VisitPolicy | undefined;
}

/** The part of a commerce.order.* event that consultation reads. */
export interface OrderEvent {
  orderId: string;
  reference?: string;
  userId: string | null;
  email?: string;
  guest?: { fullName?: string; phone?: string | null } | null;
  total?: number;
  currency?: string;
  lines: {
    kind?: string;
    refId?: string | null;
    name?: string;
    metadata?: Record<string, string>;
  }[];
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const bookingNotFound = () => notFound('Booking not found', 'booking_not_found');
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const reference = () =>
  `BK-${Array.from(randomBytes(6), (b) => ALPHABET[b % ALPHABET.length]).join('')}`;

/**
 * Booking a consultation: hold a time (10 minutes), add details, pay through commerce. The
 * booking is confirmed when commerce says the order is paid (commerce.order.confirmed.v1);
 * a guest's booking moves to their account when identity creates it.
 *
 * Two members can never get the same time: Postgres refuses overlapping held/confirmed
 * bookings (an exclusion constraint), so the second click gets "That time was just booked".
 */
export class BookingService {
  constructor(
    private readonly db: NodePgDatabase<ConsultationSchema>,
    private readonly availability: AvailabilityService,
    private readonly assessments: AssessmentService,
    private readonly logger: Logger,
    private readonly settings: BookingSettings,
  ) {}

  // ── access ─────────────────────────────────────────────────────────────────────────────────
  async load(id: string, access: BookingAccess, db: Db = this.db): Promise<Booking> {
    const row = await db.query.bookings.findFirst({ where: eq(bookings.id, id) });
    if (!row) throw bookingNotFound();
    if (access.asStaff) return row;
    const asMember = access.userId !== undefined && row.userId === access.userId;
    const asGuest =
      access.guestToken !== undefined &&
      row.guestTokenHash !== null &&
      row.guestTokenHash === hashToken(access.guestToken);
    if (!asMember && !asGuest) throw bookingNotFound();
    return row;
  }

  /** Booking as the member sees it, with times in their zone. */
  async view(row: Booking) {
    const type = VISIT_TYPES[row.visitType as VisitTypeKey];
    const clinician = await this.db.query.clinicians.findFirst({
      where: eq(clinicians.id, row.clinicianId),
    });
    const now = Date.now();
    const held =
      row.status === 'held' && row.holdExpiresAt !== null && row.holdExpiresAt.getTime() > now;
    const detailsComplete = Boolean(row.fullName && row.email && row.phone);
    return {
      id: row.id,
      reference: row.reference,
      status: held || row.status !== 'held' ? row.status : 'expired',
      visitType: {
        key: type.key,
        name: type.name,
        shortName: type.shortName,
        minutes: type.minutes,
      },
      clinician: clinician
        ? { name: clinician.displayName, title: clinician.title }
        : { name: 'Dr. Dieter', title: '' },
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      timeZone: row.timeZone,
      local: {
        date: new Intl.DateTimeFormat('en-US', {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
          timeZone: row.timeZone,
        }).format(row.startsAt),
        time: formatClock(row.startsAt, row.timeZone),
        zone: zoneAbbreviation(row.startsAt, row.timeZone),
      },
      hold: held
        ? {
            expiresAt: row.holdExpiresAt,
            secondsLeft: Math.max(0, Math.floor((row.holdExpiresAt!.getTime() - now) / 1000)),
          }
        : null,
      details: { fullName: row.fullName, email: row.email, phone: row.phone },
      detailsComplete,
      assessmentId: row.assessmentId,
      orderId: row.orderId,
      claimed: row.userId !== null,
      /** What the app sends to POST /v1/checkout (commerce) as the item, once details are in. */
      checkout:
        held && detailsComplete
          ? {
              productSlug: type.productSlug,
              metadata: {
                bookingId: row.id,
                visitType: type.key,
                startsAt: row.startsAt.toISOString(),
                durationMinutes: String(type.minutes),
                timeZone: row.timeZone,
                clinician: clinician?.displayName ?? 'Dr. Dieter',
              },
              guest: row.userId
                ? null
                : { fullName: row.fullName, email: row.email, phone: row.phone },
            }
          : null,
      confirmedAt: row.confirmedAt,
      cancelledAt: row.cancelledAt,
      cancelReason: row.cancelReason,
      /** The visit, once paid: where it stands, and what the member may still do. */
      visit:
        row.status === 'confirmed' && row.visitState
          ? {
              state: row.visitState,
              runningLateMinutes: row.runningLateMinutes,
              rescheduleCount: row.rescheduleCount,
              ...this.policy(row),
            }
          : null,
      createdAt: row.createdAt,
    };
  }

  /**
   * What the member can do now: reschedule or cancel (with a refund) until 24 hours before;
   * check in from 15 minutes before until the end.
   */
  policy(row: Booking, now = Date.now()) {
    const p = this.settings.policy ?? DEFAULT_POLICY;
    const changeBy = new Date(row.startsAt.getTime() - p.changeCutoffHours * 3_600_000);
    const checkInFrom = new Date(row.startsAt.getTime() - p.checkInMinutes * 60_000);
    const open = row.status === 'confirmed' && row.visitState === 'scheduled';
    return {
      changeBy,
      canReschedule: open && now < changeBy.getTime() && row.rescheduleCount < p.maxReschedules,
      canCancel: open && now < changeBy.getTime(),
      checkInFrom,
      canCheckIn:
        row.status === 'confirmed' &&
        (row.visitState === 'scheduled' || row.visitState === 'waiting') &&
        now >= checkInFrom.getTime() &&
        now < row.endsAt.getTime(),
    };
  }

  // ── holding a time ─────────────────────────────────────────────────────────────────────────
  /** Old holds that ran out stop blocking the time (inside the same transaction). */
  private async expireStaleHolds(tx: Db, clinicianId: string) {
    await tx
      .update(bookings)
      .set({ status: 'expired' })
      .where(
        and(
          eq(bookings.clinicianId, clinicianId),
          eq(bookings.status, 'held'),
          lt(bookings.holdExpiresAt, new Date()),
        ),
      );
  }

  private async slotTaken(visitType: VisitTypeKey, startsAt: Date, timeZone: string) {
    const next = await this.availability.nextAvailable(visitType, startsAt, timeZone, 3);
    return new AppError(
      409,
      'slot_taken',
      'That time was just booked. Here are the next available times.',
      undefined,
      { nextAvailable: next },
    );
  }

  /** "Pick a time" → held for HOLD_MINUTES. Guests get a token to come back with. */
  async hold(
    input: {
      visitType: VisitTypeKey;
      startsAt: Date;
      timeZone: string;
      assessmentId?: string | undefined;
      assessmentToken?: string | undefined;
    },
    who: { userId?: string | undefined; fullName?: string | undefined; email?: string | undefined },
  ) {
    const { clinician, minutes } = await this.availability.isWorkingSlot(
      input.visitType,
      input.startsAt,
    );
    if (input.assessmentId) {
      // Must be the member's (or the guest's) own assessment.
      await this.assessments.load(input.assessmentId, {
        userId: who.userId,
        guestToken: input.assessmentToken,
      });
    }
    const guestToken = who.userId ? null : randomBytes(32).toString('base64url');
    try {
      const row = await this.db.transaction(async (tx) => {
        await this.expireStaleHolds(tx, clinician.id);
        if (who.userId) {
          // One hold at a time per member: picking another time releases the previous one.
          await tx
            .update(bookings)
            .set({ status: 'cancelled', cancelledAt: new Date(), cancelReason: 'replaced' })
            .where(and(eq(bookings.userId, who.userId), eq(bookings.status, 'held')));
        }
        const [inserted] = await tx
          .insert(bookings)
          .values({
            reference: reference(),
            userId: who.userId ?? null,
            guestTokenHash: guestToken ? hashToken(guestToken) : null,
            clinicianId: clinician.id,
            visitType: input.visitType,
            startsAt: input.startsAt,
            endsAt: new Date(input.startsAt.getTime() + minutes * 60_000),
            holdExpiresAt: new Date(Date.now() + this.settings.holdMinutes * 60_000),
            timeZone: input.timeZone,
            fullName: who.fullName ?? null,
            email: who.email ?? null,
            assessmentId: input.assessmentId ?? null,
          })
          .returning();
        return inserted!;
      });
      return { booking: await this.view(row), guestToken };
    } catch (err) {
      if (isExclusionViolation(err))
        throw await this.slotTaken(input.visitType, input.startsAt, input.timeZone);
      throw err;
    }
  }

  /** "Change": a different time for a booking still being held. The hold starts again. */
  async changeTime(id: string, access: BookingAccess, startsAt: Date) {
    const current = await this.load(id, access);
    this.assertHeld(current);
    const type = current.visitType as VisitTypeKey;
    const { minutes } = await this.availability.isWorkingSlot(type, startsAt);
    try {
      const row = await this.db.transaction(async (tx) => {
        await this.expireStaleHolds(tx, current.clinicianId);
        const [updated] = await tx
          .update(bookings)
          .set({
            startsAt,
            endsAt: new Date(startsAt.getTime() + minutes * 60_000),
            status: 'held',
            holdExpiresAt: new Date(Date.now() + this.settings.holdMinutes * 60_000),
          })
          .where(and(eq(bookings.id, id), inArray(bookings.status, ['held', 'expired'])))
          .returning();
        if (!updated) throw this.notHeld();
        return updated;
      });
      return this.view(row);
    } catch (err) {
      if (isExclusionViolation(err)) throw await this.slotTaken(type, startsAt, current.timeZone);
      throw err;
    }
  }

  private notHeld() {
    return conflict('This booking is no longer being held. Pick a time again.', 'booking_not_held');
  }

  /** Details and changes are only possible before payment. An expired hold can be picked again. */
  private assertHeld(row: Booking) {
    if (row.status !== 'held' && row.status !== 'expired') throw this.notHeld();
  }

  /** "Your details": name, email, mobile (and their zone, if it changed). */
  async setDetails(
    id: string,
    access: BookingAccess,
    details: { fullName: string; email: string; phone: string; timeZone?: string | undefined },
  ) {
    const row = await this.load(id, access);
    this.assertHeld(row);
    const [updated] = await this.db
      .update(bookings)
      .set({
        fullName: details.fullName,
        email: details.email.toLowerCase(),
        phone: details.phone,
        ...(details.timeZone ? { timeZone: details.timeZone } : {}),
      })
      .where(eq(bookings.id, id))
      .returning();
    return this.view(updated!);
  }

  /** "Back" / leaving: lets the time go at once instead of waiting for the hold to run out. */
  async release(id: string, access: BookingAccess) {
    const row = await this.load(id, access);
    this.assertHeld(row);
    const [updated] = await this.db
      .update(bookings)
      .set({ status: 'cancelled', cancelledAt: new Date(), cancelReason: 'released' })
      .where(and(eq(bookings.id, id), inArray(bookings.status, ['held', 'expired'])))
      .returning();
    return this.view(updated ?? row);
  }

  // ── members ────────────────────────────────────────────────────────────────────────────────
  /** The member's bookings: upcoming first (soonest first), then past (latest first). */
  async listForUser(userId: string) {
    const rows = await this.db
      .select()
      .from(bookings)
      .where(
        and(
          eq(bookings.userId, userId),
          inArray(bookings.status, ['confirmed', 'conflict', 'cancelled']),
        ),
      )
      .orderBy(desc(bookings.startsAt));
    const now = new Date();
    const views = await Promise.all(rows.map((row) => this.view(row)));
    return {
      upcoming: views
        .filter((b) => b.status !== 'cancelled' && b.endsAt > now)
        .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime()),
      past: views.filter((b) => b.status === 'cancelled' || b.endsAt <= now),
    };
  }

  // ── from commerce and identity (events) ────────────────────────────────────────────────────
  private bookingLines(event: OrderEvent) {
    return event.lines
      .map((line) => ({ line, bookingId: line.metadata?.bookingId }))
      .filter((x): x is { line: OrderEvent['lines'][number]; bookingId: string } =>
        Boolean(x.bookingId && /^[0-9a-f-]{36}$/.test(x.bookingId)),
      );
  }

  /**
   * commerce.order.confirmed.v1 (and reinstated): the booking is paid → confirmed. If the hold
   * ran out and someone else took the time meanwhile, it becomes a "conflict" and the care team
   * rebooks or refunds (the member is told by email).
   */
  async confirmFromOrder(event: OrderEvent) {
    for (const { line, bookingId } of this.bookingLines(event)) {
      await this.db.transaction(async (tx) => {
        const row = await tx.query.bookings.findFirst({ where: eq(bookings.id, bookingId) });
        if (!row) {
          this.logger.warn({ bookingId, orderId: event.orderId }, 'Paid for an unknown booking');
          return;
        }
        if (row.status === 'confirmed' || row.status === 'conflict') return;
        const type = VISIT_TYPES[row.visitType as VisitTypeKey];
        if (visitTypeBySlug(line.refId ?? '')?.key !== type.key) {
          this.logger.warn(
            { bookingId, orderId: event.orderId, refId: line.refId },
            'Paid with a product that does not match the visit type',
          );
          await this.markConflict(tx, row, event, 'wrong_product');
          return;
        }
        const userId = row.userId ?? event.userId ?? null;
        const set = {
          status: 'confirmed' as const,
          orderId: event.orderId,
          userId,
          email: row.email ?? event.email ?? null,
          fullName: row.fullName ?? event.guest?.fullName ?? null,
          phone: row.phone ?? event.guest?.phone ?? null,
          confirmedAt: new Date(),
          visitState: 'scheduled' as const,
          holdExpiresAt: null,
          cancelledAt: null,
          cancelReason: null,
        };
        try {
          // A savepoint, so a clash (exclusion constraint) doesn't spoil the transaction.
          const [updated] = await tx.transaction(async (sp) =>
            sp.update(bookings).set(set).where(eq(bookings.id, row.id)).returning(),
          );
          if (userId && row.assessmentId) await this.attachAssessment(tx, row.assessmentId, userId);
          await enqueueEvent(
            tx,
            ConsultationEvents.bookingConfirmed,
            await this.eventPayload(updated!, event),
          );
        } catch (err) {
          if (!isExclusionViolation(err)) throw err;
          await this.markConflict(tx, row, event, 'time_taken');
        }
      });
    }
  }

  private async markConflict(tx: Db, row: Booking, event: OrderEvent, reason: string) {
    const [updated] = await tx
      .update(bookings)
      .set({
        status: 'conflict',
        orderId: event.orderId,
        userId: row.userId ?? event.userId ?? null,
        email: row.email ?? event.email ?? null,
        cancelReason: reason,
        holdExpiresAt: null,
      })
      .where(eq(bookings.id, row.id))
      .returning();
    await enqueueEvent(tx, ConsultationEvents.bookingConflict, {
      ...(await this.eventPayload(updated!, event)),
      reason,
    });
  }

  /** commerce.order.cancelled.v1 / refunded.v1: the time is released. */
  async cancelFromOrder(event: OrderEvent, reason: 'payment_not_completed' | 'refunded') {
    for (const { bookingId } of this.bookingLines(event)) {
      await this.db.transaction(async (tx) => {
        const row = await tx.query.bookings.findFirst({ where: eq(bookings.id, bookingId) });
        if (!row || row.status === 'cancelled' || row.status === 'expired') return;
        // An unpaid checkout ending only releases a hold; a refund cancels a confirmed visit.
        if (reason === 'payment_not_completed' && row.status !== 'held') return;
        const [updated] = await tx
          .update(bookings)
          .set({
            status: 'cancelled',
            cancelledAt: new Date(),
            cancelReason: reason,
            cancelledBy: 'commerce',
            holdExpiresAt: null,
          })
          .where(eq(bookings.id, row.id))
          .returning();
        if (row.status === 'confirmed' || row.status === 'conflict') {
          await enqueueEvent(tx, ConsultationEvents.bookingCancelled, {
            ...(await this.eventPayload(updated!, event)),
            reason,
          });
        }
      });
    }
  }

  /**
   * identity.guest.provisioned.v1: the guest who paid now has an account. Their bookings for
   * that order (and the assessment they took) move to it.
   */
  async linkGuest(orderId: string, userId: string) {
    await this.db.transaction(async (tx) => {
      // The guest token keeps working: the "You're booked" page may still be polling with it
      // (the account can be ready before the page sees `confirmed`). A confirmed booking can't
      // be changed through it anyway.
      const rows = await tx
        .update(bookings)
        .set({ userId })
        .where(and(eq(bookings.orderId, orderId), isNull(bookings.userId)))
        .returning();
      for (const row of rows) {
        if (row.assessmentId) await this.attachAssessment(tx, row.assessmentId, userId);
      }
    });
  }

  private async attachAssessment(tx: Db, assessmentId: string, userId: string) {
    await tx
      .update(assessments)
      .set({ userId, guestTokenHash: null, claimedAt: new Date() })
      .where(and(eq(assessments.id, assessmentId), isNull(assessments.userId)));
  }

  async eventPayload(row: Booking, event?: OrderEvent) {
    const type = VISIT_TYPES[row.visitType as VisitTypeKey];
    const clinician = await this.db.query.clinicians.findFirst({
      where: eq(clinicians.id, row.clinicianId),
    });
    return {
      bookingId: row.id,
      reference: row.reference,
      userId: row.userId,
      /** Paid as a guest: identity sends them the "You're booked, sign in" email instead. */
      guest: event ? event.userId === null : row.userId === null,
      fullName: row.fullName,
      email: row.email,
      phone: row.phone,
      timeZone: row.timeZone,
      visitType: type.key,
      visitName: type.name,
      minutes: type.minutes,
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt.toISOString(),
      clinician: clinician?.displayName ?? 'Dr. Dieter',
      orderId: row.orderId,
      orderReference: event?.reference ?? null,
      amount: event?.total ?? null,
      currency: event?.currency ?? null,
      assessmentId: row.assessmentId,
      /** Calendar invites: bumped on every reschedule so calendars replace the old one. */
      sequence: row.rescheduleCount,
    };
  }

  // ── housekeeping and staff ─────────────────────────────────────────────────────────────────
  /** Holds that ran out become "expired" (they already stopped blocking the time). */
  async expireHolds(now = new Date()) {
    const rows = await this.db
      .update(bookings)
      .set({ status: 'expired' })
      .where(and(eq(bookings.status, 'held'), lt(bookings.holdExpiresAt, now)))
      .returning({ id: bookings.id });
    return rows.length;
  }

  async adminList(query: {
    status?: Booking['status'] | undefined;
    from?: Date | undefined;
    to?: Date | undefined;
    userId?: string | undefined;
    limit: number;
    offset: number;
  }) {
    const filters: SQL[] = [];
    if (query.status) filters.push(eq(bookings.status, query.status));
    if (query.from) filters.push(gte(bookings.startsAt, query.from));
    if (query.to) filters.push(lte(bookings.startsAt, query.to));
    if (query.userId) filters.push(eq(bookings.userId, query.userId));
    const where = filters.length ? and(...filters) : undefined;
    const [rows, [total]] = await Promise.all([
      this.db
        .select()
        .from(bookings)
        .where(where)
        .orderBy(asc(bookings.startsAt))
        .limit(query.limit)
        .offset(query.offset),
      this.db.select({ value: count() }).from(bookings).where(where),
    ]);
    const views = await Promise.all(rows.map((row) => this.view(row)));
    return {
      bookings: views.map((v, i) => ({ ...v, userId: rows[i]!.userId })),
      total: total?.value ?? 0,
    };
  }

  /** Upcoming confirmed visits count (for the admin dashboard later). */
  async upcomingCount() {
    const [row] = await this.db
      .select({ value: count() })
      .from(bookings)
      .where(and(eq(bookings.status, 'confirmed'), gt(bookings.startsAt, new Date())));
    return row?.value ?? 0;
  }
}

export const parseStartsAt = (value: string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime()))
    throw badRequest('Not a valid time', [{ field: 'startsAt', message: 'Use an ISO time' }]);
  return date;
};
