import {
  type PreviewEngagementRecord,
  type VideoAccessTier,
  type VideoEntitlementRecord,
  type VideoKind,
  type VideoPurchaseRecord,
  type VideoRecord,
  type VideoStatus,
} from '../domain/video.types';

export interface ListVideosFilter {
  kind?: VideoKind;
  accessTier?: VideoAccessTier;
  status?: VideoStatus;
  search?: string;
}

export interface VideoRepository {
  save(video: VideoRecord): Promise<VideoRecord>;
  findById(id: string): Promise<VideoRecord | null>;
  findByVimeoVideoId(vimeoVideoId: string): Promise<VideoRecord | null>;
  list(filter?: ListVideosFilter): Promise<VideoRecord[]>;
  delete(id: string): Promise<void>;
}

export interface PurchaseRepository {
  save(purchase: VideoPurchaseRecord): Promise<VideoPurchaseRecord>;
  findById(id: string): Promise<VideoPurchaseRecord | null>;
  findByProviderReference(providerReference: string): Promise<VideoPurchaseRecord | null>;
  findLatestPending(userId: string, videoId: string): Promise<VideoPurchaseRecord | null>;
}

export interface EntitlementRepository {
  save(entitlement: VideoEntitlementRecord): Promise<VideoEntitlementRecord>;
  findActive(userId: string, videoId: string): Promise<VideoEntitlementRecord | null>;
  findByPurchaseId(purchaseId: string): Promise<VideoEntitlementRecord | null>;
  listActiveByUser(userId: string): Promise<VideoEntitlementRecord[]>;
}

export interface PreviewEngagementRepository {
  record(engagement: PreviewEngagementRecord): Promise<PreviewEngagementRecord>;
  listByUser(userId: string): Promise<PreviewEngagementRecord[]>;
}

export const VIDEO_REPOSITORY = Symbol('VIDEO_REPOSITORY');
export const PURCHASE_REPOSITORY = Symbol('PURCHASE_REPOSITORY');
export const ENTITLEMENT_REPOSITORY = Symbol('ENTITLEMENT_REPOSITORY');
export const PREVIEW_ENGAGEMENT_REPOSITORY = Symbol('PREVIEW_ENGAGEMENT_REPOSITORY');
