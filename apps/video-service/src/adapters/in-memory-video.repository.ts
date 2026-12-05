import {
  type PreviewEngagementRecord,
  type VideoEntitlementRecord,
  type VideoPurchaseRecord,
  type VideoRecord,
} from '../domain/video.types';
import {
  type EntitlementRepository,
  type ListVideosFilter,
  type PreviewEngagementRepository,
  type PurchaseRepository,
  type VideoRepository,
} from '../ports/video-repository.port';

function cloneVideo(v: VideoRecord): VideoRecord {
  return {
    ...v,
    progressiveFiles: v.progressiveFiles.map((f) => ({ ...f })),
    downloadLinks: v.downloadLinks.map((f) => ({ ...f })),
    createdAt: new Date(v.createdAt),
    updatedAt: new Date(v.updatedAt),
  };
}

export class InMemoryVideoRepository implements VideoRepository {
  private readonly videos = new Map<string, VideoRecord>();

  save(video: VideoRecord): Promise<VideoRecord> {
    const copy = cloneVideo(video);
    this.videos.set(copy.id, copy);
    return Promise.resolve(cloneVideo(copy));
  }

  findById(id: string): Promise<VideoRecord | null> {
    const found = this.videos.get(id);
    return Promise.resolve(found ? cloneVideo(found) : null);
  }

  findByVimeoVideoId(vimeoVideoId: string): Promise<VideoRecord | null> {
    for (const video of this.videos.values()) {
      if (video.vimeoVideoId === vimeoVideoId) return Promise.resolve(cloneVideo(video));
    }
    return Promise.resolve(null);
  }

  list(filter: ListVideosFilter = {}): Promise<VideoRecord[]> {
    const search = filter.search?.trim().toLowerCase();
    const results = [...this.videos.values()]
      .filter((video) => {
        if (filter.kind && video.kind !== filter.kind) return false;
        if (filter.accessTier && video.accessTier !== filter.accessTier) return false;
        if (filter.status && video.status !== filter.status) return false;
        if (search) {
          const hay = `${video.title} ${video.description}`.toLowerCase();
          if (!hay.includes(search)) return false;
        }
        return true;
      })
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map(cloneVideo);
    return Promise.resolve(results);
  }

  delete(id: string): Promise<void> {
    this.videos.delete(id);
    return Promise.resolve();
  }
}

export class InMemoryPurchaseRepository implements PurchaseRepository {
  private readonly purchases = new Map<string, VideoPurchaseRecord>();

  save(purchase: VideoPurchaseRecord): Promise<VideoPurchaseRecord> {
    const copy: VideoPurchaseRecord = {
      ...purchase,
      createdAt: new Date(purchase.createdAt),
      paidAt: purchase.paidAt ? new Date(purchase.paidAt) : null,
    };
    this.purchases.set(copy.id, copy);
    return Promise.resolve({ ...copy });
  }

  findById(id: string): Promise<VideoPurchaseRecord | null> {
    const found = this.purchases.get(id);
    return Promise.resolve(found ? { ...found } : null);
  }

  findByProviderReference(providerReference: string): Promise<VideoPurchaseRecord | null> {
    for (const p of this.purchases.values()) {
      if (p.providerReference === providerReference) return Promise.resolve({ ...p });
    }
    return Promise.resolve(null);
  }

  findLatestPending(userId: string, videoId: string): Promise<VideoPurchaseRecord | null> {
    const matches = [...this.purchases.values()]
      .filter((p) => p.userId === userId && p.videoId === videoId && p.status === 'pending')
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return Promise.resolve(matches[0] ? { ...matches[0] } : null);
  }
}

export class InMemoryEntitlementRepository implements EntitlementRepository {
  private readonly entitlements = new Map<string, VideoEntitlementRecord>();

  save(entitlement: VideoEntitlementRecord): Promise<VideoEntitlementRecord> {
    const copy: VideoEntitlementRecord = {
      ...entitlement,
      grantedAt: new Date(entitlement.grantedAt),
      revokedAt: entitlement.revokedAt ? new Date(entitlement.revokedAt) : null,
    };
    this.entitlements.set(copy.id, copy);
    return Promise.resolve({ ...copy });
  }

  findActive(userId: string, videoId: string): Promise<VideoEntitlementRecord | null> {
    for (const e of this.entitlements.values()) {
      if (e.userId === userId && e.videoId === videoId && e.revokedAt === null) {
        return Promise.resolve({ ...e });
      }
    }
    return Promise.resolve(null);
  }

  findByPurchaseId(purchaseId: string): Promise<VideoEntitlementRecord | null> {
    for (const e of this.entitlements.values()) {
      if (e.purchaseId === purchaseId) return Promise.resolve({ ...e });
    }
    return Promise.resolve(null);
  }

  listActiveByUser(userId: string): Promise<VideoEntitlementRecord[]> {
    return Promise.resolve(
      [...this.entitlements.values()]
        .filter((e) => e.userId === userId && e.revokedAt === null)
        .sort((a, b) => b.grantedAt.getTime() - a.grantedAt.getTime())
        .map((e) => ({ ...e })),
    );
  }
}

export class InMemoryPreviewEngagementRepository implements PreviewEngagementRepository {
  private readonly records: PreviewEngagementRecord[] = [];

  record(engagement: PreviewEngagementRecord): Promise<PreviewEngagementRecord> {
    const copy = { ...engagement, viewedAt: new Date(engagement.viewedAt) };
    this.records.push(copy);
    return Promise.resolve({ ...copy });
  }

  listByUser(userId: string): Promise<PreviewEngagementRecord[]> {
    return Promise.resolve(this.records.filter((r) => r.userId === userId).map((r) => ({ ...r })));
  }
}
