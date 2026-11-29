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

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => timestamptz('created_at').notNull().defaultNow();
const updatedAt = () =>
  timestamptz('updated_at')
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** active: can sign in · disabled: blocked by staff */
export const userStatus = pgEnum('user_status', ['active', 'disabled']);

/** What an emailed link is for. Each purpose has its own lifetime and rules. */
export const tokenPurpose = pgEnum('token_purpose', ['magic_link', 'password_reset']);

export const oauthProvider = pgEnum('oauth_provider', ['google', 'apple']);

/**
 * A member account. It only exists once the person has verified their sign-up code and set a
 * password (or signed in with Google or Apple), so every row here is a real, verified person.
 */
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    fullName: text('full_name').notNull(),
    /** Always stored lowercase and trimmed, so lookups and uniqueness ignore case. */
    email: text('email').notNull(),
    /** E.164 format, e.g. +15550142290. Optional for Google and Apple sign-ups. */
    phone: text('phone'),
    status: userStatus('status').notNull().default('active'),
    emailVerifiedAt: timestamptz('email_verified_at'),
    phoneVerifiedAt: timestamptz('phone_verified_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('users_email_key').on(table.email),
    uniqueIndex('users_phone_key').on(table.phone),
  ],
);

/**
 * A sign-up in progress (screens: Your details → Verify it's you → Create a password).
 * Kept apart from users so an unverified sign-up never becomes an account.
 */
export const registrations = pgTable(
  'registrations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    fullName: text('full_name').notNull(),
    email: text('email').notNull(),
    phone: text('phone').notNull(),
    /** HMAC of the 6-digit code. Only the latest code is stored, so only it works. */
    codeHash: text('code_hash').notNull(),
    codeAttempts: integer('code_attempts').notNull().default(0),
    codeExpiresAt: timestamptz('code_expires_at').notNull(),
    codeSentAt: timestamptz('code_sent_at').notNull(),
    verifiedAt: timestamptz('verified_at'),
    /** HMAC of the token that lets the person set their password after verifying. */
    completionTokenHash: text('completion_token_hash'),
    completionTokenExpiresAt: timestamptz('completion_token_expires_at'),
    completedAt: timestamptz('completed_at'),
    createdAt: createdAt(),
  },
  (table) => [
    index('registrations_email_idx').on(table.email),
    uniqueIndex('registrations_completion_token_key').on(table.completionTokenHash),
  ],
);

/** Kept apart from users so password data is never loaded by accident. */
export const passwordCredentials = pgTable('password_credentials', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  /** Argon2id hash in PHC format; it records its own settings, so they can change later. */
  passwordHash: text('password_hash').notNull(),
  failedAttempts: integer('failed_attempts').notNull().default(0),
  lockedUntil: timestamptz('locked_until'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * Sign-in links and reset links sent by email. Only an HMAC of the token is stored, so a
 * database leak can't be used to sign anyone in. Each is single-use and short-lived.
 */
export const oneTimeTokens = pgTable(
  'one_time_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    purpose: tokenPurpose('purpose').notNull(),
    tokenHash: text('token_hash').notNull(),
    /** For sign-in links: whether "Keep me logged in" was ticked when it was requested. */
    persistentSession: boolean('persistent_session').notNull().default(false),
    expiresAt: timestamptz('expires_at').notNull(),
    consumedAt: timestamptz('consumed_at'),
    createdAt: createdAt(),
  },
  (table) => [
    index('one_time_tokens_user_purpose_idx').on(table.userId, table.purpose),
    uniqueIndex('one_time_tokens_hash_key').on(table.tokenHash),
  ],
);

/** One row per signed-in device. The refresh token is rotated on every use. */
export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    refreshTokenHash: text('refresh_token_hash').notNull(),
    /** The token this one replaced. If it's ever presented again, the session was stolen. */
    previousRefreshTokenHash: text('previous_refresh_token_hash'),
    /** "Keep me logged in": a 30-day session instead of one that ends when the browser closes. */
    persistent: boolean('persistent').notNull().default(false),
    userAgent: text('user_agent'),
    ipAddress: text('ip_address'),
    createdAt: createdAt(),
    lastUsedAt: timestamptz('last_used_at').notNull().defaultNow(),
    expiresAt: timestamptz('expires_at').notNull(),
    revokedAt: timestamptz('revoked_at'),
  },
  (table) => [
    index('sessions_user_idx').on(table.userId),
    uniqueIndex('sessions_refresh_token_hash_key').on(table.refreshTokenHash),
    index('sessions_previous_refresh_token_hash_idx').on(table.previousRefreshTokenHash),
  ],
);

/** Google and Apple sign-ins linked to a user. */
export const oauthAccounts = pgTable(
  'oauth_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: oauthProvider('provider').notNull(),
    /** The provider's stable user ID ("sub"). Emails can change; this can't. */
    providerUserId: text('provider_user_id').notNull(),
    email: text('email'),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('oauth_accounts_provider_user_key').on(table.provider, table.providerUserId),
    index('oauth_accounts_user_idx').on(table.userId),
  ],
);

/**
 * Transactional outbox: events (e.g. "send this sign-up code") are saved in the same
 * transaction as the change that caused them, then published to RabbitMQ for the comms
 * service. If the transaction rolls back, no event exists; if RabbitMQ is down, nothing is lost.
 */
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
  users,
  registrations,
  passwordCredentials,
  oneTimeTokens,
  sessions,
  oauthAccounts,
  outboxMessages,
};
export type IdentitySchema = typeof schema;

export type User = typeof users.$inferSelect;
export type Registration = typeof registrations.$inferSelect;
