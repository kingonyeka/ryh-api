import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { EventEnvelope } from '@ryh/events';
import { notFound } from '@ryh/http';
import type { Logger } from '@ryh/logger';
import {
  processedEvents,
  videoEntitlements,
  videos,
  type Video,
  type VideoSchema,
} from '../../db/schema';
import { ConsumedEvents, VideoEvents } from '../../shared/events';
import { enqueueEvent, type Db } from '../../shared/outbox';

interface OrderPayload {
  orderId: string;
  userId: string | null;
  lines?: { kind: string; refId: string | null }[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Who may watch which premium video. Commerce's events grant and revoke purchases (each event
 * handled once, in one transaction with its changes); staff can grant and revoke by hand.
 */
export class EntitlementService {
  constructor(
    private readonly db: NodePgDatabase<VideoSchema>,
    private readonly logger: Logger,
  ) {}

  async handle(event: EventEnvelope): Promise<'handled' | 'duplicate' | 'ignored'> {
    if (
      !(Object.values(ConsumedEvents) as string[]).includes(event.type) ||
      event.type === ConsumedEvents.replayRecorded
    ) {
      return 'ignored';
    }
    return this.db.transaction(async (tx) => {
      const [first] = await tx
        .insert(processedEvents)
        .values({ eventId: event.id, type: event.type })
        .onConflictDoNothing()
        .returning();
      if (!first) return 'duplicate';
      const payload = event.payload as unknown as OrderPayload & { userId: string };
      switch (event.type) {
        case ConsumedEvents.orderConfirmed:
        case ConsumedEvents.orderReinstated:
          return (await this.grantOrder(tx, payload)) ? 'handled' : 'ignored';
        case ConsumedEvents.orderRefunded:
          await tx
            .update(videoEntitlements)
            .set({ revokedAt: new Date() })
            .where(
              and(
                eq(videoEntitlements.orderId, payload.orderId),
                eq(videoEntitlements.source, 'purchase'),
                isNull(videoEntitlements.revokedAt),
              ),
            );
          return 'handled';
        default:
          return (await this.claimGuestOrder(tx, payload.orderId, payload.userId))
            ? 'handled'
            : 'ignored';
      }
    });
  }

  /** The videos an order's lines point at (refId is the video's ID or its slug). */
  private async videosOf(tx: Db, lines: OrderPayload['lines']) {
    const refs = (lines ?? []).filter((l) => l.kind === 'video' && l.refId).map((l) => l.refId!);
    if (refs.length === 0) return [];
    const ids = refs.filter((r) => UUID.test(r));
    const found = await tx
      .select()
      .from(videos)
      .where(or(inArray(videos.slug, refs), ids.length ? inArray(videos.id, ids) : undefined));
    const missing = refs.filter((r) => !found.some((v) => v.id === r || v.slug === r));
    if (missing.length) this.logger.warn({ refs: missing }, 'Order line for an unknown video');
    return found;
  }

  private async grantOrder(tx: Db, order: OrderPayload) {
    const list = await this.videosOf(tx, order.lines);
    for (const video of list) {
      if (order.userId) {
        await this.give(tx, order.userId, video, 'purchase', order.orderId);
      } else {
        // A guest: kept for the order until identity makes their account.
        await tx
          .insert(videoEntitlements)
          .values({ userId: null, videoId: video.id, source: 'purchase', orderId: order.orderId });
      }
    }
    return list.length > 0;
  }

  private async claimGuestOrder(tx: Db, orderId: string, userId: string) {
    const pending = await tx
      .delete(videoEntitlements)
      .where(and(eq(videoEntitlements.orderId, orderId), isNull(videoEntitlements.userId)))
      .returning();
    for (const row of pending) {
      const video = await tx.query.videos.findFirst({ where: eq(videos.id, row.videoId) });
      if (video) await this.give(tx, userId, video, 'purchase', orderId, row.revokedAt);
    }
    return pending.length > 0;
  }

  /** Access (again); "Your video is ready" only when it's new. */
  private async give(
    tx: Db,
    userId: string,
    video: Video,
    source: 'purchase' | 'grant',
    orderId: string | null,
    revokedAt: Date | null = null,
  ) {
    const existing = await tx.query.videoEntitlements.findFirst({
      where: and(eq(videoEntitlements.userId, userId), eq(videoEntitlements.videoId, video.id)),
    });
    if (existing && !existing.revokedAt) return existing;
    const values = { source, orderId, grantedAt: new Date(), revokedAt };
    const [row] = existing
      ? await tx
          .update(videoEntitlements)
          .set(values)
          .where(eq(videoEntitlements.id, existing.id))
          .returning()
      : await tx
          .insert(videoEntitlements)
          .values({ userId, videoId: video.id, ...values })
          .returning();
    if (!revokedAt) {
      await enqueueEvent(tx, VideoEvents.accessGranted, {
        userId,
        videoId: video.id,
        slug: video.slug,
        title: video.title,
        source,
        orderId,
      });
    }
    return row!;
  }

  // ── staff ──────────────────────────────────────────────────────────────────────────────────
  private async video(id: string) {
    const video = await this.db.query.videos.findFirst({ where: eq(videos.id, id) });
    if (!video) throw notFound('Video not found', 'video_not_found');
    return video;
  }

  async grants(videoId: string) {
    await this.video(videoId);
    const rows = await this.db
      .select()
      .from(videoEntitlements)
      .where(eq(videoEntitlements.videoId, videoId));
    return {
      grants: rows.map((r) => ({
        userId: r.userId,
        source: r.source,
        orderId: r.orderId,
        grantedAt: r.grantedAt,
        revokedAt: r.revokedAt,
        active: r.userId !== null && r.revokedAt === null,
      })),
    };
  }

  async grant(videoId: string, userId: string) {
    const video = await this.video(videoId);
    const row = await this.db.transaction((tx) => this.give(tx, userId, video, 'grant', null));
    return { userId: row.userId, source: row.source, grantedAt: row.grantedAt, active: true };
  }

  async revoke(videoId: string, userId: string) {
    await this.video(videoId);
    const rows = await this.db
      .update(videoEntitlements)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(videoEntitlements.videoId, videoId),
          eq(videoEntitlements.userId, userId),
          isNull(videoEntitlements.revokedAt),
        ),
      )
      .returning();
    if (rows.length === 0)
      throw notFound('That member has no access to this video', 'grant_not_found');
  }
}
