import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import { type Principal } from '@ryh/auth';
import { EventTypes } from '@ryh/contracts';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthenticatedError,
  ValidationFailedError,
} from '@ryh/errors';
import { createEvent, type EventEnvelope, type InboxRepository, type OutboxRepository } from '@ryh/messaging';

import { extractVimeoVideoId } from '../adapters/http-vimeo.gateway';
import {
  type VideoAccessTier,
  type VideoEntitlementRecord,
  type VideoKind,
  type VideoPurchaseRecord,
  type VideoRecord,
  type VideoStatus,
  type VimeoStreamFile,
} from '../domain/video.types';
import { PAYMENT_GATEWAY, type PaymentGateway } from '../ports/payment.port';
import {
  ENTITLEMENT_REPOSITORY,
  type EntitlementRepository,
  type ListVideosFilter,
  PREVIEW_ENGAGEMENT_REPOSITORY,
  type PreviewEngagementRepository,
  PURCHASE_REPOSITORY,
  type PurchaseRepository,
  VIDEO_REPOSITORY,
  type VideoRepository,
} from '../ports/video-repository.port';
import { VIMEO_GATEWAY, type VimeoGateway } from '../ports/vimeo.port';

export const VIDEO_OUTBOX = Symbol('VIDEO_OUTBOX');
export const VIDEO_INBOX = Symbol('VIDEO_INBOX');

export interface CreateUploadCommand {
  title: string;
  description?: string;
  sizeBytes: number;
  kind: VideoKind;
  accessTier: VideoAccessTier;
  priceCents: number;
  currency?: string;
  allowDownload?: boolean;
  previewAdVideoId?: string | null;
}

export interface UpdateVideoCommand {
  title?: string;
  description?: string;
  accessTier?: VideoAccessTier;
  priceCents?: number;
  currency?: string;
  allowDownload?: boolean;
  previewAdVideoId?: string | null;
}

export interface VideoSummaryView {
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
  thumbnailUrl: string | null;
  durationSeconds: number | null;
  hasAccess: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface VideoStreamView {
  videoId: string;
  title: string;
  vimeoVideoId: string;
  accessTier: VideoAccessTier;
  allowDownload: boolean;
  entitled: boolean;
  embedUrl: string | null;
  hlsUrl: string | null;
  thumbnailUrl: string | null;
  durationSeconds: number | null;
  progressiveFiles: VimeoStreamFile[];
  downloadLinks: VimeoStreamFile[];
}

export interface VideoPreviewView {
  targetVideo: {
    id: string;
    title: string;
    description: string;
    accessTier: VideoAccessTier;
    priceCents: number;
    currency: string;
    requiresPayment: boolean;
    hasAccess: boolean;
  };
  previewVideo: {
    id: string;
    title: string;
    kind: VideoKind;
    vimeoVideoId: string;
    embedUrl: string | null;
    hlsUrl: string | null;
    thumbnailUrl: string | null;
    durationSeconds: number | null;
    progressiveFiles: VimeoStreamFile[];
  };
}

export interface LibraryEntryView {
  entitlementId: string;
  grantedAt: string;
  video: VideoSummaryView;
}

@Injectable()
export class VideoService {
  constructor(
    @Inject(VIDEO_REPOSITORY) private readonly videos: VideoRepository,
    @Inject(PURCHASE_REPOSITORY) private readonly purchases: PurchaseRepository,
    @Inject(ENTITLEMENT_REPOSITORY) private readonly entitlements: EntitlementRepository,
    @Inject(PREVIEW_ENGAGEMENT_REPOSITORY) private readonly previews: PreviewEngagementRepository,
    @Inject(VIMEO_GATEWAY) private readonly vimeo: VimeoGateway,
    @Inject(PAYMENT_GATEWAY) private readonly payments: PaymentGateway,
    @Inject(VIDEO_OUTBOX) private readonly outbox: OutboxRepository<unknown>,
    @Inject(VIDEO_INBOX) private readonly inbox: InboxRepository<unknown>,
  ) {}

  async createUpload(
    staffId: string,
    cmd: CreateUploadCommand,
  ): Promise<{ video: VideoSummaryView; uploadLink: string }> {
    const currency = (cmd.currency ?? 'USD').toUpperCase();
    const allowDownload = cmd.allowDownload ?? true;
    const previewAdVideoId = cmd.previewAdVideoId ?? null;

    this.validatePricingRules(cmd.kind, cmd.accessTier, cmd.priceCents);
    if (previewAdVideoId) {
      await this.assertValidPreviewAd(previewAdVideoId);
    }

    const tus = await this.vimeo.createTusUpload({
      name: cmd.title,
      description: cmd.description,
      sizeBytes: cmd.sizeBytes,
      allowDownload,
    });

    const now = new Date();
    const record: VideoRecord = {
      id: `vid_${randomUUID()}`,
      title: cmd.title.trim(),
      description: cmd.description?.trim() ?? '',
      kind: cmd.kind,
      accessTier: cmd.accessTier,
      priceCents: cmd.priceCents,
      currency,
      allowDownload,
      previewAdVideoId,
      status: 'uploading',
      vimeoVideoId: tus.vimeoVideoId,
      vimeoUri: tus.vimeoUri,
      uploadLink: tus.uploadLink,
      embedUrl: null,
      hlsUrl: null,
      thumbnailUrl: null,
      durationSeconds: null,
      progressiveFiles: [],
      downloadLinks: [],
      createdBy: staffId,
      createdAt: now,
      updatedAt: now,
    };

    const saved = await this.videos.save(record);
    await this.emitEvent(EventTypes.video.VideoUploaded, saved.id, {
      videoId: saved.id,
      vimeoVideoId: saved.vimeoVideoId,
      kind: saved.kind,
      accessTier: saved.accessTier,
    });

    return {
      video: this.toSummaryView(saved, true),
      uploadLink: tus.uploadLink,
    };
  }

  async syncFromVimeo(videoId: string): Promise<VideoSummaryView> {
    const video = await this.requireVideo(videoId);
    const updated = await this.refreshFromVimeo(video);
    return this.toSummaryView(updated, true);
  }

  async handleVimeoWebhook(
    rawBody: string,
    signatureHeader: string | undefined,
    payload: { uri?: string; video?: { uri?: string }; video_id?: string | number },
  ): Promise<{ processed: boolean; videoId?: string; status?: VideoStatus }> {
    if (!this.vimeo.verifyWebhookSignature(rawBody, signatureHeader)) {
      throw new UnauthenticatedError('Invalid Vimeo webhook signature');
    }

    const rawRef =
      payload.uri ??
      payload.video?.uri ??
      (payload.video_id !== undefined ? String(payload.video_id) : undefined);
    if (!rawRef) {
      throw new ValidationFailedError('Vimeo webhook payload is missing video identifier');
    }

    const vimeoVideoId = extractVimeoVideoId(rawRef);
    const video = await this.videos.findByVimeoVideoId(vimeoVideoId);
    if (!video) {
      return { processed: false };
    }

    const synced = await this.refreshFromVimeo(video);
    return { processed: true, videoId: synced.id, status: synced.status };
  }

  async updateVideo(videoId: string, cmd: UpdateVideoCommand): Promise<VideoSummaryView> {
    const existing = await this.requireVideo(videoId);
    const nextTier = cmd.accessTier ?? existing.accessTier;
    const nextPrice = cmd.priceCents ?? existing.priceCents;

    this.validatePricingRules(existing.kind, nextTier, nextPrice);

    if (cmd.previewAdVideoId !== undefined && cmd.previewAdVideoId !== null) {
      if (cmd.previewAdVideoId === videoId) {
        throw new ValidationFailedError('A video cannot reference itself as its preview ad');
      }
      await this.assertValidPreviewAd(cmd.previewAdVideoId);
    }

    if (cmd.title !== undefined || cmd.description !== undefined || cmd.allowDownload !== undefined) {
      await this.vimeo.updateVideoSettings(existing.vimeoVideoId, {
        name: cmd.title,
        description: cmd.description,
        allowDownload: cmd.allowDownload,
      });
    }

    const updated = await this.videos.save({
      ...existing,
      title: cmd.title !== undefined ? cmd.title.trim() : existing.title,
      description: cmd.description !== undefined ? cmd.description.trim() : existing.description,
      accessTier: nextTier,
      priceCents: nextPrice,
      currency: cmd.currency !== undefined ? cmd.currency.toUpperCase() : existing.currency,
      allowDownload: cmd.allowDownload ?? existing.allowDownload,
      previewAdVideoId: cmd.previewAdVideoId !== undefined ? cmd.previewAdVideoId : existing.previewAdVideoId,
      updatedAt: new Date(),
    });

    return this.toSummaryView(updated, true);
  }

  async deleteVideo(videoId: string): Promise<{ deleted: true; videoId: string }> {
    const existing = await this.requireVideo(videoId);
    await this.vimeo.deleteVideo(existing.vimeoVideoId);
    await this.videos.delete(existing.id);
    return { deleted: true, videoId: existing.id };
  }

  async listVideos(filter: ListVideosFilter, caller?: Principal): Promise<VideoSummaryView[]> {
    const effectiveFilter: ListVideosFilter = {
      ...filter,
      status: caller?.kind === 'staff' ? filter.status : 'ready',
    };
    const items = await this.videos.list(effectiveFilter);
    return Promise.all(
      items.map(async (video) => {
        const hasAccess = await this.hasAccess(video, caller);
        return this.toSummaryView(video, hasAccess);
      }),
    );
  }

  async listAds(caller?: Principal): Promise<VideoSummaryView[]> {
    const ads = await this.videos.list({ kind: 'ad', status: 'ready' });
    return ads.map((ad) => this.toSummaryView(ad, caller ? true : true));
  }

  async getVideo(videoId: string, caller?: Principal): Promise<VideoSummaryView> {
    const video = await this.requireVideo(videoId);
    if (video.status !== 'ready' && caller?.kind !== 'staff') {
      throw new NotFoundError('Video not found');
    }
    const hasAccess = await this.hasAccess(video, caller);
    return this.toSummaryView(video, hasAccess);
  }

  async getPreview(
    videoId: string,
    preferredAdVideoId?: string,
    caller?: Principal,
  ): Promise<VideoPreviewView> {
    const target = await this.requireReadyVideo(videoId);
    const hasAccess = await this.hasAccess(target, caller);

    let previewSource: VideoRecord;
    if (preferredAdVideoId) {
      previewSource = await this.assertValidPreviewAd(preferredAdVideoId, { requireReady: true });
    } else if (target.previewAdVideoId) {
      previewSource = await this.assertValidPreviewAd(target.previewAdVideoId, { requireReady: true });
    } else if (target.accessTier === 'free' || target.kind === 'ad') {
      previewSource = target;
    } else {
      throw new NotFoundError('No preview ad is configured for this premium video');
    }

    const hydratedPreview = await this.ensurePlayableStreams(previewSource);

    if (caller) {
      await this.previews.record({
        id: `prv_${randomUUID()}`,
        userId: caller.sub,
        videoId: target.id,
        adVideoId: hydratedPreview.id,
        viewedAt: new Date(),
      });
    }

    return {
      targetVideo: {
        id: target.id,
        title: target.title,
        description: target.description,
        accessTier: target.accessTier,
        priceCents: target.priceCents,
        currency: target.currency,
        requiresPayment: target.accessTier === 'premium' && !hasAccess,
        hasAccess,
      },
      previewVideo: {
        id: hydratedPreview.id,
        title: hydratedPreview.title,
        kind: hydratedPreview.kind,
        vimeoVideoId: hydratedPreview.vimeoVideoId,
        embedUrl: hydratedPreview.embedUrl,
        hlsUrl: hydratedPreview.hlsUrl,
        thumbnailUrl: hydratedPreview.thumbnailUrl,
        durationSeconds: hydratedPreview.durationSeconds,
        progressiveFiles: hydratedPreview.progressiveFiles,
      },
    };
  }

  async checkout(videoId: string, userId: string): Promise<VideoPurchaseRecord> {
    const video = await this.requireReadyVideo(videoId);
    if (video.accessTier === 'free' || video.kind === 'ad') {
      throw new ConflictError('Free videos and ads do not require payment', 'video_is_free');
    }

    const existingEntitlement = await this.entitlements.findActive(userId, video.id);
    if (existingEntitlement) {
      throw new ConflictError('You already own permanent access to this video', 'already_entitled');
    }

    const purchaseId = `pur_${randomUUID()}`;
    const checkout = await this.payments.createCheckout({
      purchaseId,
      userId,
      videoId: video.id,
      videoTitle: video.title,
      amountCents: video.priceCents,
      currency: video.currency,
    });

    const purchase: VideoPurchaseRecord = {
      id: purchaseId,
      userId,
      videoId: video.id,
      amountCents: video.priceCents,
      currency: video.currency,
      status: 'pending',
      providerReference: checkout.providerReference,
      checkoutUrl: checkout.checkoutUrl,
      createdAt: new Date(),
      paidAt: null,
    };

    return this.purchases.save(purchase);
  }

  async confirmPurchase(
    purchaseId: string,
    caller: Principal,
    providerReference?: string,
  ): Promise<{ purchase: VideoPurchaseRecord; entitlement: VideoEntitlementRecord }> {
    const purchase = await this.purchases.findById(purchaseId);
    if (!purchase) {
      throw new NotFoundError('Purchase not found');
    }
    if (purchase.userId !== caller.sub && caller.kind !== 'staff') {
      throw new ForbiddenError('You do not have access to this purchase');
    }

    if (purchase.status === 'paid') {
      const existing = await this.ensureEntitlementForPurchase(purchase);
      return { purchase, entitlement: existing };
    }
    if (purchase.status === 'refunded') {
      throw new ConflictError('This purchase was refunded', 'purchase_refunded');
    }

    const ref = providerReference ?? purchase.providerReference;
    if (!ref) {
      throw new ValidationFailedError('Purchase has no payment provider reference');
    }

    const verification = await this.payments.verifyPayment(ref);
    if (!verification.paid) {
      throw new ConflictError('Payment has not settled yet', 'payment_pending');
    }

    return this.settlePurchase(purchase);
  }

  async handlePaymentWebhook(
    rawBody: string,
    signatureHeader: string | undefined,
    payload: {
      event?: string;
      status?: 'paid' | 'failed' | 'refunded';
      purchaseId?: string;
      providerReference?: string;
    },
  ): Promise<{ processed: boolean; purchaseId?: string }> {
    if (!this.payments.verifyWebhookSignature(rawBody, signatureHeader)) {
      throw new UnauthenticatedError('Invalid payment webhook signature');
    }

    const purchase = payload.purchaseId
      ? await this.purchases.findById(payload.purchaseId)
      : payload.providerReference
        ? await this.purchases.findByProviderReference(payload.providerReference)
        : null;

    if (!purchase) {
      return { processed: false };
    }

    const outcome =
      payload.status ??
      (payload.event === 'payment.succeeded'
        ? 'paid'
        : payload.event === 'payment.failed'
          ? 'failed'
          : payload.event === 'refund.succeeded'
            ? 'refunded'
            : undefined);

    if (outcome === 'paid') {
      await this.settlePurchase(purchase);
      return { processed: true, purchaseId: purchase.id };
    }
    if (outcome === 'failed' && purchase.status === 'pending') {
      await this.purchases.save({ ...purchase, status: 'failed' });
      return { processed: true, purchaseId: purchase.id };
    }
    if (outcome === 'refunded') {
      await this.revokePurchaseEntitlement(purchase);
      return { processed: true, purchaseId: purchase.id };
    }

    return { processed: false, purchaseId: purchase.id };
  }

  async handleBusEvent(envelope: EventEnvelope): Promise<boolean> {
    const fresh = await this.inbox.tryRecord(envelope.eventId, 'video-service', undefined);
    if (!fresh) return false;

    const payload = envelope.data as {
      purchaseId?: string;
      providerReference?: string;
      userId?: string;
      videoId?: string;
    };

    if (envelope.type === EventTypes.orders.OrderPaid) {
      if (payload.purchaseId) {
        const purchase = await this.purchases.findById(payload.purchaseId);
        if (purchase) {
          await this.settlePurchase(purchase);
          return true;
        }
      }
      if (payload.userId && payload.videoId) {
        await this.grantDirectEntitlement(
          payload.userId,
          payload.videoId,
          payload.purchaseId ?? `ext_${envelope.eventId}`,
        );
      }
      return true;
    }

    if (envelope.type === EventTypes.payments.RefundSucceeded) {
      const purchase = payload.purchaseId
        ? await this.purchases.findById(payload.purchaseId)
        : payload.providerReference
          ? await this.purchases.findByProviderReference(payload.providerReference)
          : null;
      if (purchase) {
        await this.revokePurchaseEntitlement(purchase);
      } else if (payload.userId && payload.videoId) {
        const active = await this.entitlements.findActive(payload.userId, payload.videoId);
        if (active) {
          await this.entitlements.save({ ...active, revokedAt: new Date() });
        }
      }
      return true;
    }

    return true;
  }

  async getStreamAccess(videoId: string, caller?: Principal, refresh = false): Promise<VideoStreamView> {
    const video = await this.requireReadyVideo(videoId);
    await this.assertAuthorizedToWatch(video, caller);
    const hydrated = await this.ensurePlayableStreams(video, refresh);

    return {
      videoId: hydrated.id,
      title: hydrated.title,
      vimeoVideoId: hydrated.vimeoVideoId,
      accessTier: hydrated.accessTier,
      allowDownload: hydrated.allowDownload,
      entitled: true,
      embedUrl: hydrated.embedUrl,
      hlsUrl: hydrated.hlsUrl,
      thumbnailUrl: hydrated.thumbnailUrl,
      durationSeconds: hydrated.durationSeconds,
      progressiveFiles: hydrated.progressiveFiles,
      downloadLinks: hydrated.allowDownload ? hydrated.downloadLinks : [],
    };
  }

  async getDownloadAccess(
    videoId: string,
    caller?: Principal,
    refresh = false,
  ): Promise<{
    videoId: string;
    title: string;
    vimeoVideoId: string;
    downloadLinks: VimeoStreamFile[];
    progressiveFiles: VimeoStreamFile[];
  }> {
    const video = await this.requireReadyVideo(videoId);
    await this.assertAuthorizedToWatch(video, caller);
    if (!video.allowDownload) {
      throw new ForbiddenError('Downloads are disabled for this video', { reason: 'downloads_disabled' });
    }
    const hydrated = await this.ensurePlayableStreams(video, refresh);

    return {
      videoId: hydrated.id,
      title: hydrated.title,
      vimeoVideoId: hydrated.vimeoVideoId,
      downloadLinks: hydrated.downloadLinks,
      progressiveFiles: hydrated.progressiveFiles,
    };
  }

  async getMyLibrary(userId: string): Promise<LibraryEntryView[]> {
    const active = await this.entitlements.listActiveByUser(userId);
    const entries: LibraryEntryView[] = [];
    for (const entitlement of active) {
      const video = await this.videos.findById(entitlement.videoId);
      if (!video) continue;
      entries.push({
        entitlementId: entitlement.id,
        grantedAt: entitlement.grantedAt.toISOString(),
        video: this.toSummaryView(video, true),
      });
    }
    return entries;
  }

  private async settlePurchase(
    purchase: VideoPurchaseRecord,
  ): Promise<{ purchase: VideoPurchaseRecord; entitlement: VideoEntitlementRecord }> {
    const paidPurchase =
      purchase.status === 'paid'
        ? purchase
        : await this.purchases.save({
            ...purchase,
            status: 'paid',
            paidAt: purchase.paidAt ?? new Date(),
          });

    const entitlement = await this.ensureEntitlementForPurchase(paidPurchase);
    return { purchase: paidPurchase, entitlement };
  }

  private async ensureEntitlementForPurchase(purchase: VideoPurchaseRecord): Promise<VideoEntitlementRecord> {
    const byPurchase = await this.entitlements.findByPurchaseId(purchase.id);
    if (byPurchase && byPurchase.revokedAt === null) {
      return byPurchase;
    }
    return this.grantDirectEntitlement(purchase.userId, purchase.videoId, purchase.id);
  }

  private async grantDirectEntitlement(
    userId: string,
    videoId: string,
    purchaseId: string,
  ): Promise<VideoEntitlementRecord> {
    const existing = await this.entitlements.findActive(userId, videoId);
    if (existing) return existing;

    const entitlement = await this.entitlements.save({
      id: `ent_${randomUUID()}`,
      userId,
      videoId,
      purchaseId,
      grantedAt: new Date(),
      revokedAt: null,
    });

    await this.emitEvent(EventTypes.video.VideoAccessGranted, entitlement.id, {
      entitlementId: entitlement.id,
      userId,
      videoId,
      purchaseId,
    });

    return entitlement;
  }

  private async revokePurchaseEntitlement(purchase: VideoPurchaseRecord): Promise<void> {
    if (purchase.status !== 'refunded') {
      await this.purchases.save({ ...purchase, status: 'refunded' });
    }
    const entitlement = await this.entitlements.findByPurchaseId(purchase.id);
    if (entitlement && entitlement.revokedAt === null) {
      await this.entitlements.save({ ...entitlement, revokedAt: new Date() });
    }
  }

  private async refreshFromVimeo(video: VideoRecord): Promise<VideoRecord> {
    const details = await this.vimeo.getVideoDetails(video.vimeoVideoId);
    const saved = await this.videos.save({
      ...video,
      status: details.status,
      vimeoUri: details.vimeoUri,
      durationSeconds: details.durationSeconds,
      embedUrl: details.embedUrl,
      hlsUrl: details.hlsUrl,
      thumbnailUrl: details.thumbnailUrl,
      progressiveFiles: details.progressiveFiles,
      downloadLinks: details.downloadLinks,
      updatedAt: new Date(),
    });

    if (video.status !== 'ready' && saved.status === 'ready') {
      await this.emitEvent(EventTypes.video.VideoReady, saved.id, {
        videoId: saved.id,
        vimeoVideoId: saved.vimeoVideoId,
        kind: saved.kind,
        accessTier: saved.accessTier,
      });
    }

    return saved;
  }

  private async ensurePlayableStreams(video: VideoRecord, forceRefresh = false): Promise<VideoRecord> {
    const missingStreams =
      !video.embedUrl &&
      !video.hlsUrl &&
      video.progressiveFiles.length === 0 &&
      video.downloadLinks.length === 0;
    if (forceRefresh || missingStreams) {
      return this.refreshFromVimeo(video);
    }
    return video;
  }

  private async assertAuthorizedToWatch(video: VideoRecord, caller?: Principal): Promise<void> {
    if (video.accessTier === 'free' || video.kind === 'ad') return;
    if (!caller) {
      throw new UnauthenticatedError('Sign in to stream or download this premium video');
    }
    if (caller.kind === 'staff') return;

    const entitlement = await this.entitlements.findActive(caller.sub, video.id);
    if (!entitlement) {
      throw new ForbiddenError('Purchase this video to unlock streaming and downloads', {
        reason: 'payment_required',
        videoId: video.id,
        priceCents: video.priceCents,
        currency: video.currency,
      });
    }
  }

  private async hasAccess(video: VideoRecord, caller?: Principal): Promise<boolean> {
    if (video.accessTier === 'free' || video.kind === 'ad') return true;
    if (!caller) return false;
    if (caller.kind === 'staff') return true;
    const entitlement = await this.entitlements.findActive(caller.sub, video.id);
    return entitlement !== null;
  }

  private async assertValidPreviewAd(
    adVideoId: string,
    options: { requireReady?: boolean } = {},
  ): Promise<VideoRecord> {
    const ad = await this.videos.findById(adVideoId);
    if (!ad) {
      throw new NotFoundError('Referenced preview ad video was not found');
    }
    if (ad.kind !== 'ad' && ad.accessTier !== 'free') {
      throw new ValidationFailedError('Preview video must be an ad or a free video');
    }
    if (options.requireReady && ad.status !== 'ready') {
      throw new ConflictError('Preview video is not ready yet', 'preview_not_ready');
    }
    return ad;
  }

  private validatePricingRules(kind: VideoKind, tier: VideoAccessTier, priceCents: number): void {
    if (!Number.isInteger(priceCents) || priceCents < 0) {
      throw new ValidationFailedError('priceCents must be a non-negative integer');
    }
    if (kind === 'ad' && (tier !== 'free' || priceCents !== 0)) {
      throw new ValidationFailedError('Ad/preview videos must be free with priceCents = 0');
    }
    if (tier === 'free' && priceCents !== 0) {
      throw new ValidationFailedError('Free videos must have priceCents = 0');
    }
    if (tier === 'premium' && priceCents <= 0) {
      throw new ValidationFailedError('Premium videos must have priceCents greater than 0');
    }
  }

  private async requireVideo(videoId: string): Promise<VideoRecord> {
    const found = await this.videos.findById(videoId);
    if (!found) throw new NotFoundError('Video not found');
    return found;
  }

  private async requireReadyVideo(videoId: string): Promise<VideoRecord> {
    const found = await this.requireVideo(videoId);
    if (found.status !== 'ready') {
      throw new ConflictError('Video is still processing on Vimeo', 'video_not_ready');
    }
    return found;
  }

  private toSummaryView(video: VideoRecord, hasAccess: boolean): VideoSummaryView {
    return {
      id: video.id,
      title: video.title,
      description: video.description,
      kind: video.kind,
      accessTier: video.accessTier,
      priceCents: video.priceCents,
      currency: video.currency,
      allowDownload: video.allowDownload,
      previewAdVideoId: video.previewAdVideoId,
      status: video.status,
      vimeoVideoId: video.vimeoVideoId,
      thumbnailUrl: video.thumbnailUrl,
      durationSeconds: video.durationSeconds,
      hasAccess,
      createdAt: video.createdAt.toISOString(),
      updatedAt: video.updatedAt.toISOString(),
    };
  }

  private async emitEvent(
    type: (typeof EventTypes.video)[keyof typeof EventTypes.video],
    subjectId: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    const event = createEvent({
      type,
      producer: 'video-service',
      correlationId: subjectId,
      subjectId,
      data,
    });
    await this.outbox.add(event, undefined);
  }
}
