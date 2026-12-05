import { createHmac } from 'node:crypto';

import { type Principal } from '@ryh/auth';
import { EventTypes } from '@ryh/contracts';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthenticatedError,
  ValidationFailedError,
} from '@ryh/errors';
import { createEvent, InMemoryInbox, InMemoryOutbox } from '@ryh/messaging';

import { DefaultPaymentGateway } from '../adapters/default-payment.gateway';
import {
  InMemoryEntitlementRepository,
  InMemoryPreviewEngagementRepository,
  InMemoryPurchaseRepository,
  InMemoryVideoRepository,
} from '../adapters/in-memory-video.repository';
import { type VimeoGateway, type VimeoVideoDetails } from '../ports/vimeo.port';

import { VideoService } from './video.service';

class FakeVimeoGateway implements VimeoGateway {
  detailsByVimeoId = new Map<string, VimeoVideoDetails>();
  counter = 100;

  createTusUpload() {
    this.counter += 1;
    const id = String(this.counter);
    return Promise.resolve({
      vimeoVideoId: id,
      vimeoUri: `/videos/${id}`,
      uploadLink: `https://tus.vimeo.com/files/${id}`,
    });
  }

  getVideoDetails(vimeoVideoId: string): Promise<VimeoVideoDetails> {
    return Promise.resolve(
      this.detailsByVimeoId.get(vimeoVideoId) ?? {
        vimeoVideoId,
        vimeoUri: `/videos/${vimeoVideoId}`,
        status: 'ready',
        durationSeconds: 180,
        embedUrl: `https://player.vimeo.com/video/${vimeoVideoId}`,
        hlsUrl: `https://player.vimeo.com/external/${vimeoVideoId}.m3u8`,
        thumbnailUrl: `https://i.vimeocdn.com/video/${vimeoVideoId}`,
        progressiveFiles: [
          { quality: 'hd', type: 'video/mp4', link: `https://cdn.vimeo.com/${vimeoVideoId}.mp4` },
        ],
        downloadLinks: [
          { quality: 'source', type: 'video/mp4', link: `https://cdn.vimeo.com/${vimeoVideoId}-dl.mp4` },
        ],
      },
    );
  }

  async updateVideoSettings(): Promise<void> {}
  async deleteVideo(): Promise<void> {}
  verifyWebhookSignature(_rawBody: string, sig: string | undefined): boolean {
    return sig === 'valid-vimeo-sig';
  }
}

const staff: Principal = { sub: 'staff_1', kind: 'staff', roles: ['editor'], permissions: ['courses:edit'] };
const patient: Principal = { sub: 'pat_1', kind: 'patient', roles: [], permissions: [] };
const otherPatient: Principal = { sub: 'pat_2', kind: 'patient', roles: [], permissions: [] };

function makeService() {
  const vimeo = new FakeVimeoGateway();
  const payments = new DefaultPaymentGateway({ webhookSecret: 'pay_sec', autoVerifyInNonProd: false });
  const outbox = new InMemoryOutbox();
  const inbox = new InMemoryInbox();
  const service = new VideoService(
    new InMemoryVideoRepository(),
    new InMemoryPurchaseRepository(),
    new InMemoryEntitlementRepository(),
    new InMemoryPreviewEngagementRepository(),
    vimeo,
    payments,
    outbox,
    inbox,
  );
  return { service, vimeo, payments, outbox, inbox };
}

describe('VideoService (unit)', () => {
  it('enforces pricing rules for free, ad, and premium videos', async () => {
    const { service } = makeService();

    await expect(
      service.createUpload(staff.sub, {
        title: 'Bad Free',
        sizeBytes: 1000,
        kind: 'content',
        accessTier: 'free',
        priceCents: 500,
      }),
    ).rejects.toThrow(ValidationFailedError);

    await expect(
      service.createUpload(staff.sub, {
        title: 'Bad Ad',
        sizeBytes: 1000,
        kind: 'ad',
        accessTier: 'premium',
        priceCents: 1000,
      }),
    ).rejects.toThrow(ValidationFailedError);

    await expect(
      service.createUpload(staff.sub, {
        title: 'Bad Premium',
        sizeBytes: 1000,
        kind: 'content',
        accessTier: 'premium',
        priceCents: 0,
      }),
    ).rejects.toThrow(ValidationFailedError);
  });

  it('prevents referencing missing, non-free, or self as preview ad', async () => {
    const { service } = makeService();

    await expect(
      service.createUpload(staff.sub, {
        title: 'Missing Ad Ref',
        sizeBytes: 1000,
        kind: 'content',
        accessTier: 'premium',
        priceCents: 1900,
        previewAdVideoId: 'vid_missing',
      }),
    ).rejects.toThrow(NotFoundError);

    const prem = await service.createUpload(staff.sub, {
      title: 'Prem 1',
      sizeBytes: 1000,
      kind: 'content',
      accessTier: 'premium',
      priceCents: 1900,
    });
    await service.syncFromVimeo(prem.video.id);

    await expect(service.updateVideo(prem.video.id, { previewAdVideoId: prem.video.id })).rejects.toThrow(
      ValidationFailedError,
    );

    await expect(
      service.createUpload(staff.sub, {
        title: 'Prem 2',
        sizeBytes: 1000,
        kind: 'content',
        accessTier: 'premium',
        priceCents: 2500,
        previewAdVideoId: prem.video.id,
      }),
    ).rejects.toThrow(ValidationFailedError);
  });

  it('processes Vimeo webhooks and rejects invalid signatures', async () => {
    const { service, outbox } = makeService();
    const { video } = await service.createUpload(staff.sub, {
      title: 'Free Talk',
      sizeBytes: 5000,
      kind: 'content',
      accessTier: 'free',
      priceCents: 0,
    });

    await expect(
      service.handleVimeoWebhook('{}', 'bad-sig', { uri: `/videos/${video.vimeoVideoId}` }),
    ).rejects.toThrow(UnauthenticatedError);

    const res = await service.handleVimeoWebhook('{"uri":"/videos/101"}', 'valid-vimeo-sig', {
      uri: `/videos/${video.vimeoVideoId}`,
    });
    expect(res).toEqual({ processed: true, videoId: video.id, status: 'ready' });
    expect((await outbox.takeBatch(10)).map((e) => e.type)).toEqual([
      EventTypes.video.VideoUploaded,
      EventTypes.video.VideoReady,
    ]);
  });

  it('handles checkout, payment confirmation, bus events (order.paid & refund.succeeded), and download toggles', async () => {
    const { service, payments } = makeService();
    const ad = await service.createUpload(staff.sub, {
      title: 'Favorite Promo Ad',
      sizeBytes: 1000,
      kind: 'ad',
      accessTier: 'free',
      priceCents: 0,
    });
    await service.syncFromVimeo(ad.video.id);

    const prem = await service.createUpload(staff.sub, {
      title: 'Premium Course Video',
      sizeBytes: 50000,
      kind: 'content',
      accessTier: 'premium',
      priceCents: 4900,
      allowDownload: true,
      previewAdVideoId: ad.video.id,
    });
    await service.syncFromVimeo(prem.video.id);

    // Preview ad works and links back to target pricing
    const preview = await service.getPreview(prem.video.id, undefined, patient);
    expect(preview.previewVideo.id).toBe(ad.video.id);
    expect(preview.targetVideo.requiresPayment).toBe(true);

    // Checkout free video rejected
    await expect(service.checkout(ad.video.id, patient.sub)).rejects.toThrow(ConflictError);

    // Checkout premium video
    const purchase = await service.checkout(prem.video.id, patient.sub);
    expect(purchase.status).toBe('pending');

    // Confirming before payment settles fails with ConflictError
    await expect(service.confirmPurchase(purchase.id, patient)).rejects.toThrow(ConflictError);

    // Other patient cannot confirm someone else's purchase
    await expect(service.confirmPurchase(purchase.id, otherPatient)).rejects.toThrow(ForbiddenError);

    // Settle and confirm
    payments.markSettled(purchase.providerReference!);
    const confirmed = await service.confirmPurchase(purchase.id, patient);
    expect(confirmed.purchase.status).toBe('paid');
    expect(confirmed.entitlement.revokedAt).toBeNull();

    // Duplicate checkout rejected once entitled
    await expect(service.checkout(prem.video.id, patient.sub)).rejects.toThrow(ConflictError);

    // Stream & download succeed
    const dl = await service.getDownloadAccess(prem.video.id, patient);
    expect(dl.downloadLinks).toHaveLength(1);

    // Disable downloads and verify download endpoint blocks while stream still works
    await service.updateVideo(prem.video.id, { allowDownload: false });
    await expect(service.getDownloadAccess(prem.video.id, patient)).rejects.toThrow(ForbiddenError);
    await expect(service.getStreamAccess(prem.video.id, patient)).resolves.toMatchObject({ entitled: true });

    // Bus event: refund.succeeded revokes entitlement idempotently
    const refundEvent = createEvent({
      type: EventTypes.payments.RefundSucceeded,
      producer: 'payments-service',
      correlationId: purchase.id,
      subjectId: purchase.id,
      data: { purchaseId: purchase.id },
    });
    expect(await service.handleBusEvent(refundEvent)).toBe(true);
    expect(await service.handleBusEvent(refundEvent)).toBe(false);

    await expect(service.getStreamAccess(prem.video.id, patient)).rejects.toThrow(ForbiddenError);

    // Bus event: order.paid grants direct entitlement for another user
    const orderPaidEvent = createEvent({
      type: EventTypes.orders.OrderPaid,
      producer: 'orders-service',
      correlationId: prem.video.id,
      subjectId: prem.video.id,
      data: { userId: otherPatient.sub, videoId: prem.video.id },
    });
    expect(await service.handleBusEvent(orderPaidEvent)).toBe(true);
    await expect(service.getStreamAccess(prem.video.id, otherPatient)).resolves.toMatchObject({
      entitled: true,
    });
  });

  it('covers catalog filters, preview edge cases, webhook branches, and payment webhook signatures', async () => {
    const { service, payments } = makeService();

    const free = await service.createUpload(staff.sub, {
      title: 'Sleep Hygiene Basics',
      description: 'Evening routine guide',
      sizeBytes: 2048,
      kind: 'content',
      accessTier: 'free',
      priceCents: 0,
    });
    const draftAd = await service.createUpload(staff.sub, {
      title: 'Draft Ad',
      sizeBytes: 1024,
      kind: 'ad',
      accessTier: 'free',
      priceCents: 0,
    });
    const premNoAd = await service.createUpload(staff.sub, {
      title: 'Hormone Deep Dive',
      description: 'Advanced guide',
      sizeBytes: 4096,
      kind: 'content',
      accessTier: 'premium',
      priceCents: 2900,
      previewAdVideoId: draftAd.video.id,
    });

    // Non-staff sees no unready videos; staff sees uploading videos
    expect(await service.listVideos({}, patient)).toHaveLength(0);
    expect(await service.listVideos({ status: 'uploading' }, staff)).toHaveLength(3);
    await expect(service.getVideo(free.video.id, patient)).rejects.toThrow(NotFoundError);
    await expect(service.getVideo(free.video.id, staff)).resolves.toMatchObject({ id: free.video.id });

    // Sync free and premNoAd, leave draftAd unready -> preview fails with ConflictError
    await service.syncFromVimeo(free.video.id);
    await service.syncFromVimeo(premNoAd.video.id);
    await expect(service.getPreview(premNoAd.video.id, undefined, patient)).rejects.toThrow(ConflictError);

    // Clear preview ad -> premium video with no preview throws NotFoundError
    await service.updateVideo(premNoAd.video.id, { previewAdVideoId: null, currency: 'eur' });
    await expect(service.getPreview(premNoAd.video.id, undefined, patient)).rejects.toThrow(NotFoundError);

    // Free video preview falls back to itself
    const freePreview = await service.getPreview(free.video.id);
    expect(freePreview.previewVideo.id).toBe(free.video.id);
    expect(freePreview.targetVideo.requiresPayment).toBe(false);

    // Search and filters
    expect(await service.listVideos({ search: 'sleep', accessTier: 'free' })).toHaveLength(1);
    expect(await service.listVideos({ search: 'nonexistent' })).toHaveLength(0);
    expect(await service.listVideos({ kind: 'content', accessTier: 'premium' }, staff)).toHaveLength(1);

    // Unauthenticated stream on premium fails with 401; staff succeeds
    await expect(service.getStreamAccess(premNoAd.video.id)).rejects.toThrow(UnauthenticatedError);
    await expect(service.getStreamAccess(premNoAd.video.id, staff, true)).resolves.toMatchObject({
      entitled: true,
    });

    // Vimeo webhook missing identifier and unknown video
    await expect(service.handleVimeoWebhook('{}', 'valid-vimeo-sig', {})).rejects.toThrow(
      ValidationFailedError,
    );
    expect(
      await service.handleVimeoWebhook('{"video_id":"999999"}', 'valid-vimeo-sig', { video_id: '999999' }),
    ).toEqual({ processed: false });

    // Payment webhook signature & outcome branches (failed -> refunded -> unknown)
    const p1 = await service.checkout(premNoAd.video.id, patient.sub);
    await expect(service.handlePaymentWebhook('{}', 'bad', { purchaseId: p1.id })).rejects.toThrow(
      UnauthenticatedError,
    );

    const sign = (body: string) => createHmac('sha256', 'pay_sec').update(body).digest('hex');

    const failBody = JSON.stringify({ event: 'payment.failed', purchaseId: p1.id });
    expect(
      await service.handlePaymentWebhook(failBody, `sha256=${sign(failBody)}`, {
        event: 'payment.failed',
        purchaseId: p1.id,
      }),
    ).toEqual({ processed: true, purchaseId: p1.id });

    // Unknown purchase returns processed: false
    const unknownBody = JSON.stringify({ event: 'payment.succeeded', providerReference: 'missing_ref' });
    expect(
      await service.handlePaymentWebhook(unknownBody, sign(unknownBody), {
        event: 'payment.succeeded',
        providerReference: 'missing_ref',
      }),
    ).toEqual({ processed: false });

    // New checkout settled via providerReference webhook, then already-paid confirm replay, then refunded
    const p2 = await service.checkout(premNoAd.video.id, patient.sub);
    const paidBody = JSON.stringify({ status: 'paid', providerReference: p2.providerReference });
    await service.handlePaymentWebhook(paidBody, sign(paidBody), {
      status: 'paid',
      providerReference: p2.providerReference!,
    });
    const replayed = await service.confirmPurchase(p2.id, patient);
    expect(replayed.purchase.status).toBe('paid');

    const refundBody = JSON.stringify({ event: 'refund.succeeded', providerReference: p2.providerReference });
    await service.handlePaymentWebhook(refundBody, sign(refundBody), {
      event: 'refund.succeeded',
      providerReference: p2.providerReference!,
    });
    await expect(service.confirmPurchase(p2.id, patient)).rejects.toThrow(ConflictError);

    // OrderPaid with purchaseId + RefundSucceeded by userId/videoId
    const p3 = await service.checkout(premNoAd.video.id, otherPatient.sub);
    payments.markSettled(p3.providerReference!);
    await service.handleBusEvent(
      createEvent({
        type: EventTypes.orders.OrderPaid,
        producer: 'orders-service',
        correlationId: p3.id,
        subjectId: p3.id,
        data: { purchaseId: p3.id },
      }),
    );
    expect((await service.getMyLibrary(otherPatient.sub)).length).toBe(1);

    await service.handleBusEvent(
      createEvent({
        type: EventTypes.payments.RefundSucceeded,
        producer: 'payments-service',
        correlationId: p3.id,
        subjectId: p3.id,
        data: { userId: otherPatient.sub, videoId: premNoAd.video.id },
      }),
    );
    expect((await service.getMyLibrary(otherPatient.sub)).length).toBe(0);
  });
});
