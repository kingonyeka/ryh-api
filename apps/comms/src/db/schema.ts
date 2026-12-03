import {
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
import type { ChannelMatrix, QuietHours } from '@ryh/events';

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => timestamptz('created_at').notNull().defaultNow();
const updatedAt = () =>
  timestamptz('updated_at')
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** Channels that send something out (in-app notifications are rows in `notifications`). */
export const deliveryChannel = pgEnum('delivery_channel', ['email', 'sms']);

/**
 * pending: waiting to be sent (now, after quiet hours, or for a retry) · sent: the provider
 * accepted it · failed: gave up after 5 tries · skipped: the member switched this channel off.
 */
export const deliveryStatus = pgEnum('delivery_status', ['pending', 'sent', 'failed', 'skipped']);

/**
 * How to reach each member: comms' own copy, kept up to date from identity's events
 * (user.registered, user.updated, contact.changed). Other services' events only need a userId.
 */
export const contacts = pgTable('contacts', {
  userId: uuid('user_id').primaryKey(),
  fullName: text('full_name').notNull(),
  email: text('email'),
  phone: text('phone'),
  timeZone: text('time_zone').notNull().default('America/New_York'),
  updatedAt: updatedAt(),
});

/** Each member's Notifications tab, copied from identity.notification_preferences.updated.v1. */
export const notificationSettings = pgTable('notification_settings', {
  userId: uuid('user_id').primaryKey(),
  channels: jsonb('channels').$type<ChannelMatrix>().notNull(),
  quietHours: jsonb('quiet_hours').$type<QuietHours>().notNull(),
  updatedAt: updatedAt(),
});

/** Events already handled, so an event RabbitMQ delivers twice is only acted on once. */
export const processedEvents = pgTable('processed_events', {
  eventId: text('event_id').primaryKey(),
  type: text('type').notNull(),
  processedAt: timestamptz('processed_at').notNull().defaultNow(),
});

/** Every email and SMS: waiting, sent, failed or skipped. Also the queue the dispatcher sends from. */
export const deliveries = pgTable(
  'deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** The event that caused it. One email and one SMS at most per event. */
    eventId: text('event_id').notNull(),
    /** The catalog entry, e.g. "identity.password_changed". */
    notificationKey: text('notification_key').notNull(),
    userId: uuid('user_id'),
    channel: deliveryChannel('channel').notNull(),
    /** Email address or E.164 phone number. */
    destination: text('destination').notNull(),
    /** Subject/HTML/text or SMS body. Cleared once sent: it can contain codes and links. */
    content: jsonb('content').$type<DeliveryContent>(),
    status: deliveryStatus('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    /** Not before this time: quiet hours, retries, or (later) scheduled reminders. */
    sendAfter: timestamptz('send_after').notNull().defaultNow(),
    lastError: text('last_error'),
    providerMessageId: text('provider_message_id'),
    sentAt: timestamptz('sent_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('deliveries_event_channel_key').on(table.eventId, table.channel),
    index('deliveries_due_idx').on(table.status, table.sendAfter),
    index('deliveries_user_idx').on(table.userId, table.createdAt),
  ],
);

/** The bell: in-app notifications, newest first. */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull(),
    eventId: text('event_id').notNull(),
    notificationKey: text('notification_key').notNull(),
    /** Notification category (null for account and security messages). */
    category: text('category'),
    title: text('title').notNull(),
    body: text('body').notNull(),
    /** Where tapping it goes in the app, e.g. /reports/123. */
    link: text('link'),
    readAt: timestamptz('read_at'),
    createdAt: createdAt(),
  },
  (table) => [
    index('notifications_user_created_idx').on(table.userId, table.createdAt),
    uniqueIndex('notifications_event_key').on(table.eventId),
  ],
);

export type DeliveryContent =
  | {
      kind: 'email';
      subject: string;
      html: string;
      text: string;
      attachments?: { filename: string; contentType: string; contentBase64: string }[];
    }
  | { kind: 'sms'; body: string };

export const schema = {
  contacts,
  notificationSettings,
  processedEvents,
  deliveries,
  notifications,
};
export type CommsSchema = typeof schema;

export type Contact = typeof contacts.$inferSelect;
export type Delivery = typeof deliveries.$inferSelect;
export type InAppNotification = typeof notifications.$inferSelect;
