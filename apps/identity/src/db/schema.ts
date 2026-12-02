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

/** Which contact detail a change-with-code is for. */
export const contactKind = pgEnum('contact_kind', ['email', 'phone']);

/**
 * A member account. It only exists once the person has verified their sign-up code and set a
 * password (or signed in with Google or Apple), so every row here is a real, verified person.
 */
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** "Tolu Adebayo". Kept in step with first and last name when those are edited. */
    fullName: text('full_name').notNull(),
    /** Set from Profile & settings. Empty for older accounts: derived from fullName instead. */
    firstName: text('first_name'),
    lastName: text('last_name'),
    /** Always stored lowercase and trimmed, so lookups and uniqueness ignore case. */
    email: text('email').notNull(),
    /** E.164 format, e.g. +15550142290. Optional for Google and Apple sign-ups. */
    phone: text('phone'),
    status: userStatus('status').notNull().default('active'),
    emailVerifiedAt: timestamptz('email_verified_at'),
    phoneVerifiedAt: timestamptz('phone_verified_at'),
    /** Storage key of the profile photo, e.g. avatars/<id>/<random>.webp. Never a URL. */
    avatarKey: text('avatar_key'),
    /** The photo before the last change, kept so "Undo" can bring it back. */
    previousAvatarKey: text('previous_avatar_key'),
    /** IANA time zone, e.g. America/New_York. Used for reminders and quiet hours. */
    timeZone: text('time_zone').notNull().default('America/New_York'),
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
  /** For "Last changed 3 months ago". Not updated_at, which also changes on failed log-ins. */
  passwordChangedAt: timestamptz('password_changed_at').notNull().defaultNow(),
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

/** Address and emergency contact (Profile & settings). One row per user, created on first save. */
export const userProfiles = pgTable('user_profiles', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  addressLine1: text('address_line1'),
  addressLine2: text('address_line2'),
  city: text('city'),
  region: text('region'),
  postalCode: text('postal_code'),
  /** ISO 3166-1 alpha-2, e.g. US. */
  country: text('country'),
  emergencyContactName: text('emergency_contact_name'),
  emergencyContactRelationship: text('emergency_contact_relationship'),
  /** E.164 format. */
  emergencyContactPhone: text('emergency_contact_phone'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * Changing email or phone: a 6-digit code goes to the NEW address, and the change only
 * happens once it is entered. Only the latest request per user and kind is usable.
 */
export const contactChanges = pgTable(
  'contact_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: contactKind('kind').notNull(),
    /** The new email (lowercase) or phone (E.164). */
    newValue: text('new_value').notNull(),
    codeHash: text('code_hash').notNull(),
    codeAttempts: integer('code_attempts').notNull().default(0),
    codeExpiresAt: timestamptz('code_expires_at').notNull(),
    codeSentAt: timestamptz('code_sent_at').notNull(),
    /** Set when used, or when a newer request replaced this one. */
    closedAt: timestamptz('closed_at'),
    createdAt: createdAt(),
  },
  (table) => [index('contact_changes_user_kind_idx').on(table.userId, table.kind)],
);

/**
 * Notifications tab: which channels each kind of message may use, plus quiet hours.
 * No row means the defaults. The comms service receives every change as an event.
 */
export const notificationPreferences = pgTable('notification_preferences', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  /** { visit_reminders: { email: true, sms: true, in_app: true }, ... } */
  channels: jsonb('channels').notNull(),
  quietHoursEnabled: boolean('quiet_hours_enabled').notNull().default(true),
  /** Local time in the member's time zone, "HH:MM". */
  quietHoursStart: text('quiet_hours_start').notNull().default('21:00'),
  quietHoursEnd: text('quiet_hours_end').notNull().default('07:00'),
  updatedAt: updatedAt(),
});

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
  userProfiles,
  contactChanges,
  notificationPreferences,
  outboxMessages,
};
export type IdentitySchema = typeof schema;

export type User = typeof users.$inferSelect;
export type Registration = typeof registrations.$inferSelect;
export type UserProfile = typeof userProfiles.$inferSelect;
export type ContactChange = typeof contactChanges.$inferSelect;
