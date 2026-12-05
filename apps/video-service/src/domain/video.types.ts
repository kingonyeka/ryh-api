export type VideoKind = 'content' | 'ad';

export type VideoAccessTier = 'free' | 'premium';

export type VideoStatus = 'uploading' | 'processing' | 'ready' | 'failed';

export type PurchaseStatus = 'pending' | 'paid' | 'failed' | 'refunded';

export interface VimeoStreamFile {
  quality: string;
  type: string;
  link: string;
  width?: number;
  height?: number;
  sizeBytes?: number;
  expiresAt?: string;
}

export interface VideoRecord {
  id: string;
  title: string;
  description: string;
  kind: VideoKind;
  accessTier: VideoAccessTier;
  priceCents: number;
  currency: string;
  allowDownload: boolean;
  previewAdVideoId: string | null;
  status: VideoStatus;
  vimeoVideoId: string;
  vimeoUri: string;
  uploadLink: string | null;
  embedUrl: string | null;
  hlsUrl: string | null;
  thumbnailUrl: string | null;
  durationSeconds: number | null;
  progressiveFiles: VimeoStreamFile[];
  downloadLinks: VimeoStreamFile[];
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface VideoPurchaseRecord {
  id: string;
  userId: string;
  videoId: string;
  amountCents: number;
  currency: string;
  status: PurchaseStatus;
  providerReference: string | null;
  checkoutUrl: string | null;
  createdAt: Date;
  paidAt: Date | null;
}

export interface VideoEntitlementRecord {
  id: string;
  userId: string;
  videoId: string;
  purchaseId: string;
  grantedAt: Date;
  revokedAt: Date | null;
}

export interface PreviewEngagementRecord {
  id: string;
  userId: string;
  videoId: string;
  adVideoId: string;
  viewedAt: Date;
}
