// Flow 15: Video streaming on Vimeo — see docs/flows/15-video-streaming.md
import 'reflect-metadata';
import { createHmac } from 'node:crypto';

import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createTestTokens, TEST_AUDIENCE, TEST_ISSUER, type TestTokens } from '@ryh/testing';
import request from 'supertest';

import { AppModule } from '../../../../apps/video-service/src/app.module';
import { configureApp } from '../../../../apps/video-service/src/bootstrap';
import { readConfig } from '../../../../apps/video-service/src/config';
import { type VimeoGateway, type VimeoVideoDetails } from '../../../../apps/video-service/src/ports/vimeo.port';

const testEnv = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgres://ryh:ryh@localhost:5432/video',
  REDIS_URL: 'redis://localhost:6379',
  RABBITMQ_URL: 'amqp://guest:guest@localhost:5672',
  AUTH_JWKS_URL: 'http://localhost:3001/.well-known/jwks.json',
  AUTH_ISSUER: TEST_ISSUER,
  AUTH_AUDIENCE: TEST_AUDIENCE,
  VIMEO_WEBHOOK_SECRET: 'e2e_vimeo_secret',
  PAYMENT_WEBHOOK_SECRET: 'e2e_payment_secret',
};

class E2EVimeoGateway implements VimeoGateway {
  private seq = 5000;

  createTusUpload(input: { name: string; description?: string; sizeBytes: number; allowDownload: boolean }) {
    this.seq += 1;
    const vimeoVideoId = String(this.seq);
    return Promise.resolve({
      vimeoVideoId,
      vimeoUri: `/videos/${vimeoVideoId}`,
      uploadLink: `https://tus.vimeo.com/files/${vimeoVideoId}?size=${input.sizeBytes}`,
    });
  }

  getVideoDetails(vimeoVideoId: string): Promise<VimeoVideoDetails> {
    return Promise.resolve({
      vimeoVideoId,
      vimeoUri: `/videos/${vimeoVideoId}`,
      status: 'ready',
      durationSeconds: 300,
      embedUrl: `https://player.vimeo.com/video/${vimeoVideoId}`,
      hlsUrl: `https://player.vimeo.com/external/${vimeoVideoId}.m3u8`,
      thumbnailUrl: `https://i.vimeocdn.com/video/${vimeoVideoId}.jpg`,
      progressiveFiles: [
        { quality: 'hd', type: 'video/mp4', link: `https://cdn.vimeo.com/${vimeoVideoId}-hd.mp4` },
      ],
      downloadLinks: [
        { quality: 'source', type: 'video/mp4', link: `https://cdn.vimeo.com/${vimeoVideoId}-source.mp4` },
      ],
    });
  }

  updateVideoSettings(): Promise<void> {
    return Promise.resolve();
  }

  deleteVideo(): Promise<void> {
    return Promise.resolve();
  }

  verifyWebhookSignature(rawBody: string, signatureHeader: string | undefined): boolean {
    if (!signatureHeader) return false;
    const expected = createHmac('sha256', testEnv.VIMEO_WEBHOOK_SECRET).update(rawBody).digest('hex');
    return signatureHeader === expected;
  }
}

describe('Flow 15: Video streaming on Vimeo (Phase 1 · Consulting)', () => {
  let app: INestApplication;
  let tokens: TestTokens;
  let staffToken: string;
  let viewerToken: string;

  let adVideoId: string;
  let freeVideoId: string;
  let premiumVideoId: string;
  let purchaseId: string;
  let providerReference: string;

  beforeAll(async () => {
    tokens = await createTestTokens();
    const moduleRef = await Test.createTestingModule({
      imports: [
        AppModule.forRoot(readConfig(testEnv), {
          tokenVerifier: tokens.verifier,
          vimeoGateway: new E2EVimeoGateway(),
        }),
      ],
    }).compile();

    app = configureApp(moduleRef.createNestApplication({ logger: false, rawBody: true }), {
      swagger: false,
    });
    await app.init();

    staffToken = await tokens.issue({ sub: 'e2e_staff', kind: 'staff', permissions: ['courses:edit'] });
    viewerToken = await tokens.issue({ sub: 'e2e_viewer', kind: 'patient' });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('requires courses:edit permission to upload videos to Vimeo', async () => {
    await request(app.getHttpServer())
      .post('/v1/video/videos/uploads')
      .set('Authorization', `Bearer ${viewerToken}`)
      .set('Idempotency-Key', 'e2e_denied_upload_12345')
      .send({ title: 'Blocked', sizeBytes: 1024, accessTier: 'free', priceCents: 0 })
      .expect(403);
  });

  it('creates a Vimeo TUS upload ticket once per Idempotency-Key', async () => {
    const payload = {
      title: 'Favorite Promo Ad',
      description: 'Preview clip for premium program',
      sizeBytes: 1048576,
      kind: 'ad',
      accessTier: 'free',
      priceCents: 0,
    };

    const first = await request(app.getHttpServer())
      .post('/v1/video/videos/uploads')
      .set('Authorization', `Bearer ${staffToken}`)
      .set('Idempotency-Key', 'e2e_ad_upload_key_12345')
      .send(payload)
      .expect(201);

    const replay = await request(app.getHttpServer())
      .post('/v1/video/videos/uploads')
      .set('Authorization', `Bearer ${staffToken}`)
      .set('Idempotency-Key', 'e2e_ad_upload_key_12345')
      .send(payload)
      .expect(201);

    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body.video.id).toBe(first.body.video.id);
    adVideoId = first.body.video.id as string;
  });

  it('marks uploaded videos ready via signed Vimeo webhook and rejects bad signatures', async () => {
    const adDetails = await request(app.getHttpServer())
      .get(`/v1/video/videos/${adVideoId}`)
      .set('Authorization', `Bearer ${staffToken}`)
      .expect(200);

    const body = JSON.stringify({ uri: `/videos/${adDetails.body.vimeoVideoId as string}` });
    await request(app.getHttpServer())
      .post('/webhooks/vimeo')
      .set('Content-Type', 'application/json')
      .set('x-vimeo-signature', 'invalid')
      .send(body)
      .expect(401);

    const sig = createHmac('sha256', testEnv.VIMEO_WEBHOOK_SECRET).update(body).digest('hex');
    await request(app.getHttpServer())
      .post('/webhooks/vimeo')
      .set('Content-Type', 'application/json')
      .set('x-vimeo-signature', sig)
      .send(body)
      .expect(200)
      .expect(({ body: res }) => {
        expect(res).toEqual({ processed: true, videoId: adVideoId, status: 'ready' });
      });
  });

  it('allows public streaming of free videos', async () => {
    const uploaded = await request(app.getHttpServer())
      .post('/v1/video/videos/uploads')
      .set('Authorization', `Bearer ${staffToken}`)
      .set('Idempotency-Key', 'e2e_free_upload_123456')
      .send({ title: 'Free Intro Video', sizeBytes: 2048000, accessTier: 'free', priceCents: 0 })
      .expect(201);

    freeVideoId = uploaded.body.video.id as string;
    await request(app.getHttpServer())
      .post(`/v1/video/videos/${freeVideoId}/sync`)
      .set('Authorization', `Bearer ${staffToken}`)
      .expect(200);

    const stream = await request(app.getHttpServer())
      .get(`/v1/video/videos/${freeVideoId}/stream`)
      .expect(200);
    expect(stream.body.entitled).toBe(true);
    expect(stream.body.hlsUrl).toContain('.m3u8');
  });

  it('allows viewers to preview a chosen favorite ad before paying for a premium video', async () => {
    const uploaded = await request(app.getHttpServer())
      .post('/v1/video/videos/uploads')
      .set('Authorization', `Bearer ${staffToken}`)
      .set('Idempotency-Key', 'e2e_prem_upload_123456')
      .send({
        title: 'Premium Masterclass',
        sizeBytes: 9000000,
        accessTier: 'premium',
        priceCents: 4500,
        currency: 'USD',
        allowDownload: true,
      })
      .expect(201);

    premiumVideoId = uploaded.body.video.id as string;
    await request(app.getHttpServer())
      .post(`/v1/video/videos/${premiumVideoId}/sync`)
      .set('Authorization', `Bearer ${staffToken}`)
      .expect(200);

    const preview = await request(app.getHttpServer())
      .get(`/v1/video/videos/${premiumVideoId}/preview?adVideoId=${adVideoId}`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(200);

    expect(preview.body.previewVideo.id).toBe(adVideoId);
    expect(preview.body.targetVideo.requiresPayment).toBe(true);
    expect(preview.body.targetVideo.priceCents).toBe(4500);
  });

  it('blocks unpaid streaming and downloading of premium videos with 403', async () => {
    await request(app.getHttpServer())
      .get(`/v1/video/videos/${premiumVideoId}/stream`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(403);

    await request(app.getHttpServer())
      .get(`/v1/video/videos/${premiumVideoId}/download`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(403);
  });

  it('unlocks permanent library, streaming and download access after signed payment confirmation', async () => {
    const checkout = await request(app.getHttpServer())
      .post(`/v1/video/videos/${premiumVideoId}/checkout`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .set('Idempotency-Key', 'e2e_checkout_key_12345')
      .expect(201);

    purchaseId = checkout.body.id as string;
    providerReference = checkout.body.providerReference as string;

    const payBody = JSON.stringify({
      event: 'payment.succeeded',
      purchaseId,
      providerReference,
    });
    const paySig = createHmac('sha256', testEnv.PAYMENT_WEBHOOK_SECRET).update(payBody).digest('hex');

    await request(app.getHttpServer())
      .post('/webhooks/video-payments')
      .set('Content-Type', 'application/json')
      .set('x-payment-signature', paySig)
      .send(payBody)
      .expect(200);

    const library = await request(app.getHttpServer())
      .get('/v1/video/me/library')
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(200);
    expect(library.body).toHaveLength(1);
    expect(library.body[0].video.id).toBe(premiumVideoId);

    const stream = await request(app.getHttpServer())
      .get(`/v1/video/videos/${premiumVideoId}/stream`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(200);
    expect(stream.body.entitled).toBe(true);
    expect(stream.body.downloadLinks).toHaveLength(1);

    await request(app.getHttpServer())
      .get(`/v1/video/videos/${premiumVideoId}/download`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(200);
  });

  it('revokes access when a purchase is refunded', async () => {
    const refundBody = JSON.stringify({
      event: 'refund.succeeded',
      purchaseId,
      providerReference,
    });
    const refundSig = createHmac('sha256', testEnv.PAYMENT_WEBHOOK_SECRET)
      .update(refundBody)
      .digest('hex');

    await request(app.getHttpServer())
      .post('/webhooks/video-payments')
      .set('Content-Type', 'application/json')
      .set('x-payment-signature', refundSig)
      .send(refundBody)
      .expect(200);

    await request(app.getHttpServer())
      .get(`/v1/video/videos/${premiumVideoId}/stream`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(403);
  });
});
