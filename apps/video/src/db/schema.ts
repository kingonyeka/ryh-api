import {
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

/** free: any signed-in member can watch · premium: needs a purchase (or a staff grant). */
export const videoTier = pgEnum('video_tier', ['free', 'premium']);

/**
 * draft: being prepared by staff (no file yet) · processing: uploading to / encoding on Vimeo ·
 * ready: encoded, not yet in the catalog · failed: Vimeo couldn't process the file (upload again)
 * · published: in the catalog · archived: hidden, but people who bought it keep access.
 */
export const videoStatus = pgEnum('video_status', [
  'draft',
  'processing',
  'ready',
  'failed',
  'published',
  'archived',
]);

/**
 * catalog: a standalone video staff manage · coaching_replay: a live class recording the
 * coaching service sent (never in the catalog; coaching decides who watches it).
 */
export const videoOrigin = pgEnum('video_origin', ['catalog', 'coaching_replay']);

/** How a member got a premium video. */
export const entitlementSource = pgEnum('entitlement_source', ['purchase', 'grant']);

/**
 * The standalone videos: 3–6 free short recordings and the premium ones members can buy.
 * The 12-week coaching program is NOT here; it belongs to the coaching service.
 * Prices live in commerce (a product points at a video by its ID), never here.
 */
export const videos = pgTable(
  'videos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** For URLs, e.g. "metabolic-masterclass". */
    slug: text('slug').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    tier: videoTier('tier').notNull(),
    status: videoStatus('status').notNull().default('draft'),
    durationSeconds: integer('duration_seconds'),
    /** Public thumbnail image URL. */
    thumbnailUrl: text('thumbnail_url'),
    /** Vimeo's video ID (e.g. "1029384756"). */
    providerAssetId: text('provider_asset_id'),
    /** Vimeo's player URL for this video (player_embed_url, with its privacy hash if any). */
    providerPlaybackId: text('provider_playback_id'),
    /** Why Vimeo couldn't process it (status failed). */
    processingError: text('processing_error'),
    archivedAt: timestamptz('archived_at'),
    /** Catalog order, smallest first. */
    sortOrder: integer('sort_order').notNull().default(0),
    publishedAt: timestamptz('published_at'),
    origin: videoOrigin('origin').notNull().default('catalog'),
    /** For replays: coaching's class (session) ID. */
    originRef: text('origin_ref'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('videos_slug_key').on(table.slug),
    uniqueIndex('videos_origin_ref_key').on(table.originRef),
    index('videos_status_order_idx').on(table.status, table.sortOrder),
  ],
);

/**
 * Who may watch which premium video. Created when commerce says an order was paid
 * (commerce.order.confirmed.v1), revoked when it says it was refunded.
 */
export const videoEntitlements = pgTable(
  'video_entitlements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /**
     * identity's user ID (no foreign key: users live in identity's database). Null while a
     * guest's order waits for their account (identity.guest.provisioned fills it in).
     */
    userId: uuid('user_id'),
    videoId: uuid('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    source: entitlementSource('source').notNull(),
    /** commerce's order ID, for purchases. */
    orderId: text('order_id'),
    grantedAt: timestamptz('granted_at').notNull().defaultNow(),
    revokedAt: timestamptz('revoked_at'),
  },
  (table) => [
    uniqueIndex('video_entitlements_user_video_key').on(table.userId, table.videoId),
    index('video_entitlements_order_idx').on(table.orderId),
  ],
);

/** "Continue watching": where each member stopped in each video. */
export const watchProgress = pgTable(
  'watch_progress',
  {
    userId: uuid('user_id').notNull(),
    videoId: uuid('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    positionSeconds: integer('position_seconds').notNull().default(0),
    completedAt: timestamptz('completed_at'),
    updatedAt: updatedAt(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.videoId] })],
);

/**
 * Events from other services that were already handled. RabbitMQ may deliver an event twice;
 * checking this table first makes every consumer safe to run again (idempotent).
 */
export const processedEvents = pgTable('processed_events', {
  eventId: text('event_id').primaryKey(),
  type: text('type').notNull(),
  processedAt: timestamptz('processed_at').notNull().defaultNow(),
});

/** Transactional outbox, as in identity: events saved with the change, published afterwards. */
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
  videos,
  videoEntitlements,
  watchProgress,
  processedEvents,
  outboxMessages,
};
export type VideoSchema = typeof schema;

export type Video = typeof videos.$inferSelect;
export type VideoEntitlement = typeof videoEntitlements.$inferSelect;
