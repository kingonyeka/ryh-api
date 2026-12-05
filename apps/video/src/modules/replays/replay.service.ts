import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { EventEnvelope } from '@ryh/events';
import type { Logger } from '@ryh/logger';
import { processedEvents, videos, type VideoSchema } from '../../db/schema';
import { ConsumedEvents } from '../../shared/events';
import type { VideoProvider } from '../vimeo/vimeo';

interface ReplayRecorded {
  sessionId: string;
  cohortId?: string;
  week?: number;
  title: string;
  downloadUrl: string;
  durationSeconds?: number | null;
}

/**
 * Live class recordings from coaching (coaching.replay.recorded.v1): Vimeo downloads the file
 * from Daily's link itself, privately and locked to our domains like every video. The video job
 * watches it encode; when it's ready, video.replay.ready.v1 tells coaching the player URL.
 * Replays never appear in the catalog or the admin video list.
 */
export class ReplayImportService {
  constructor(
    private readonly db: NodePgDatabase<VideoSchema>,
    private readonly provider: VideoProvider,
    private readonly logger: Logger,
  ) {}

  async handle(event: EventEnvelope): Promise<'handled' | 'duplicate' | 'ignored'> {
    if (event.type !== ConsumedEvents.replayRecorded) return 'ignored';
    const payload = event.payload as unknown as ReplayRecorded;
    return this.db.transaction(async (tx) => {
      const [first] = await tx
        .insert(processedEvents)
        .values({ eventId: event.id, type: event.type })
        .onConflictDoNothing()
        .returning();
      if (!first) return 'duplicate';
      const existing = await tx.query.videos.findFirst({
        where: eq(videos.originRef, payload.sessionId),
      });
      // Re-sent after a failure: start again with the new link; otherwise one replay per class.
      if (existing && existing.status !== 'failed') return 'duplicate';
      // Vimeo is asked inside the transaction: if it refuses, the event is retried later.
      const { id } = await this.provider.importFromUrl({
        name: payload.title,
        description: 'Live class replay',
        link: payload.downloadUrl,
      });
      const values = {
        status: 'processing' as const,
        providerAssetId: id,
        providerPlaybackId: null,
        processingError: null,
        durationSeconds: payload.durationSeconds ?? null,
      };
      if (existing) {
        await tx.update(videos).set(values).where(eq(videos.id, existing.id));
      } else {
        await tx.insert(videos).values({
          slug: `class-replay-${payload.sessionId}`,
          title: payload.title,
          tier: 'premium',
          origin: 'coaching_replay',
          originRef: payload.sessionId,
          ...values,
        });
      }
      this.logger.info({ sessionId: payload.sessionId, vimeoId: id }, 'Class replay sent to Vimeo');
      return 'handled';
    });
  }
}
