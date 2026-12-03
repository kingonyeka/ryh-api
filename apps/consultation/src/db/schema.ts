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

export const schema = { assessments, assessmentAnswers, outboxMessages };
export type ConsultationSchema = typeof schema;
export type Assessment = typeof assessments.$inferSelect;
export type AssessmentAnswer = typeof assessmentAnswers.$inferSelect;
