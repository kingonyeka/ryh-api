import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => timestamptz('created_at').notNull().defaultNow();
const updatedAt = () =>
  timestamptz('updated_at')
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** A file kept in private storage (assignment uploads, slides, templates, resources). */
export interface StoredFile {
  id: string;
  /** Storage key, e.g. "submissions/<userId>/<random>.pdf". Never a URL: links are signed. */
  key: string;
  name: string;
  bytes: number;
  contentType: string;
}

/** A short video lesson for a week (a video in the video service, by ID or slug). */
export interface Lesson {
  key: string;
  title: string;
  minutes: number;
  /** The video service's video ID, so "watched" comes from video.completed.v1. */
  videoId: string | null;
}

export interface AssignmentQuestion {
  key: string;
  prompt: string;
}

export interface QuizQuestion {
  key: string;
  prompt: string;
  options: { key: string; text: string }[];
  /** The right option's key. Never sent to members before they submit. */
  answer: string;
  /** Shown with the result ("Juice raises blood sugar fast…"). */
  explanation: string;
}

// ── the program ─────────────────────────────────────────────────────────────────────────────

/**
 * The 12-week coaching program (one for now: the 12-Week Metabolic Reset). Its price lives in
 * commerce: the product whose slug is `productSlug` (kind "program").
 */
export const programs = pgTable(
  'programs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull(),
    title: text('title').notNull(),
    tagline: text('tagline').notNull().default(''),
    description: text('description').notNull().default(''),
    /** commerce's product slug (kind "program"). */
    productSlug: text('product_slug').notNull(),
    weeks: integer('weeks').notNull().default(12),
    /** Places per cohort unless a cohort says otherwise. */
    defaultCapacity: integer('default_capacity').notNull().default(15),
    coachName: text('coach_name').notNull().default('Dr. Dieter'),
    coachTitle: text('coach_title').notNull().default('Lead Physician'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex('programs_slug_key').on(table.slug)],
);

/** One week of the program: its topic, short video lessons and downloadable resources. */
export const programWeeks = pgTable(
  'program_weeks',
  {
    programId: uuid('program_id')
      .notNull()
      .references(() => programs.id, { onDelete: 'cascade' }),
    week: integer('week').notNull(),
    title: text('title').notNull(),
    summary: text('summary').notNull().default(''),
    lessons: jsonb('lessons').$type<Lesson[]>().notNull().default([]),
    resources: jsonb('resources').$type<StoredFile[]>().notNull().default([]),
    updatedAt: updatedAt(),
  },
  (table) => [primaryKey({ columns: [table.programId, table.week] })],
);

/** The week's assignment ("3-day meal timing log"): reviewed by Dr. Dieter within 48 hours. */
export const assignments = pgTable(
  'assignments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id')
      .notNull()
      .references(() => programs.id, { onDelete: 'cascade' }),
    week: integer('week').notNull(),
    title: text('title').notNull(),
    instructions: text('instructions').notNull().default(''),
    questions: jsonb('questions').$type<AssignmentQuestion[]>().notNull().default([]),
    /** "What Dr. Dieter looks for". */
    lookFor: jsonb('look_for').$type<string[]>().notNull().default([]),
    template: jsonb('template').$type<StoredFile | null>(),
    minutes: integer('minutes').notNull().default(15),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex('assignments_program_week_key').on(table.programId, table.week)],
);

/** The week's check-in quiz: 5 questions, pass with 80%, retake any time. */
export const quizzes = pgTable(
  'quizzes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id')
      .notNull()
      .references(() => programs.id, { onDelete: 'cascade' }),
    week: integer('week').notNull(),
    title: text('title').notNull(),
    questions: jsonb('questions').$type<QuizQuestion[]>().notNull().default([]),
    passPercent: integer('pass_percent').notNull().default(80),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex('quizzes_program_week_key').on(table.programId, table.week)],
);

// ── cohorts and classes ─────────────────────────────────────────────────────────────────────

/** Winter (Jan), spring (Apr), summer (Jul), fall (Oct): one cohort per season. */
export const season = pgEnum('season', ['winter', 'spring', 'summer', 'fall']);

/**
 * draft: being set up (hidden) · open: taking sign-ups · closed: no more sign-ups (full or
 * started) · cancelled. Whether it is running or finished follows from its classes' dates.
 */
export const cohortStatus = pgEnum('cohort_status', ['draft', 'open', 'closed', 'cancelled']);

export const cohorts = pgTable(
  'cohorts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id')
      .notNull()
      .references(() => programs.id),
    /** "January cohort". */
    name: text('name').notNull(),
    season: season('season').notNull(),
    /** "Starts Mon 11 Jan 2027". */
    startsOn: date('starts_on', { mode: 'string' }).notNull(),
    /** Classes are shown in this time zone ("Tuesdays · 7:00 PM ET"). */
    timeZone: text('time_zone').notNull().default('America/New_York'),
    capacity: integer('capacity').notNull(),
    status: cohortStatus('status').notNull().default('draft'),
    /** When sign-ups open. Waitlisted members may sign up from then; everyone else 48 h later. */
    signupsOpenAt: timestamptz('signups_open_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index('cohorts_program_start_idx').on(table.programId, table.startsOn)],
);

/** Replays: waiting for the class to end → processing (on its way to Vimeo) → ready. */
export const replayStatus = pgEnum('replay_status', [
  'waiting',
  'processing',
  'ready',
  'failed',
  'none',
]);

/**
 * A live group class (week 1–12), or the welcome call (week 0). Each has its own private
 * Daily room, made when the first person joins.
 */
export const cohortSessions = pgTable(
  'cohort_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    cohortId: uuid('cohort_id')
      .notNull()
      .references(() => cohorts.id, { onDelete: 'cascade' }),
    week: integer('week').notNull(),
    title: text('title').notNull(),
    startsAt: timestamptz('starts_at').notNull(),
    minutes: integer('minutes').notNull().default(60),
    cancelledAt: timestamptz('cancelled_at'),
    /** Set when Dr. Dieter ends the class (otherwise it ends at startsAt + minutes). */
    endedAt: timestamptz('ended_at'),
    roomName: text('room_name'),
    roomUrl: text('room_url'),
    /** Daily's room ID (its recordings and transcripts are listed by it). */
    roomId: text('room_id'),
    replayStatus: replayStatus('replay_status').notNull().default('waiting'),
    /** How many times the job asked Daily for the recording. */
    replayChecks: integer('replay_checks').notNull().default(0),
    replayVideoId: text('replay_video_id'),
    replayPlayerUrl: text('replay_player_url'),
    replayDurationSeconds: integer('replay_duration_seconds'),
    replayThumbnailUrl: text('replay_thumbnail_url'),
    replayReadyAt: timestamptz('replay_ready_at'),
    /** The class transcript ("Speaker: words" lines), for search under the replay. */
    transcript: text('transcript'),
    slides: jsonb('slides').$type<StoredFile | null>(),
    /** Reminders sent: the day before and an hour before. */
    remindedDayAt: timestamptz('reminded_day_at'),
    remindedHourAt: timestamptz('reminded_hour_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('cohort_sessions_cohort_week_key').on(table.cohortId, table.week),
    index('cohort_sessions_starts_idx').on(table.startsAt),
  ],
);

// ── people ──────────────────────────────────────────────────────────────────────────────────

/** A place held for 15 minutes while the member pays ("Place held 14:52"). */
export const seatHolds = pgTable(
  'seat_holds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    cohortId: uuid('cohort_id')
      .notNull()
      .references(() => cohorts.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    displayName: text('display_name'),
    expiresAt: timestamptz('expires_at').notNull(),
    /** Set when the payment came in and the place became an enrolment. */
    convertedAt: timestamptz('converted_at'),
    releasedAt: timestamptz('released_at'),
    createdAt: createdAt(),
  },
  (table) => [index('seat_holds_cohort_idx').on(table.cohortId, table.expiresAt)],
);

/**
 * active · paused (an installment is late) · cancelled (never paid in full, or removed) ·
 * refunded.
 */
export const enrolmentStatus = pgEnum('enrolment_status', [
  'active',
  'paused',
  'cancelled',
  'refunded',
]);

/** A member's place in a cohort, made when commerce says the order is paid. */
export const enrolments = pgTable(
  'enrolments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    cohortId: uuid('cohort_id')
      .notNull()
      .references(() => cohorts.id),
    /** identity's user ID. Null while a guest's order waits for their account. */
    userId: uuid('user_id'),
    email: text('email'),
    /** Shown to classmates as first name and last initial. */
    displayName: text('display_name'),
    orderId: text('order_id'),
    paymentPlan: text('payment_plan'),
    status: enrolmentStatus('status').notNull().default('active'),
    joinedAt: timestamptz('joined_at').notNull().defaultNow(),
    statusChangedAt: timestamptz('status_changed_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('enrolments_cohort_user_key')
      .on(table.cohortId, table.userId)
      .where(sql`${table.userId} IS NOT NULL`),
    index('enrolments_user_idx').on(table.userId),
    index('enrolments_order_idx').on(table.orderId),
  ],
);

/** Who joined each live class, and how useful they found it (1–5). */
export const attendance = pgTable(
  'attendance',
  {
    sessionId: uuid('session_id')
      .notNull()
      .references(() => cohortSessions.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    firstJoinedAt: timestamptz('first_joined_at').notNull().defaultNow(),
    joins: integer('joins').notNull().default(1),
    rating: integer('rating'),
    ratedAt: timestamptz('rated_at'),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.userId] })],
);

/** Where each member is in each replay ("Watched 40 of 61 min"). */
export const replayProgress = pgTable(
  'replay_progress',
  {
    sessionId: uuid('session_id')
      .notNull()
      .references(() => cohortSessions.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    positionSeconds: integer('position_seconds').notNull().default(0),
    completedAt: timestamptz('completed_at'),
    updatedAt: updatedAt(),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.userId] })],
);

/** Lessons watched to the end (from the video service's video.completed.v1). */
export const lessonProgress = pgTable(
  'lesson_progress',
  {
    userId: uuid('user_id').notNull(),
    videoId: text('video_id').notNull(),
    completedAt: timestamptz('completed_at').notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.videoId] })],
);

export const submissionStatus = pgEnum('submission_status', ['draft', 'submitted', 'reviewed']);

/** A member's assignment: a draft, then submitted, then reviewed with Dr. Dieter's feedback. */
export const submissions = pgTable(
  'submissions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    assignmentId: uuid('assignment_id')
      .notNull()
      .references(() => assignments.id, { onDelete: 'cascade' }),
    enrolmentId: uuid('enrolment_id')
      .notNull()
      .references(() => enrolments.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    /** Answers by question key. */
    answers: jsonb('answers').$type<Record<string, string>>().notNull().default({}),
    files: jsonb('files').$type<StoredFile[]>().notNull().default([]),
    status: submissionStatus('status').notNull().default('draft'),
    submittedAt: timestamptz('submitted_at'),
    feedback: text('feedback'),
    /** "Your focus for Week 4: protein snack at 4 pm". */
    focusNext: text('focus_next'),
    reviewerId: uuid('reviewer_id'),
    reviewerName: text('reviewer_name'),
    reviewedAt: timestamptz('reviewed_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('submissions_assignment_enrolment_key').on(table.assignmentId, table.enrolmentId),
    index('submissions_status_idx').on(table.status, table.submittedAt),
  ],
);

/** One try at a quiz. Answers are saved as the member goes ("Save & exit"). */
export const quizAttempts = pgTable(
  'quiz_attempts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    quizId: uuid('quiz_id')
      .notNull()
      .references(() => quizzes.id, { onDelete: 'cascade' }),
    enrolmentId: uuid('enrolment_id')
      .notNull()
      .references(() => enrolments.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    answers: jsonb('answers').$type<Record<string, string>>().notNull().default({}),
    submittedAt: timestamptz('submitted_at'),
    correct: integer('correct'),
    total: integer('total'),
    scorePercent: integer('score_percent'),
    passed: boolean('passed'),
    startedAt: createdAt(),
  },
  (table) => [index('quiz_attempts_enrolment_quiz_idx').on(table.enrolmentId, table.quizId)],
);

/** "Join the waitlist": told when the next cohort's sign-ups open, 48 hours before others. */
export const waitlist = pgTable(
  'waitlist',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    programId: uuid('program_id')
      .notNull()
      .references(() => programs.id),
    userId: uuid('user_id').notNull(),
    email: text('email'),
    createdAt: createdAt(),
    /** The cohort whose opening they were told about. */
    notifiedCohortId: uuid('notified_cohort_id'),
    notifiedAt: timestamptz('notified_at'),
    leftAt: timestamptz('left_at'),
  },
  (table) => [
    uniqueIndex('waitlist_program_user_key')
      .on(table.programId, table.userId)
      .where(sql`${table.leftAt} IS NULL`),
  ],
);

/** The private calendar link ("Add all 12 classes to your calendar"): its token's hash. */
export const calendarFeeds = pgTable('calendar_feeds', {
  userId: uuid('user_id').primaryKey(),
  tokenHash: text('token_hash').notNull().unique(),
  createdAt: createdAt(),
});

/** Events from other services already handled (RabbitMQ may deliver twice). */
export const processedEvents = pgTable('processed_events', {
  eventId: text('event_id').primaryKey(),
  type: text('type').notNull(),
  processedAt: timestamptz('processed_at').notNull().defaultNow(),
});

/** Transactional outbox, as in the other services. */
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

export const schema = {
  programs,
  programWeeks,
  assignments,
  quizzes,
  cohorts,
  cohortSessions,
  seatHolds,
  enrolments,
  attendance,
  replayProgress,
  lessonProgress,
  submissions,
  quizAttempts,
  waitlist,
  calendarFeeds,
  processedEvents,
  outboxMessages,
};
export type CoachingSchema = typeof schema;

export type Program = typeof programs.$inferSelect;
export type ProgramWeek = typeof programWeeks.$inferSelect;
export type Assignment = typeof assignments.$inferSelect;
export type Quiz = typeof quizzes.$inferSelect;
export type Cohort = typeof cohorts.$inferSelect;
export type CohortSession = typeof cohortSessions.$inferSelect;
export type SeatHold = typeof seatHolds.$inferSelect;
export type Enrolment = typeof enrolments.$inferSelect;
export type Submission = typeof submissions.$inferSelect;
export type QuizAttempt = typeof quizAttempts.$inferSelect;
