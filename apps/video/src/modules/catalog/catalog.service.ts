import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { notFound } from '@ryh/http';
import { videoEntitlements, videos, type Video, type VideoSchema } from '../../db/schema';

/**
 * What the member may do with a video:
 *   free       a free video (sign-in needed to watch)
 *   owned      a premium video they bought or were given
 *   locked     a premium video they haven't bought (show "Buy")
 */
export type VideoAccess = 'free' | 'owned' | 'locked';

export interface CatalogVideo {
  id: string;
  slug: string;
  title: string;
  description: string;
  tier: Video['tier'];
  durationSeconds: number | null;
  thumbnailUrl: string | null;
  publishedAt: Date | null;
  access: VideoAccess;
}

/** The public list of free and premium videos, with what the signed-in member can watch. */
export class CatalogService {
  constructor(private readonly db: NodePgDatabase<VideoSchema>) {}

  async list(userId?: string): Promise<CatalogVideo[]> {
    const rows = await this.db.query.videos.findMany({
      where: eq(videos.status, 'published'),
      orderBy: [asc(videos.sortOrder), asc(videos.publishedAt)],
    });
    const owned = await this.ownedIds(
      userId,
      rows.filter((row) => row.tier === 'premium').map((row) => row.id),
    );
    return rows.map((row) => toCatalogVideo(row, owned));
  }

  async get(slug: string, userId?: string): Promise<CatalogVideo> {
    const row = await this.db.query.videos.findFirst({
      where: and(eq(videos.slug, slug), eq(videos.status, 'published')),
    });
    if (!row) throw notFound('Video not found', 'video_not_found');
    const owned = await this.ownedIds(userId, row.tier === 'premium' ? [row.id] : []);
    return toCatalogVideo(row, owned);
  }

  private async ownedIds(userId: string | undefined, videoIds: string[]): Promise<Set<string>> {
    if (!userId || videoIds.length === 0) return new Set();
    const rows = await this.db
      .select({ videoId: videoEntitlements.videoId })
      .from(videoEntitlements)
      .where(
        and(
          eq(videoEntitlements.userId, userId),
          inArray(videoEntitlements.videoId, videoIds),
          isNull(videoEntitlements.revokedAt),
        ),
      );
    return new Set(rows.map((row) => row.videoId));
  }
}

function toCatalogVideo(row: Video, owned: Set<string>): CatalogVideo {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    tier: row.tier,
    durationSeconds: row.durationSeconds,
    thumbnailUrl: row.thumbnailUrl,
    publishedAt: row.publishedAt,
    access: row.tier === 'free' ? 'free' : owned.has(row.id) ? 'owned' : 'locked',
  };
}
