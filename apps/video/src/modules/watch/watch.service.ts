import { and, desc, eq, gte, inArray, isNull, or } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { AppError, notFound } from '@ryh/http';
import {
  videoEntitlements,
  videos,
  watchProgress,
  type Video,
  type VideoSchema,
} from '../../db/schema';
import { VideoEvents } from '../../shared/events';
import { enqueueEvent } from '../../shared/outbox';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Watched this share of the video → completed. */
const COMPLETE_AT = 0.9;

/** Vimeo player options: our own title and branding around it, no tracking cookie. */
const PLAYER_PARAMS = { dnt: '1', title: '0', byline: '0', portrait: '0', badge: '0' };

export function playerUrl(base: string, startAt: number) {
  const url = new URL(base);
  for (const [key, value] of Object.entries(PLAYER_PARAMS)) url.searchParams.set(key, value);
  // #t=1m30s: start where they stopped.
  if (startAt > 0) url.hash = `t=${Math.floor(startAt / 60)}m${startAt % 60}s`;
  return url.toString();
}

/**
 * Watching: who may play what (free: anyone; premium: bought or granted), the player URL,
 * where they stopped ("Continue watching"), and "My videos".
 */
export class WatchService {
  constructor(private readonly db: NodePgDatabase<VideoSchema>) {}

  private async find(idOrSlug: string) {
    const video = await this.db.query.videos.findFirst({
      where: UUID.test(idOrSlug) ? eq(videos.id, idOrSlug) : eq(videos.slug, idOrSlug),
    });
    if (!video) throw notFound('Video not found', 'video_not_found');
    return video;
  }

  private async owns(userId: string, videoId: string) {
    const row = await this.db.query.videoEntitlements.findFirst({
      where: and(
        eq(videoEntitlements.userId, userId),
        eq(videoEntitlements.videoId, videoId),
        isNull(videoEntitlements.revokedAt),
      ),
    });
    return row !== undefined;
  }

  /** May this person watch it? Free: published only. Premium: owners also keep archived ones. */
  private async canWatch(video: Video, userId: string | undefined) {
    if (video.tier === 'free') return video.status === 'published';
    if (video.status !== 'published' && video.status !== 'archived') return false;
    return userId ? this.owns(userId, video.id) : false;
  }

  /**
   * POST /v1/videos/:id/playback — the Vimeo player URL, only for people who may watch. The
   * video is hidden on vimeo.com and plays only inside our app's domains.
   */
  async playback(idOrSlug: string, userId?: string) {
    const video = await this.find(idOrSlug);
    const visible =
      video.status === 'published' || (video.status === 'archived' && video.tier === 'premium');
    if (!visible) throw notFound('Video not found', 'video_not_found');
    if (!(await this.canWatch(video, userId))) {
      if (!userId) {
        throw new AppError(401, 'sign_in_required', 'Sign in to watch this video');
      }
      throw new AppError(403, 'video_locked', 'Buy this video to watch it', undefined, {
        // GET /v1/products?kind=video&refId=… (commerce) for the price and the Buy button.
        purchase: { kind: 'video', refId: video.slug },
      });
    }
    if (!video.providerPlaybackId) {
      throw new AppError(409, 'video_not_ready', "This video isn't ready to play yet");
    }
    const progress = userId
      ? await this.db.query.watchProgress.findFirst({
          where: and(eq(watchProgress.userId, userId), eq(watchProgress.videoId, video.id)),
        })
      : undefined;
    const startAt = progress && !progress.completedAt ? progress.positionSeconds : 0;
    return {
      videoId: video.id,
      provider: 'vimeo' as const,
      vimeoId: video.providerAssetId,
      embedUrl: playerUrl(video.providerPlaybackId, startAt),
      startAt,
      durationSeconds: video.durationSeconds,
      /** Signed out (free video): progress isn't saved. */
      saveProgress: userId !== undefined,
    };
  }

  /**
   * PUT /v1/videos/:id/progress — the player saves this every ~15 s and on pause. At 90% the
   * video is completed (once): video.completed.v1.
   */
  async saveProgress(userId: string, idOrSlug: string, positionSeconds: number) {
    const video = await this.find(idOrSlug);
    if (!(await this.canWatch(video, userId))) {
      throw new AppError(403, 'video_locked', 'Buy this video to watch it');
    }
    const duration = video.durationSeconds;
    const position = duration ? Math.min(positionSeconds, duration) : positionSeconds;
    const finished = duration !== null && position >= duration * COMPLETE_AT;
    return this.db.transaction(async (tx) => {
      const before = await tx.query.watchProgress.findFirst({
        where: and(eq(watchProgress.userId, userId), eq(watchProgress.videoId, video.id)),
      });
      const completedAt = before?.completedAt ?? (finished ? new Date() : null);
      const [row] = await tx
        .insert(watchProgress)
        .values({ userId, videoId: video.id, positionSeconds: position, completedAt })
        .onConflictDoUpdate({
          target: [watchProgress.userId, watchProgress.videoId],
          set: { positionSeconds: position, completedAt },
        })
        .returning();
      if (completedAt && !before?.completedAt) {
        await enqueueEvent(tx, VideoEvents.completed, {
          userId,
          videoId: video.id,
          slug: video.slug,
          title: video.title,
        });
      }
      return {
        videoId: video.id,
        positionSeconds: row!.positionSeconds,
        durationSeconds: duration,
        percent: duration
          ? Math.min(100, Math.round((row!.positionSeconds / duration) * 100))
          : null,
        completed: row!.completedAt !== null,
      };
    });
  }

  private card(video: Video, progress?: typeof watchProgress.$inferSelect) {
    const duration = video.durationSeconds;
    return {
      id: video.id,
      slug: video.slug,
      title: video.title,
      tier: video.tier,
      thumbnailUrl: video.thumbnailUrl,
      durationSeconds: duration,
      positionSeconds: progress?.positionSeconds ?? 0,
      percent:
        progress && duration
          ? progress.completedAt
            ? 100
            : Math.min(99, Math.round((progress.positionSeconds / duration) * 100))
          : 0,
      completed: Boolean(progress?.completedAt),
      lastWatchedAt: progress?.updatedAt ?? null,
    };
  }

  /** GET /v1/videos/continue-watching — started, not finished, newest first. */
  async continueWatching(userId: string) {
    const rows = await this.db
      .select({ video: videos, progress: watchProgress })
      .from(watchProgress)
      .innerJoin(videos, eq(videos.id, watchProgress.videoId))
      .where(
        and(
          eq(watchProgress.userId, userId),
          isNull(watchProgress.completedAt),
          gte(watchProgress.positionSeconds, 10),
          or(eq(videos.status, 'published'), eq(videos.status, 'archived')),
        ),
      )
      .orderBy(desc(watchProgress.updatedAt))
      .limit(20);
    const cards = [];
    for (const { video, progress } of rows) {
      if (await this.canWatch(video, userId)) cards.push(this.card(video, progress));
      if (cards.length === 10) break;
    }
    return { videos: cards };
  }

  /** GET /v1/videos/library — "My videos": the premium videos they own, with progress. */
  async library(userId: string) {
    const rows = await this.db
      .select({ video: videos, entitlement: videoEntitlements })
      .from(videoEntitlements)
      .innerJoin(videos, eq(videos.id, videoEntitlements.videoId))
      .where(
        and(
          eq(videoEntitlements.userId, userId),
          isNull(videoEntitlements.revokedAt),
          inArray(videos.status, ['published', 'archived']),
        ),
      )
      .orderBy(desc(videoEntitlements.grantedAt));
    const progress = rows.length
      ? await this.db
          .select()
          .from(watchProgress)
          .where(
            and(
              eq(watchProgress.userId, userId),
              inArray(
                watchProgress.videoId,
                rows.map((r) => r.video.id),
              ),
            ),
          )
      : [];
    return {
      videos: rows.map(({ video, entitlement }) => ({
        ...this.card(
          video,
          progress.find((p) => p.videoId === video.id),
        ),
        ownedSince: entitlement.grantedAt,
        source: entitlement.source,
      })),
    };
  }
}
