import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { Profile } from '../modules/assessment/profile';

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => timestamptz('created_at').notNull().defaultNow();
const updatedAt = () =>
  timestamptz('updated_at')
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/**
 * draft      being answered (online questions)
 * submitted  the member finished the online half: a preliminary profile exists
 * completed  Dr. Dieter added the call answers and finished it: the full profile
 */
export const assessmentStatus = pgEnum('assessment_status', ['draft', 'submitted', 'completed']);
/** Who gave an answer: the member online, or Dr. Dieter's team from the call. */
export const answerSource = pgEnum('answer_source', ['member', 'call']);

export const assessments = pgTable(
  'assessments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Null until a guest signs up or pays (then the assessment is claimed). */
    userId: uuid('user_id'),
    /** Guests prove it's theirs with a secret token (only its SHA-256 is kept). */
    guestTokenHash: text('guest_token_hash'),
    status: assessmentStatus('status').notNull().default('draft'),
    /** The question bank version it was scored with. */
    version: integer('version').notNull(),
    /** The latest scored profile (on submit, and whenever answers change afterwards). */
    profile: jsonb('profile').$type<Profile>(),
    score: integer('score'),
    level: text('level'),
    /** For the PDF: given by the member, from their token, or at checkout. */
    fullName: text('full_name'),
    email: text('email'),
    submittedAt: timestamptz('submitted_at'),
    completedAt: timestamptz('completed_at'),
    completedById: uuid('completed_by_id'),
    claimedAt: timestamptz('claimed_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index('assessments_user_idx').on(table.userId, table.createdAt),
    uniqueIndex('assessments_guest_token_key').on(table.guestTokenHash),
    index('assessments_guest_cleanup_idx').on(table.createdAt),
  ],
);

export const assessmentAnswers = pgTable(
  'assessment_answers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    assessmentId: uuid('assessment_id')
      .notNull()
      .references(() => assessments.id, { onDelete: 'cascade' }),
    questionKey: text('question_key').notNull(),
    /** The validated answer; null when skipped ("Skip" or "Prefer not to say"). */
    value: jsonb('value'),
    skipped: boolean('skipped').notNull().default(false),
    source: answerSource('source').notNull().default('member'),
    /** Staff member who recorded a call answer. */
    recordedById: uuid('recorded_by_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('assessment_answers_question_key').on(table.assessmentId, table.questionKey),
  ],
);

// ── Bookings ─────────────────────────────────────────────────────────────────────────────────

/** Who sees members. Today only Dr. Dieter; the shape allows more later. */
export const clinicians = pgTable('clinicians', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Stable name for code and seeds, e.g. "dr-dieter". */
  key: text('key').notNull().unique(),
  displayName: text('display_name').notNull(),
  title: text('title').notNull().default(''),
  /** Working hours are set in this zone (IANA), so daylight saving is handled. */
  timeZone: text('time_zone').notNull(),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Weekly working hours: one row per block (e.g. Tue 09:00–12:00 and Tue 13:00–17:00). */
export const availabilityRules = pgTable(
  'availability_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clinicianId: uuid('clinician_id')
      .notNull()
      .references(() => clinicians.id, { onDelete: 'cascade' }),
    /** 0 = Sunday … 6 = Saturday */
    weekday: integer('weekday').notNull(),
    /** Minutes after midnight in the clinician's zone: 540 = 09:00. */
    startMinute: integer('start_minute').notNull(),
    endMinute: integer('end_minute').notNull(),
    createdAt: createdAt(),
  },
  (table) => [index('availability_rules_clinician_idx').on(table.clinicianId, table.weekday)],
);

/** Days off and blocked hours (holidays, conferences). */
export const timeOff = pgTable(
  'time_off',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clinicianId: uuid('clinician_id')
      .notNull()
      .references(() => clinicians.id, { onDelete: 'cascade' }),
    startsAt: timestamptz('starts_at').notNull(),
    endsAt: timestamptz('ends_at').notNull(),
    reason: text('reason').notNull().default(''),
    createdById: uuid('created_by_id'),
    createdAt: createdAt(),
  },
  (table) => [index('time_off_clinician_idx').on(table.clinicianId, table.startsAt)],
);

/**
 * held       a time is held for the member while they pay (HOLD_MINUTES)
 * confirmed  paid (or included): the visit is booked
 * expired    the hold ran out before payment
 * cancelled  released, refunded, or cancelled
 * conflict   paid after the hold ran out and someone else took the time: the care team rebooks
 */
export const bookingStatus = pgEnum('booking_status', [
  'held',
  'confirmed',
  'expired',
  'cancelled',
  'conflict',
]);

/**
 * A paid visit, from booked to done:
 *   scheduled → waiting (member checked in, in the waiting room) → admitted (Dr. Dieter let them
 *   in) → in_progress (both in the call) → completed
 *   no_show: the member never came; missed: they waited but the call never happened.
 */
export const visitState = pgEnum('visit_state', [
  'scheduled',
  'waiting',
  'admitted',
  'in_progress',
  'completed',
  'no_show',
  'missed',
]);

export const bookings = pgTable(
  'bookings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** "BK-7Q2M4X": for emails and support. */
    reference: text('reference').notNull().unique(),
    /** Null for a guest until their account is created after payment. */
    userId: uuid('user_id'),
    /** Guests prove it's theirs with a secret token (only its SHA-256 is kept). */
    guestTokenHash: text('guest_token_hash'),
    clinicianId: uuid('clinician_id')
      .notNull()
      .references(() => clinicians.id),
    /** "fit" | "strategy" (see visit-types.ts). */
    visitType: text('visit_type').notNull(),
    startsAt: timestamptz('starts_at').notNull(),
    endsAt: timestamptz('ends_at').notNull(),
    status: bookingStatus('status').notNull().default('held'),
    holdExpiresAt: timestamptz('hold_expires_at'),
    /** The member's zone, for emails and reminders. */
    timeZone: text('time_zone').notNull(),
    fullName: text('full_name'),
    email: text('email'),
    phone: text('phone'),
    /** The assessment it was booked from, if any (Dr. Dieter reads it before the call). */
    assessmentId: uuid('assessment_id'),
    /** The commerce order that paid for it. */
    orderId: uuid('order_id'),
    confirmedAt: timestamptz('confirmed_at'),
    cancelledAt: timestamptz('cancelled_at'),
    cancelReason: text('cancel_reason'),
    /** Who cancelled: member, staff, or commerce (refund / unpaid). */
    cancelledBy: text('cancelled_by'),

    // ── the visit (once confirmed) ──
    visitState: visitState('visit_state'),
    /** The Daily room, made the first time someone joins. */
    roomName: text('room_name'),
    roomUrl: text('room_url'),
    checkedInAt: timestamptz('checked_in_at'),
    admittedAt: timestamptz('admitted_at'),
    clinicianJoinedAt: timestamptz('clinician_joined_at'),
    endedAt: timestamptz('ended_at'),
    /** "Dr. Dieter is running about 10 minutes late." */
    runningLateMinutes: integer('running_late_minutes'),
    rescheduleCount: integer('reschedule_count').notNull().default(0),
    /** Asked at check-in: may the call be transcribed for Dr. Dieter's notes? (null = not asked) */
    transcriptConsent: boolean('transcript_consent'),
    /** Reminders already sent for the current time (cleared on reschedule). */
    reminderDaySentAt: timestamptz('reminder_day_sent_at'),
    reminderHourSentAt: timestamptz('reminder_hour_sent_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index('bookings_visit_idx').on(table.status, table.visitState, table.startsAt),
    index('bookings_user_idx').on(table.userId, table.startsAt),
    index('bookings_clinician_time_idx').on(table.clinicianId, table.startsAt),
    index('bookings_order_idx').on(table.orderId),
    uniqueIndex('bookings_guest_token_key').on(table.guestTokenHash),
    // + bookings_no_overlap (an exclusion constraint) in drizzle/0002_booking_overlap.sql.
  ],
);

/** Events already handled (RabbitMQ can deliver one twice). */
export const processedEvents = pgTable('processed_events', {
  eventId: text('event_id').primaryKey(),
  type: text('type').notNull(),
  processedAt: createdAt(),
});

/** Transactional outbox (same as identity): events saved with the change that caused them. */
export const outboxMessages = pgTable(
  'outbox_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: text('type').notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: createdAt(),
    publishedAt: timestamptz('published_at'),
    publishAttempts: integer('publish_attempts').notNull().default(0),
  },
  (table) => [index('outbox_messages_unpublished_idx').on(table.createdAt)],
);

/**
 * After the call: transcript → AI draft (Claude) → Dr. Dieter reviews and edits → published to
 * the member. awaiting_transcript (no transcript or notes yet) → drafting → draft_ready (or
 * draft_failed: retry) → published.
 */
export const reportStatus = pgEnum('report_status', [
  'awaiting_transcript',
  'drafting',
  'draft_ready',
  'draft_failed',
  'published',
]);

/** One report per visit. */
export const reports = pgTable(
  'reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    userId: uuid('user_id'),
    assessmentId: uuid('assessment_id'),
    status: reportStatus('status').notNull().default('awaiting_transcript'),
    /** The call transcript (Daily, or pasted by staff). Deleted after the retention period. */
    transcript: text('transcript'),
    transcriptSource: text('transcript_source'),
    /** Daily's transcript ID (one per call session). */
    transcriptId: text('transcript_id'),
    transcriptReceivedAt: timestamptz('transcript_received_at'),
    transcriptDeletedAt: timestamptz('transcript_deleted_at'),
    /** Dr. Dieter's rough notes from the call (private; used for the draft). */
    clinicianNotes: text('clinician_notes').notNull().default(''),
    /** What the AI wrote, kept unchanged (for audit), with its call-answer suggestions. */
    aiDraft: jsonb('ai_draft'),
    aiModel: text('ai_model'),
    draftAttempts: integer('draft_attempts').notNull().default(0),
    draftStartedAt: timestamptz('draft_started_at'),
    draftedAt: timestamptz('drafted_at'),
    draftError: text('draft_error'),
    /** What the member sees (starts as the AI draft; Dr. Dieter edits it). */
    content: jsonb('content'),
    /** Only for the care team (clinical notes, flags). */
    privateNotes: text('private_notes').notNull().default(''),
    answersAppliedAt: timestamptz('answers_applied_at'),
    publishedAt: timestamptz('published_at'),
    publishedById: uuid('published_by_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('reports_booking_key').on(table.bookingId),
    index('reports_user_idx').on(table.userId, table.publishedAt),
    index('reports_status_idx').on(table.status, table.updatedAt),
  ],
);

/** "Subscribe in your calendar": one secret feed URL per member (only its hash is kept). */
export const calendarFeeds = pgTable(
  'calendar_feeds',
  {
    userId: uuid('user_id').primaryKey(),
    tokenHash: text('token_hash').notNull(),
    createdAt: createdAt(),
  },
  (table) => [uniqueIndex('calendar_feeds_token_key').on(table.tokenHash)],
);

export const schema = {
  assessments,
  assessmentAnswers,
  clinicians,
  availabilityRules,
  timeOff,
  bookings,
  calendarFeeds,
  reports,
  processedEvents,
  outboxMessages,
};
export type ConsultationSchema = typeof schema;
export type Assessment = typeof assessments.$inferSelect;
export type AssessmentAnswer = typeof assessmentAnswers.$inferSelect;
export type Clinician = typeof clinicians.$inferSelect;
export type AvailabilityRule = typeof availabilityRules.$inferSelect;
export type Booking = typeof bookings.$inferSelect;
export type Report = typeof reports.$inferSelect;
