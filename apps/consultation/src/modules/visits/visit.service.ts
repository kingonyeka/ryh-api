import { createHash, randomBytes } from 'node:crypto';
import { and, asc, eq, gte, inArray, isNull, lt, lte, or } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { isExclusionViolation } from '@ryh/db';
import { AppError, conflict, notFound } from '@ryh/http';
import type { Logger } from '@ryh/logger';
import {
  bookings,
  calendarFeeds,
  clinicians,
  reports,
  type Booking,
  type ConsultationSchema,
} from '../../db/schema';
import { ConsultationEvents } from '../../shared/events';
import { enqueueEvent, type Db } from '../../shared/outbox';
import { addDaysToDate, todayIn, zonedTimeToUtc } from '../../shared/time';
import type { AvailabilityService } from '../booking/availability.service';
import type { BookingAccess, BookingService } from '../booking/booking.service';
import { VISIT_TYPES, type VisitTypeKey } from '../booking/visit-types';
import { calendarFeed } from './ics';
import type { VideoRooms } from './video';

export interface VisitSettings {
  /** The gateway's public URL, for the calendar feed link. */
  publicApiUrl: string;
}

const HOUR = 3_600_000;
const MINUTE = 60_000;
/** A room opens this long before the visit and closes this long after it ends. */
const ROOM_OPENS_BEFORE = 30 * MINUTE;
const ROOM_CLOSES_AFTER = 60 * MINUTE;
/** Past the end with nobody admitted → "missed"; in a call → "completed" after this. */
const WAIT_GRACE = 15 * MINUTE;
const CALL_GRACE = 60 * MINUTE;

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

type StaffAction = { staffId: string };

/**
 * The visit itself, once paid: the waiting room, the video call (Daily.co), Dr. Dieter's day,
 * reschedule and cancel (24-hour rule, staff can override), reminders and the calendar feed.
 *
 * The waiting room is ours, not Daily's: the member checks in, Dr. Dieter admits them, and only
 * then do they get a token for the room. Nobody can be in the room without a token.
 */
export class VisitService {
  constructor(
    private readonly db: NodePgDatabase<ConsultationSchema>,
    private readonly bookings: BookingService,
    private readonly availability: AvailabilityService,
    private readonly video: VideoRooms,
    private readonly logger: Logger,
    private readonly settings: VisitSettings,
  ) {}

  // ── helpers ──────────────────────────────────────────────────────────────────────────────────
  private async confirmed(id: string, access: BookingAccess, db: Db = this.db) {
    const row = await this.bookings.load(id, access, db);
    if (row.status !== 'confirmed') {
      throw conflict('This consultation is not booked', 'visit_not_booked');
    }
    return row;
  }

  private async clinicianName(row: Booking) {
    const clinician = await this.db.query.clinicians.findFirst({
      where: eq(clinicians.id, row.clinicianId),
    });
    return clinician?.displayName ?? 'Dr. Dieter';
  }

  private async update(id: string, set: Partial<Booking>, db: Db = this.db) {
    const [row] = await db.update(bookings).set(set).where(eq(bookings.id, id)).returning();
    return row!;
  }

  /** Makes the Daily room the first time someone needs it (opens 30 min before, closes 1 h after). */
  private async ensureRoom(row: Booking) {
    if (row.roomName && row.roomUrl) return { name: row.roomName, url: row.roomUrl };
    const room = await this.video.createRoom({
      name: `ryh-${row.reference.toLowerCase()}-${randomBytes(3).toString('hex')}`,
      opensAt: new Date(row.startsAt.getTime() - ROOM_OPENS_BEFORE),
      closesAt: new Date(row.endsAt.getTime() + ROOM_CLOSES_AFTER),
    });
    // Two people joining at once: the first room saved wins; the other is deleted.
    const [saved] = await this.db
      .update(bookings)
      .set({ roomName: room.name, roomUrl: room.url })
      .where(and(eq(bookings.id, row.id), isNull(bookings.roomName)))
      .returning();
    if (saved) return room;
    await this.video.deleteRoom(room.name);
    const current = await this.db.query.bookings.findFirst({ where: eq(bookings.id, row.id) });
    return { name: current!.roomName!, url: current!.roomUrl! };
  }

  private async tokenFor(row: Booking, who: { owner: boolean; name: string; id: string }) {
    const room = await this.ensureRoom(row);
    const expiresAt = new Date(row.endsAt.getTime() + ROOM_CLOSES_AFTER);
    const token = await this.video.createToken({
      roomName: room.name,
      owner: who.owner,
      userName: who.name,
      userId: who.id,
      expiresAt,
    });
    return { provider: this.video.name, roomUrl: room.url, token, expiresAt };
  }

  // ── the member: waiting room and call ──────────────────────────────────────────────────────
  /** The waiting room screen (poll every few seconds until `admitted`). */
  async visit(id: string, access: BookingAccess) {
    const row = await this.confirmed(id, access);
    const policy = this.bookings.policy(row);
    const now = Date.now();
    return {
      bookingId: row.id,
      reference: row.reference,
      state: row.visitState,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      checkInFrom: policy.checkInFrom,
      canCheckIn: policy.canCheckIn,
      checkedInAt: row.checkedInAt,
      /** Dr. Dieter let them in: call POST …/visit/join for the room. */
      admitted: row.visitState === 'admitted' || row.visitState === 'in_progress',
      clinician: {
        name: await this.clinicianName(row),
        inRoom: row.clinicianJoinedAt !== null,
        runningLateMinutes: row.runningLateMinutes,
      },
      minutesToStart: Math.max(0, Math.ceil((row.startsAt.getTime() - now) / MINUTE)),
    };
  }

  /** "I'm here": into the waiting room (from 15 minutes before until the end). */
  async checkIn(
    id: string,
    access: BookingAccess,
    input: { transcriptConsent?: boolean | undefined } = {},
  ) {
    const row = await this.confirmed(id, access);
    if (row.visitState === 'scheduled') {
      if (!this.bookings.policy(row).canCheckIn) {
        throw new AppError(
          409,
          'too_early',
          'The waiting room opens 15 minutes before your visit',
          undefined,
          {
            checkInFrom: this.bookings.policy(row).checkInFrom,
          },
        );
      }
      await this.db
        .update(bookings)
        .set({
          visitState: 'waiting',
          checkedInAt: new Date(),
          transcriptConsent: input.transcriptConsent ?? null,
        })
        .where(and(eq(bookings.id, id), eq(bookings.visitState, 'scheduled')));
    } else if (!['waiting', 'admitted', 'in_progress'].includes(row.visitState ?? '')) {
      throw conflict('This visit has ended', 'visit_over');
    }
    return this.visit(id, access);
  }

  /** "Join the call": only once admitted. Returns the room and a personal token. */
  async join(id: string, access: BookingAccess) {
    const row = await this.confirmed(id, access);
    if (row.visitState !== 'admitted' && row.visitState !== 'in_progress') {
      throw conflict(
        row.visitState === 'waiting' || row.visitState === 'scheduled'
          ? 'Dr. Dieter will let you in shortly'
          : 'This visit has ended',
        row.visitState === 'waiting' || row.visitState === 'scheduled'
          ? 'not_admitted'
          : 'visit_over',
      );
    }
    const join = await this.tokenFor(row, {
      owner: false,
      name: row.fullName ?? 'Member',
      id: row.userId ?? row.id,
    });
    if (row.visitState === 'admitted') {
      await this.update(row.id, { visitState: 'in_progress' });
    }
    return join;
  }

  // ── the member: reschedule and cancel ──────────────────────────────────────────────────────
  /**
   * Moves a paid visit (same type). Members: until 24 hours before, twice per booking. Staff
   * (`override`) any time. The calendar invite is updated and reminders start over.
   */
  async reschedule(
    id: string,
    access: BookingAccess,
    startsAt: Date,
    override?: StaffAction & { reason?: string | undefined },
  ) {
    const row = await this.confirmed(id, access);
    if (!override) {
      const policy = this.bookings.policy(row);
      if (row.visitState !== 'scheduled') throw conflict('This visit has started', 'visit_started');
      if (Date.now() >= policy.changeBy.getTime()) {
        throw new AppError(
          409,
          'too_late_to_change',
          "Visits can't be moved within 24 hours. Please contact the care team.",
          undefined,
          { changeBy: policy.changeBy },
        );
      }
      if (!policy.canReschedule) {
        throw conflict(
          'This visit has been moved as many times as allowed. Please contact the care team.',
          'reschedule_limit',
        );
      }
    } else if (
      row.visitState !== 'scheduled' &&
      row.visitState !== 'no_show' &&
      row.visitState !== 'missed'
    ) {
      throw conflict('This visit has started', 'visit_started');
    }
    if (startsAt.getTime() === row.startsAt.getTime()) {
      throw conflict('That is already the time', 'same_time');
    }
    const type = row.visitType as VisitTypeKey;
    const { minutes } = await this.availability.isWorkingSlot(type, startsAt);
    let updated: Booking;
    try {
      updated = await this.db.transaction(async (tx) => {
        const [moved] = await tx
          .update(bookings)
          .set({
            startsAt,
            endsAt: new Date(startsAt.getTime() + minutes * MINUTE),
            rescheduleCount: row.rescheduleCount + 1,
            visitState: 'scheduled',
            roomName: null,
            roomUrl: null,
            checkedInAt: null,
            admittedAt: null,
            clinicianJoinedAt: null,
            endedAt: null,
            runningLateMinutes: null,
            reminderDaySentAt: null,
            reminderHourSentAt: null,
          })
          .where(and(eq(bookings.id, id), eq(bookings.status, 'confirmed')))
          .returning();
        if (!moved) throw conflict('This consultation is not booked', 'visit_not_booked');
        await enqueueEvent(tx, ConsultationEvents.bookingRescheduled, {
          ...(await this.bookings.eventPayload(moved)),
          previousStartsAt: row.startsAt.toISOString(),
          rescheduledBy: override ? 'staff' : 'member',
          reason: override?.reason ?? null,
        });
        return moved;
      });
    } catch (err) {
      if (!isExclusionViolation(err)) throw err;
      const next = await this.availability.nextAvailable(type, startsAt, row.timeZone, 3);
      throw new AppError(
        409,
        'slot_taken',
        'That time was just booked. Here are the next available times.',
        undefined,
        {
          nextAvailable: next,
        },
      );
    }
    if (row.roomName) await this.video.deleteRoom(row.roomName);
    return this.bookings.view(updated);
  }

  /**
   * Cancels a paid visit. Members: until 24 hours before, always refunded in full. Staff: any
   * time, refund or not. Commerce refunds the order when it sees `refund: true`.
   */
  async cancel(
    id: string,
    access: BookingAccess,
    input: { reason?: string | undefined },
    override?: StaffAction & { refund: boolean },
  ) {
    const row = await this.confirmed(id, access);
    if (!override) {
      if (row.visitState !== 'scheduled') throw conflict('This visit has started', 'visit_started');
      const { changeBy } = this.bookings.policy(row);
      if (Date.now() >= changeBy.getTime()) {
        throw new AppError(
          409,
          'too_late_to_change',
          "Visits can't be cancelled or refunded within 24 hours. Please contact the care team.",
          undefined,
          { changeBy },
        );
      }
    }
    const refund = override ? override.refund : true;
    const updated = await this.db.transaction(async (tx) => {
      const [cancelled] = await tx
        .update(bookings)
        .set({
          status: 'cancelled',
          cancelledAt: new Date(),
          cancelReason: input.reason ?? (override ? 'staff_cancelled' : 'member_cancelled'),
          cancelledBy: override ? 'staff' : 'member',
        })
        .where(and(eq(bookings.id, id), eq(bookings.status, 'confirmed')))
        .returning();
      if (!cancelled) throw conflict('This consultation is not booked', 'visit_not_booked');
      await enqueueEvent(tx, ConsultationEvents.bookingCancelled, {
        ...(await this.bookings.eventPayload(cancelled)),
        reason: override ? 'staff_cancelled' : 'member_cancelled',
        note: input.reason ?? null,
        cancelledBy: override ? 'staff' : 'member',
        /** Commerce refunds the order in full. */
        refund: refund && cancelled.orderId !== null,
      });
      return cancelled;
    });
    if (row.roomName) await this.video.deleteRoom(row.roomName);
    return this.bookings.view(updated);
  }

  // ── Dr. Dieter and the care team ───────────────────────────────────────────────────────────
  /** "Today": the clinic day's visits (New York date by default), with who is waiting. */
  async day(date?: string) {
    const clinician = await this.db.query.clinicians.findFirst();
    const zone = clinician?.timeZone ?? 'America/New_York';
    const day = date ?? todayIn(zone);
    const from = zonedTimeToUtc(day, 0, zone);
    const to = zonedTimeToUtc(addDaysToDate(day, 1), 0, zone);
    const rows = await this.db
      .select()
      .from(bookings)
      .where(
        and(
          eq(bookings.status, 'confirmed'),
          gte(bookings.startsAt, from),
          lt(bookings.startsAt, to),
        ),
      )
      .orderBy(asc(bookings.startsAt));
    return {
      date: day,
      timeZone: zone,
      visits: rows.map((row) => ({
        id: row.id,
        reference: row.reference,
        state: row.visitState,
        visitType: VISIT_TYPES[row.visitType as VisitTypeKey].shortName,
        minutes: VISIT_TYPES[row.visitType as VisitTypeKey].minutes,
        startsAt: row.startsAt,
        endsAt: row.endsAt,
        member: { userId: row.userId, fullName: row.fullName, email: row.email, phone: row.phone },
        memberTimeZone: row.timeZone,
        assessmentId: row.assessmentId,
        checkedInAt: row.checkedInAt,
        transcriptConsent: row.transcriptConsent,
        waitingMinutes:
          row.visitState === 'waiting' && row.checkedInAt
            ? Math.floor((Date.now() - row.checkedInAt.getTime()) / MINUTE)
            : null,
        clinicianInRoom: row.clinicianJoinedAt !== null,
        runningLateMinutes: row.runningLateMinutes,
        rescheduleCount: row.rescheduleCount,
      })),
    };
  }

  /** Dr. Dieter opens the call (owner token: can record, remove people). */
  async clinicianJoin(id: string, staff: StaffAction & { name: string }) {
    const row = await this.confirmed(id, { asStaff: true });
    if (
      row.visitState === 'completed' ||
      row.visitState === 'no_show' ||
      row.visitState === 'missed'
    ) {
      throw conflict('This visit has ended', 'visit_over');
    }
    const join = await this.tokenFor(row, { owner: true, name: staff.name, id: staff.staffId });
    if (!row.clinicianJoinedAt) await this.update(row.id, { clinicianJoinedAt: new Date() });
    // Dr. Dieter's app starts Daily's transcription only when the member said yes.
    return { ...join, transcriptConsent: row.transcriptConsent };
  }

  /** Lets the member in from the waiting room ("Dr. Dieter is ready for you"). */
  async admit(id: string) {
    const row = await this.confirmed(id, { asStaff: true });
    if (row.visitState === 'admitted' || row.visitState === 'in_progress')
      return this.staffView(row);
    if (row.visitState !== 'waiting') {
      throw conflict("The member isn't in the waiting room yet", 'member_not_waiting');
    }
    const updated = await this.db.transaction(async (tx) => {
      const admitted = await this.update(
        id,
        { visitState: 'admitted', admittedAt: new Date(), runningLateMinutes: null },
        tx,
      );
      await enqueueEvent(
        tx,
        ConsultationEvents.visitAdmitted,
        await this.bookings.eventPayload(admitted),
      );
      return admitted;
    });
    return this.staffView(updated);
  }

  /** "Running about N minutes late": the member is told (text, in-app, email). */
  async runningLate(id: string, minutes: number) {
    const row = await this.confirmed(id, { asStaff: true });
    if (!['scheduled', 'waiting'].includes(row.visitState ?? '')) {
      throw conflict('The visit has already started or ended', 'visit_started');
    }
    const updated = await this.db.transaction(async (tx) => {
      const late = await this.update(id, { runningLateMinutes: minutes }, tx);
      await enqueueEvent(tx, ConsultationEvents.visitRunningLate, {
        ...(await this.bookings.eventPayload(late)),
        runningLateMinutes: minutes,
      });
      return late;
    });
    return this.staffView(updated);
  }

  /** "End visit": done. (The report comes next, from Dr. Dieter's notes.) */
  async complete(id: string) {
    const row = await this.confirmed(id, { asStaff: true });
    if (!['waiting', 'admitted', 'in_progress'].includes(row.visitState ?? '')) {
      throw conflict("This visit hasn't started", 'visit_not_started');
    }
    return this.staffView(await this.finish(row, 'completed'));
  }

  /** The member never came. */
  async noShow(id: string) {
    const row = await this.confirmed(id, { asStaff: true });
    if (row.visitState !== 'scheduled' && row.visitState !== 'waiting') {
      throw conflict('The visit has already started or ended', 'visit_started');
    }
    if (Date.now() < row.startsAt.getTime()) {
      throw conflict("The visit hasn't started yet", 'visit_not_started');
    }
    return this.staffView(await this.finish(row, 'no_show'));
  }

  private async finish(row: Booking, state: 'completed' | 'no_show' | 'missed') {
    const updated = await this.db.transaction(async (tx) => {
      const [done] = await tx
        .update(bookings)
        .set({ visitState: state, endedAt: new Date() })
        .where(and(eq(bookings.id, row.id), eq(bookings.visitState, row.visitState!)))
        .returning();
      if (!done) return undefined;
      // The report waits for the transcript (or Dr. Dieter's notes).
      if (state === 'completed') {
        await tx
          .insert(reports)
          .values({ bookingId: done.id, userId: done.userId, assessmentId: done.assessmentId })
          .onConflictDoNothing();
      }
      const type =
        state === 'completed'
          ? ConsultationEvents.visitCompleted
          : state === 'no_show'
            ? ConsultationEvents.visitNoShow
            : ConsultationEvents.visitMissed;
      await enqueueEvent(tx, type, await this.bookings.eventPayload(done));
      return done;
    });
    if (row.roomName && state !== 'completed') await this.video.deleteRoom(row.roomName);
    return updated ?? row;
  }

  async staffView(row: Booking) {
    return {
      ...(await this.bookings.view(row)),
      userId: row.userId,
      visitDetail: {
        checkedInAt: row.checkedInAt,
        transcriptConsent: row.transcriptConsent,
        admittedAt: row.admittedAt,
        clinicianJoinedAt: row.clinicianJoinedAt,
        endedAt: row.endedAt,
        roomName: row.roomName,
      },
    };
  }

  // ── background ─────────────────────────────────────────────────────────────────────────────
  /** Reminders: the day before and an hour before (email + in-app). */
  async sendReminders(now = new Date()) {
    let sent = 0;
    const t = now.getTime();
    const day = await this.db
      .select()
      .from(bookings)
      .where(
        and(
          eq(bookings.status, 'confirmed'),
          eq(bookings.visitState, 'scheduled'),
          isNull(bookings.reminderDaySentAt),
          gte(bookings.startsAt, new Date(t + 2 * HOUR)),
          lte(bookings.startsAt, new Date(t + 24 * HOUR)),
        ),
      );
    const hour = await this.db
      .select()
      .from(bookings)
      .where(
        and(
          eq(bookings.status, 'confirmed'),
          inArray(bookings.visitState, ['scheduled', 'waiting']),
          isNull(bookings.reminderHourSentAt),
          gte(bookings.startsAt, now),
          lte(bookings.startsAt, new Date(t + HOUR)),
        ),
      );
    for (const [rows, when, column] of [
      [day, 'day', 'reminderDaySentAt'],
      [hour, 'hour', 'reminderHourSentAt'],
    ] as const) {
      for (const row of rows) {
        await this.db.transaction(async (tx) => {
          const [claimed] = await tx
            .update(bookings)
            .set({ [column]: now })
            .where(and(eq(bookings.id, row.id), isNull(bookings[column])))
            .returning();
          if (!claimed) return;
          await enqueueEvent(tx, ConsultationEvents.visitReminder, {
            ...(await this.bookings.eventPayload(claimed)),
            when,
          });
          sent += 1;
        });
      }
    }
    return sent;
  }

  /**
   * Visits that ran out: nobody came → no_show; came but never admitted → missed (the care team
   * rebooks); admitted and an hour past the end without "End visit" → completed.
   */
  async closeOld(now = new Date()) {
    const t = now.getTime();
    const rows = await this.db
      .select()
      .from(bookings)
      .where(
        and(
          eq(bookings.status, 'confirmed'),
          or(
            and(eq(bookings.visitState, 'scheduled'), lt(bookings.endsAt, now)),
            and(eq(bookings.visitState, 'waiting'), lt(bookings.endsAt, new Date(t - WAIT_GRACE))),
            and(
              inArray(bookings.visitState, ['admitted', 'in_progress']),
              lt(bookings.endsAt, new Date(t - CALL_GRACE)),
            ),
          ),
        ),
      );
    for (const row of rows) {
      const state =
        row.visitState === 'scheduled'
          ? 'no_show'
          : row.visitState === 'waiting'
            ? 'missed'
            : 'completed';
      await this.finish(row, state);
    }
    return rows.length;
  }

  // ── calendar feed ──────────────────────────────────────────────────────────────────────────
  /** "Subscribe in your calendar": a new secret link (the old one stops working). */
  async rotateFeed(userId: string) {
    const token = randomBytes(24).toString('base64url');
    await this.db
      .insert(calendarFeeds)
      .values({ userId, tokenHash: hash(token) })
      .onConflictDoUpdate({
        target: calendarFeeds.userId,
        set: { tokenHash: hash(token), createdAt: new Date() },
      });
    const url = `${this.settings.publicApiUrl}/v1/calendar/${token}.ics`;
    return { url, webcalUrl: url.replace(/^https?:/, 'webcal:') };
  }

  /** The feed itself: upcoming and recent visits (cancelled ones marked cancelled). */
  async feed(token: string) {
    const feedRow = await this.db.query.calendarFeeds.findFirst({
      where: eq(calendarFeeds.tokenHash, hash(token)),
    });
    if (!feedRow) throw notFound('Calendar not found', 'calendar_not_found');
    const since = new Date(Date.now() - 30 * 24 * HOUR);
    const rows = await this.db
      .select()
      .from(bookings)
      .where(
        and(
          eq(bookings.userId, feedRow.userId),
          inArray(bookings.status, ['confirmed', 'cancelled']),
          gte(bookings.startsAt, since),
        ),
      )
      .orderBy(asc(bookings.startsAt));
    const events = [];
    for (const row of rows) {
      // Only visits that were booked (a released hold was never in their calendar).
      if (!row.confirmedAt) continue;
      const type = VISIT_TYPES[row.visitType as VisitTypeKey];
      events.push({
        uid: row.id,
        title: `${type.shortName} with ${await this.clinicianName(row)}`,
        description: 'Join from your Reclaim dashboard: the waiting room opens 15 minutes before.',
        startsAt: row.startsAt,
        endsAt: row.endsAt,
        sequence: row.rescheduleCount,
        cancelled: row.status === 'cancelled',
      });
    }
    return calendarFeed(events);
  }
}
