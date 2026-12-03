import { and, asc, eq, gt, inArray, lt, or, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { badRequest, notFound } from '@ryh/http';
import {
  availabilityRules,
  bookings,
  clinicians,
  timeOff,
  type Clinician,
  type ConsultationSchema,
} from '../../db/schema';
import {
  addDaysToDate,
  formatClock,
  todayIn,
  weekdayOf,
  zoneAbbreviation,
  zonedParts,
  zonedTimeToUtc,
} from '../../shared/time';
import { VISIT_TYPES, type VisitTypeKey } from './visit-types';

export interface AvailabilitySettings {
  /** Start times are on this grid within each block of working hours. */
  slotStepMinutes: number;
  /** No bookings sooner than this. */
  minNoticeMinutes: number;
  /** No bookings further ahead than this. */
  maxDaysAhead: number;
}

export interface Slot {
  startsAt: Date;
  endsAt: Date;
}

const clinicianNotFound = () => notFound('Clinician not found', 'clinician_not_found');

/**
 * Which times can be booked. Working hours are weekly blocks in the clinician's own zone;
 * time off and active bookings (held or confirmed) are taken out. Days are grouped in the
 * member's zone, so someone in Lagos sees Lagos dates and times.
 */
export class AvailabilityService {
  constructor(
    private readonly db: NodePgDatabase<ConsultationSchema>,
    private readonly settings: AvailabilitySettings,
  ) {}

  async defaultClinician(): Promise<Clinician> {
    const row = await this.db.query.clinicians.findFirst({
      where: eq(clinicians.active, true),
      orderBy: asc(clinicians.createdAt),
    });
    if (!row) throw clinicianNotFound();
    return row;
  }

  /** Every start time in working hours between two instants (before removing taken ones). */
  private async workingSlots(clinician: Clinician, from: Date, to: Date, minutes: number) {
    const rules = await this.db
      .select()
      .from(availabilityRules)
      .where(eq(availabilityRules.clinicianId, clinician.id));
    const slots: Slot[] = [];
    // Clinician dates that can overlap [from, to): a day either side covers any zone gap.
    let date = addDaysToDate(zonedParts(from, clinician.timeZone).date, -1);
    const last = addDaysToDate(zonedParts(to, clinician.timeZone).date, 1);
    while (date <= last) {
      const weekday = weekdayOf(date);
      for (const rule of rules.filter((r) => r.weekday === weekday)) {
        for (
          let start = rule.startMinute;
          start + minutes <= rule.endMinute;
          start += this.settings.slotStepMinutes
        ) {
          const startsAt = zonedTimeToUtc(date, start, clinician.timeZone);
          const endsAt = new Date(startsAt.getTime() + minutes * 60_000);
          if (startsAt >= from && startsAt < to) slots.push({ startsAt, endsAt });
        }
      }
      date = addDaysToDate(date, 1);
    }
    return slots.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  }

  /** Time ranges that can't be booked: time off, and held (unexpired) or confirmed bookings. */
  private async busy(clinicianId: string, from: Date, to: Date, ignoreBookingId?: string) {
    const now = new Date();
    const [blocked, taken] = await Promise.all([
      this.db
        .select({ startsAt: timeOff.startsAt, endsAt: timeOff.endsAt })
        .from(timeOff)
        .where(
          and(
            eq(timeOff.clinicianId, clinicianId),
            lt(timeOff.startsAt, to),
            gt(timeOff.endsAt, from),
          ),
        ),
      this.db
        .select({ id: bookings.id, startsAt: bookings.startsAt, endsAt: bookings.endsAt })
        .from(bookings)
        .where(
          and(
            eq(bookings.clinicianId, clinicianId),
            lt(bookings.startsAt, to),
            gt(bookings.endsAt, from),
            or(
              eq(bookings.status, 'confirmed'),
              and(eq(bookings.status, 'held'), gt(bookings.holdExpiresAt, now)),
            ),
            ignoreBookingId ? sql`${bookings.id} <> ${ignoreBookingId}` : undefined,
          ),
        ),
    ]);
    return { timeOff: blocked, bookings: taken };
  }

  /**
   * Slots for `days` days from `fromDate` (in the member's zone), with each one free or taken.
   * Days with no working hours at all show as closed.
   */
  async week(input: {
    visitType: VisitTypeKey;
    fromDate?: string | undefined;
    days: number;
    timeZone: string;
    ignoreBookingId?: string | undefined;
    now?: Date;
    /** Internal: don't look further ahead for the next free time. */
    skipNext?: boolean;
  }) {
    const now = input.now ?? new Date();
    const clinician = await this.defaultClinician();
    const type = VISIT_TYPES[input.visitType];
    const fromDate = input.fromDate ?? todayIn(input.timeZone, now);
    const toDate = addDaysToDate(fromDate, input.days);
    const from = zonedTimeToUtc(fromDate, 0, input.timeZone);
    const to = zonedTimeToUtc(toDate, 0, input.timeZone);

    const earliest = new Date(now.getTime() + this.settings.minNoticeMinutes * 60_000);
    const latest = new Date(now.getTime() + this.settings.maxDaysAhead * 86_400_000);
    const [working, busy] = await Promise.all([
      this.workingSlots(clinician, from, to, type.minutes),
      this.busy(clinician.id, from, to, input.ignoreBookingId),
    ]);

    const overlaps = (slot: Slot, range: { startsAt: Date; endsAt: Date }) =>
      slot.startsAt < range.endsAt && slot.endsAt > range.startsAt;

    const byDate = new Map<string, ReturnType<typeof this.slotView>[]>();
    for (const slot of working) {
      const reason =
        slot.startsAt < earliest
          ? 'too_soon'
          : slot.startsAt > latest
            ? 'too_far'
            : busy.bookings.some((b) => overlaps(slot, b))
              ? 'taken'
              : busy.timeOff.some((t) => overlaps(slot, t))
                ? 'unavailable'
                : null;
      // Past and too-soon times aren't shown at all; taken ones are (greyed out).
      if (reason === 'too_soon' || reason === 'too_far' || reason === 'unavailable') continue;
      const date = zonedParts(slot.startsAt, input.timeZone).date;
      const list = byDate.get(date) ?? [];
      list.push(this.slotView(slot, input.timeZone, reason === null));
      byDate.set(date, list);
    }

    const days = [];
    for (let date = fromDate; date < toDate; date = addDaysToDate(date, 1)) {
      const slots = byDate.get(date) ?? [];
      days.push({
        date,
        weekday: new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(
          new Date(`${date}T12:00:00Z`),
        ),
        open: slots.filter((s) => s.available).length,
        closed: slots.length === 0,
        slots,
      });
    }
    const firstFree = days.flatMap((d) => d.slots).find((s) => s.available);
    return {
      visitType: { key: type.key, name: type.name, minutes: type.minutes },
      clinician: { id: clinician.id, name: clinician.displayName, title: clinician.title },
      timeZone: input.timeZone,
      zoneLabel: zoneAbbreviation(from, input.timeZone),
      from: fromDate,
      to: addDaysToDate(toDate, -1),
      days,
      nextAvailable:
        firstFree?.startsAt ??
        (input.skipNext
          ? null
          : ((await this.nextAvailable(input.visitType, to, input.timeZone, 1))[0]?.startsAt ??
            null)),
    };
  }

  private slotView(slot: Slot, timeZone: string, available: boolean) {
    const hour = zonedParts(slot.startsAt, timeZone).hour;
    return {
      startsAt: slot.startsAt.toISOString(),
      endsAt: slot.endsAt.toISOString(),
      label: formatClock(slot.startsAt, timeZone),
      period:
        hour < 12
          ? ('morning' as const)
          : hour < 17
            ? ('afternoon' as const)
            : ('evening' as const),
      available,
    };
  }

  /** The next free times after `after` (for "That time was just booked: here are the next ones"). */
  async nextAvailable(visitType: VisitTypeKey, after: Date, timeZone: string, count = 3) {
    const found: { startsAt: string; label: string }[] = [];
    let fromDate = zonedParts(after, timeZone).date;
    for (let week = 0; week < 9 && found.length < count; week += 1) {
      const view = await this.week({
        skipNext: true,
        visitType,
        fromDate,
        days: 7,
        timeZone,
        now: new Date(),
      }).catch(() => undefined);
      if (!view) break;
      for (const slot of view.days.flatMap((d) => d.slots)) {
        if (slot.available && new Date(slot.startsAt) > after && found.length < count) {
          found.push({ startsAt: slot.startsAt, label: slot.label });
        }
      }
      fromDate = addDaysToDate(fromDate, 7);
    }
    return found;
  }

  /** Is this exact start time one of the clinician's working slots (and in the booking window)? */
  async isWorkingSlot(visitType: VisitTypeKey, startsAt: Date, now = new Date()) {
    const clinician = await this.defaultClinician();
    const minutes = VISIT_TYPES[visitType].minutes;
    if (startsAt < new Date(now.getTime() + this.settings.minNoticeMinutes * 60_000)) {
      throw badRequest('That time is too soon to book', undefined, 'slot_too_soon');
    }
    if (startsAt > new Date(now.getTime() + this.settings.maxDaysAhead * 86_400_000)) {
      throw badRequest('That time is too far ahead to book', undefined, 'slot_too_far');
    }
    const working = await this.workingSlots(
      clinician,
      startsAt,
      new Date(startsAt.getTime() + 60_000),
      minutes,
    );
    const blocked = await this.db
      .select({ id: timeOff.id })
      .from(timeOff)
      .where(
        and(
          eq(timeOff.clinicianId, clinician.id),
          lt(timeOff.startsAt, new Date(startsAt.getTime() + minutes * 60_000)),
          gt(timeOff.endsAt, startsAt),
        ),
      );
    if (!working.some((s) => s.startsAt.getTime() === startsAt.getTime()) || blocked.length > 0) {
      throw badRequest("Dr. Dieter isn't available at that time", undefined, 'slot_unavailable');
    }
    return { clinician, minutes };
  }

  // ── staff: working hours and time off ──────────────────────────────────────────────────────
  async schedule() {
    const clinician = await this.defaultClinician();
    const [rules, off] = await Promise.all([
      this.db
        .select()
        .from(availabilityRules)
        .where(eq(availabilityRules.clinicianId, clinician.id))
        .orderBy(asc(availabilityRules.weekday), asc(availabilityRules.startMinute)),
      this.db
        .select()
        .from(timeOff)
        .where(and(eq(timeOff.clinicianId, clinician.id), gt(timeOff.endsAt, new Date())))
        .orderBy(asc(timeOff.startsAt)),
    ]);
    const hhmm = (m: number) =>
      `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    return {
      clinician: {
        id: clinician.id,
        name: clinician.displayName,
        title: clinician.title,
        timeZone: clinician.timeZone,
      },
      weekly: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
        weekday,
        blocks: rules
          .filter((r) => r.weekday === weekday)
          .map((r) => ({ start: hhmm(r.startMinute), end: hhmm(r.endMinute) })),
      })),
      timeOff: off.map((t) => ({
        id: t.id,
        startsAt: t.startsAt,
        endsAt: t.endsAt,
        reason: t.reason,
      })),
    };
  }

  /** Replaces the weekly hours (and optionally the clinician's zone). Bookings are kept. */
  async setSchedule(input: {
    timeZone?: string | undefined;
    weekly: { weekday: number; blocks: { start: number; end: number }[] }[];
  }) {
    const clinician = await this.defaultClinician();
    await this.db.transaction(async (tx) => {
      if (input.timeZone) {
        await tx
          .update(clinicians)
          .set({ timeZone: input.timeZone })
          .where(eq(clinicians.id, clinician.id));
      }
      await tx.delete(availabilityRules).where(eq(availabilityRules.clinicianId, clinician.id));
      const rows = input.weekly.flatMap((day) =>
        day.blocks.map((b) => ({
          clinicianId: clinician.id,
          weekday: day.weekday,
          startMinute: b.start,
          endMinute: b.end,
        })),
      );
      if (rows.length) await tx.insert(availabilityRules).values(rows);
    });
    return this.schedule();
  }

  async addTimeOff(staffId: string, input: { startsAt: Date; endsAt: Date; reason: string }) {
    if (input.endsAt <= input.startsAt) {
      throw badRequest('The end must be after the start', [
        { field: 'endsAt', message: 'Before start' },
      ]);
    }
    const clinician = await this.defaultClinician();
    const [row] = await this.db
      .insert(timeOff)
      .values({ clinicianId: clinician.id, ...input, createdById: staffId })
      .returning();
    // Bookings already in that window stay: the care team moves them.
    const clashes = await this.db
      .select({ id: bookings.id, reference: bookings.reference, startsAt: bookings.startsAt })
      .from(bookings)
      .where(
        and(
          eq(bookings.clinicianId, clinician.id),
          inArray(bookings.status, ['confirmed']),
          lt(bookings.startsAt, input.endsAt),
          gt(bookings.endsAt, input.startsAt),
        ),
      );
    return { timeOff: row!, clashingBookings: clashes };
  }

  async removeTimeOff(id: string) {
    const deleted = await this.db.delete(timeOff).where(eq(timeOff.id, id)).returning();
    if (deleted.length === 0) throw notFound('Time off not found', 'time_off_not_found');
  }
}
