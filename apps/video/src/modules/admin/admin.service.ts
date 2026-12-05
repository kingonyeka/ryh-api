import { and, asc, count, eq, inArray, isNull, isNotNull, ne } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { AppError, conflict, notFound } from '@ryh/http';
import type { Logger } from '@ryh/logger';
import { isUniqueViolation } from '@ryh/db';
import { videoEntitlements, videos, type Video, type VideoSchema } from '../../db/schema';
import { VideoEvents } from '../../shared/events';
import { enqueueEvent } from '../../shared/outbox';
import { vimeoIdFrom, type ProviderVideo, type VideoProvider } from '../vimeo/vimeo';

export interface VideoInput {
  title: string;
  slug?: string | undefined;
  description?: string | undefined;
  tier: Video['tier'];
  sortOrder?: number | undefined;
}

export const slugify = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'video';

const videoNotFound = () => notFound('Video not found', 'video_not_found');

/**
 * Staff: add videos (upload from the admin app straight to Vimeo, or link one already on
 * Vimeo), follow Vimeo's processing, publish, archive, reorder. Prices live in commerce: a
 * product with kind "video" and refId = the video's slug.
 */
export class AdminVideoService {
  constructor(
    private readonly db: NodePgDatabase<VideoSchema>,
    private readonly provider: VideoProvider,
    private readonly logger: Logger,
  ) {}

  private async load(id: string) {
    // Class replays belong to coaching: not editable here.
    const video = await this.db.query.videos.findFirst({
      where: and(eq(videos.id, id), eq(videos.origin, 'catalog')),
    });
    if (!video) throw videoNotFound();
    return video;
  }

  async view(video: Video) {
    const [owners] = await this.db
      .select({ n: count() })
      .from(videoEntitlements)
      .where(
        and(
          eq(videoEntitlements.videoId, video.id),
          isNotNull(videoEntitlements.userId),
          isNull(videoEntitlements.revokedAt),
        ),
      );
    return {
      ...video,
      vimeoId: video.providerAssetId,
      playerUrl: video.providerPlaybackId,
      owners: owners?.n ?? 0,
    };
  }

  async list(status?: Video['status']) {
    const rows = await this.db
      .select()
      .from(videos)
      .where(and(eq(videos.origin, 'catalog'), status ? eq(videos.status, status) : undefined))
      .orderBy(asc(videos.sortOrder), asc(videos.createdAt));
    return { videos: await Promise.all(rows.map((row) => this.view(row))) };
  }

  async get(id: string) {
    return this.view(await this.load(id));
  }

  private async save<T>(work: () => Promise<T>) {
    try {
      return await work();
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('Another video uses this slug', 'slug_taken');
      throw err;
    }
  }

  async create(input: VideoInput) {
    const last = await this.db
      .select({ sortOrder: videos.sortOrder })
      .from(videos)
      .orderBy(asc(videos.sortOrder));
    const [row] = await this.save(() =>
      this.db
        .insert(videos)
        .values({
          title: input.title,
          slug: input.slug ?? slugify(input.title),
          description: input.description ?? '',
          tier: input.tier,
          sortOrder: input.sortOrder ?? (last.at(-1)?.sortOrder ?? 0) + 10,
        })
        .returning(),
    );
    return this.view(row!);
  }

  async update(
    id: string,
    input: Partial<VideoInput> & { thumbnailUrl?: string | null | undefined },
  ) {
    await this.load(id);
    const [row] = await this.save(() =>
      this.db.update(videos).set(input).where(eq(videos.id, id)).returning(),
    );
    return this.view(row!);
  }

  /**
   * "Upload": a private Vimeo video waiting for the file. The admin app sends the file straight
   * to `uploadUrl` with tus (resumable; e.g. tus-js-client), so it never passes through us.
   */
  async startUpload(id: string, size: number) {
    const video = await this.load(id);
    if (video.status === 'published' || video.status === 'archived') {
      throw conflict(
        'Unpublished videos only: make a new video to replace the file',
        'video_published',
      );
    }
    const ticket = await this.provider.createUpload({
      name: video.title,
      description: video.description,
      size,
    });
    const [row] = await this.db
      .update(videos)
      .set({
        status: 'processing',
        providerAssetId: ticket.id,
        providerPlaybackId: null,
        processingError: null,
        durationSeconds: null,
      })
      .where(eq(videos.id, id))
      .returning();
    return {
      video: await this.view(row!),
      upload: { approach: 'tus', uploadUrl: ticket.uploadUrl, size },
    };
  }

  /** "Link a Vimeo video": a video already on Vimeo becomes private and locked to our domains. */
  async link(id: string, vimeo: string) {
    const video = await this.load(id);
    if (video.status === 'published' || video.status === 'archived') {
      throw conflict(
        'Unpublished videos only: make a new video to replace the file',
        'video_published',
      );
    }
    const vimeoId = vimeoIdFrom(vimeo);
    if (!vimeoId) throw new AppError(400, 'invalid_vimeo_link', 'Paste a Vimeo link or video ID');
    const taken = await this.db.query.videos.findFirst({
      where: and(eq(videos.providerAssetId, vimeoId), ne(videos.id, id)),
    });
    if (taken) throw conflict(`Already linked to "${taken.title}"`, 'vimeo_video_taken');
    const remote = await this.provider.adopt(vimeoId, {
      name: video.title,
      description: video.description,
    });
    await this.db
      .update(videos)
      .set({ status: 'processing', providerAssetId: vimeoId, processingError: null })
      .where(eq(videos.id, id));
    return this.view(await this.apply(await this.load(id), remote));
  }

  /** Takes in what Vimeo says: ready (with duration, thumbnail, player URL), failed or still processing. */
  private async apply(video: Video, remote: ProviderVideo) {
    if (
      video.status !== 'processing' &&
      video.status !== 'failed' &&
      remote.state !== 'available'
    ) {
      return video;
    }
    const set: Partial<Video> = {
      durationSeconds: remote.durationSeconds ?? video.durationSeconds,
      thumbnailUrl: video.thumbnailUrl ?? remote.thumbnailUrl,
      providerPlaybackId: remote.playerUrl ?? video.providerPlaybackId,
    };
    if (
      remote.state === 'available' &&
      (video.status === 'processing' || video.status === 'failed')
    ) {
      set.status = 'ready';
      set.processingError = null;
    } else if (remote.state === 'failed') {
      set.status = 'failed';
      set.processingError = remote.error;
    }
    const changed = Boolean(set.status && set.status !== video.status);
    const row = await this.db.transaction(async (tx) => {
      const [updated] = await tx.update(videos).set(set).where(eq(videos.id, video.id)).returning();
      // A class replay: tell coaching it can be watched (or that it failed).
      if (changed && video.origin === 'coaching_replay' && video.originRef) {
        if (set.status === 'ready') {
          await enqueueEvent(tx, VideoEvents.replayReady, {
            sessionId: video.originRef,
            videoId: video.id,
            playerUrl: updated!.providerPlaybackId,
            durationSeconds: updated!.durationSeconds,
            thumbnailUrl: updated!.thumbnailUrl,
          });
        } else if (set.status === 'failed') {
          await enqueueEvent(tx, VideoEvents.replayFailed, {
            sessionId: video.originRef,
            videoId: video.id,
            reason: remote.error,
          });
        }
      }
      return updated!;
    });
    if (changed) {
      this.logger.info({ videoId: video.id, status: set.status }, 'Video status from Vimeo');
    }
    return row;
  }

  /** "Check Vimeo now". */
  async sync(id: string) {
    const video = await this.load(id);
    if (!video.providerAssetId) throw conflict('Upload or link a video first', 'no_video_file');
    return this.view(await this.apply(video, await this.provider.get(video.providerAssetId)));
  }

  /** Job: every video Vimeo is still processing. */
  async syncProcessing() {
    const rows = await this.db
      .select()
      .from(videos)
      .where(and(eq(videos.status, 'processing'), isNotNull(videos.providerAssetId)));
    let changed = 0;
    for (const video of rows) {
      try {
        const after = await this.apply(video, await this.provider.get(video.providerAssetId!));
        if (after.status !== video.status) changed += 1;
      } catch (err) {
        this.logger.warn({ err, videoId: video.id }, 'Vimeo check failed');
      }
    }
    return changed;
  }

  /** Into the catalog (ready or archived videos). */
  async publish(id: string) {
    const video = await this.load(id);
    if (video.status === 'published') return this.view(video);
    if (video.status !== 'ready' && video.status !== 'archived') {
      throw conflict("The video isn't ready yet", 'video_not_ready');
    }
    const [row] = await this.db
      .update(videos)
      .set({ status: 'published', publishedAt: video.publishedAt ?? new Date(), archivedAt: null })
      .where(eq(videos.id, id))
      .returning();
    return this.view(row!);
  }

  /** Out of the catalog; people who bought it keep watching. */
  async archive(id: string) {
    const video = await this.load(id);
    if (video.status !== 'published')
      throw conflict('Only published videos can be archived', 'video_not_published');
    const [row] = await this.db
      .update(videos)
      .set({ status: 'archived', archivedAt: new Date() })
      .where(eq(videos.id, id))
      .returning();
    return this.view(row!);
  }

  /** Drag-and-drop order: the IDs, first to last. */
  async reorder(ids: string[]) {
    const rows = await this.db
      .select({ id: videos.id })
      .from(videos)
      .where(inArray(videos.id, ids));
    if (rows.length !== new Set(ids).size) throw videoNotFound();
    await this.db.transaction(async (tx) => {
      for (const [i, id] of ids.entries()) {
        await tx
          .update(videos)
          .set({ sortOrder: (i + 1) * 10 })
          .where(eq(videos.id, id));
      }
    });
    return this.list();
  }
}
