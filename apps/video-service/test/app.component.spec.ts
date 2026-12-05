import 'reflect-metadata';
import { createHmac } from 'node:crypto';

import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Permissions } from '@ryh/auth';
import { createTestTokens, TEST_AUDIENCE, TEST_ISSUER, type TestTokens } from '@ryh/testing';
import request from 'supertest';

import { DefaultPaymentGateway } from '../src/adapters/default-payment.gateway';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { readConfig } from '../src/config';
import { type VimeoGateway, type VimeoVideoDetails } from '../src/ports/vimeo.port';

const testEnv = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgres://ryh:ryh@localhost:5432/video',
  REDIS_URL: 'redis://localhost:6379',
  RABBITMQ_URL: 'amqp://guest:guest@localhost:5672',
  AUTH_JWKS_URL: 'http://localhost:3001/.well-known/jwks.json',
  AUTH_ISSUER: TEST_ISSUER,
  AUTH_AUDIENCE: TEST_AUDIENCE,
  VIMEO_WEBHOOK_SECRET: 'vimeo_test_secret',
  PAYMENT_WEBHOOK_SECRET: 'payment_test_secret',
};

class ComponentVimeoGateway implements VimeoGateway {
  private seq = 9000;

  createTusUpload(input: { name: string; description?: string; sizeBytes: number; allowDownload: boolean }) {
    this.seq += 1;
    const vimeoVideoId = String(this.seq);
    return Promise.resolve({
      vimeoVideoId,
      vimeoUri: `/videos/${vimeoVideoId}`,
      uploadLink: `https://tus.vimeo.com/upload/${vimeoVideoId}?size=${input.sizeBytes}`,
    });
  }

  getVideoDetails(vimeoVideoId: string): Promise<VimeoVideoDetails> {
    return Promise.resolve({
      vimeoVideoId,
      vimeoUri: `/videos/${vimeoVideoId}`,
      status: 'ready',
      durationSeconds: 245,
      embedUrl: `https://player.vimeo.com/video/${vimeoVideoId}`,
      hlsUrl: `https://player.vimeo.com/external/${vimeoVideoId}.m3u8`,
      thumbnailUrl: `https://i.vimeocdn.com/video/${vimeoVideoId}_640.jpg`,
      progressiveFiles: [
        {
          quality: 'hd',
          type: 'video/mp4',
          link: `https://cdn.vimeo.com/${vimeoVideoId}-1080p.mp4`,
          width: 1920,
          height: 1080,
        },
      ],
      downloadLinks: [
        {
          quality: 'source',
          type: 'video/mp4',
          link: `https://cdn.vimeo.com/${vimeoVideoId}-source.mp4`,
        },
      ],
    });
  }

  async updateVideoSettings(): Promise<void> {}
  async deleteVideo(): Promise<void> {}

  verifyWebhookSignature(rawBody: string, signatureHeader: string | undefined): boolean {
    if (!signatureHeader) return false;
    const expected = createHmac('sha256', testEnv.VIMEO_WEBHOOK_SECRET).update(rawBody).digest('hex');
    return signatureHeader === expected;
  }
}

describe('Video Streaming service (component)', () => {
  let app: INestApplication;
  let tokens: TestTokens;
  let vimeoGateway: ComponentVimeoGateway;
  let paymentGateway: DefaultPaymentGateway;

  beforeAll(async () => {
    tokens = await createTestTokens();
    vimeoGateway = new ComponentVimeoGateway();
    paymentGateway = new DefaultPaymentGateway({
      webhookSecret: testEnv.PAYMENT_WEBHOOK_SECRET,
      autoVerifyInNonProd: false,
    });

    const moduleRef = await Test.createTestingModule({
      imports: [
        AppModule.forRoot(readConfig(testEnv), {
          tokenVerifier: tokens.verifier,
          vimeoGateway,
          paymentGateway,
        }),
      ],
    }).compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false, rawBody: true }), { swagger: true });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('defaults to its own service name and port without any Daily config', () => {
    const config = readConfig(testEnv);
    expect(config.SERVICE_NAME).toBe('video-service');
    expect(config.PORT).toBe(3009);
    expect('DAILY_API_KEY' in config).toBe(false);
    expect('DAILY_WEBHOOK_SECRET' in config).toBe(false);
  });

  it('GET /health/live and /health/ready answer 200', async () => {
    await request(app.getHttpServer()).get('/health/live').expect(200);
    await request(app.getHttpServer()).get('/health/ready').expect(200);
  });

  it('GET /v1/video/meta is public and reports Video Streaming service', async () => {
    const res = await request(app.getHttpServer()).get('/v1/video/meta').expect(200);
    expect(res.body).toEqual({ service: 'video-service', title: 'Video Streaming', phase: 1 });
  });

  it('denies by default on protected routes and accepts valid tokens', async () => {
    const denied = await request(app.getHttpServer()).get('/v1/video/meta/whoami').expect(401);
    expect(denied.headers['content-type']).toContain('application/problem+json');

    const patientToken = await tokens.issue({ sub: 'usr_1', kind: 'patient' });
    const ok = await request(app.getHttpServer())
      .get('/v1/video/meta/whoami')
      .set('Authorization', `Bearer ${patientToken}`)
      .expect(200);
    expect(ok.body).toEqual({ sub: 'usr_1', kind: 'patient' });
  });

  it('sets security headers and serves OpenAPI docs when swagger is enabled', async () => {
    const res = await request(app.getHttpServer()).get('/health/live');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();

    const spec = await request(app.getHttpServer()).get('/docs/openapi.json').expect(200);
    expect(spec.body.info.title).toBe('Video Streaming API');
  });

  it('does not expose API docs when swagger is off (production)', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.forRoot(readConfig(testEnv), { tokenVerifier: tokens.verifier })],
    }).compile();
    const prod = configureApp(moduleRef.createNestApplication({ logger: false }), { swagger: false });
    await prod.init();
    await request(prod.getHttpServer()).get('/docs/openapi.json').expect(404);
    await prod.close();
  });

  it('builds the production token verifier from config when no override is given', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.forRoot(readConfig(testEnv))],
    }).compile();
    const real = moduleRef.createNestApplication({ logger: false });
    await real.init();
    await request(real.getHttpServer()).get('/health/live').expect(200);
    await real.close();
  });

  it('supports the full Vimeo flow: upload -> sync/webhook -> free stream -> ad preview -> pay -> permanent stream & download', async () => {
    const staffToken = await tokens.issue({
      sub: 'staff_editor',
      kind: 'staff',
      permissions: [Permissions.CoursesEdit],
    });
    const viewerToken = await tokens.issue({ sub: 'pat_viewer', kind: 'patient' });

    // Patient cannot upload
    await request(app.getHttpServer())
      .post('/v1/video/videos/uploads')
      .set('Authorization', `Bearer ${viewerToken}`)
      .set('Idempotency-Key', 'upload_denied_key_12345')
      .send({
        title: 'Unauthorized Upload',
        sizeBytes: 1000,
        accessTier: 'free',
        priceCents: 0,
      })
      .expect(403);

    // 1. Staff uploads an ad/preview video on Vimeo
    const adUploadRes = await request(app.getHttpServer())
      .post('/v1/video/videos/uploads')
      .set('Authorization', `Bearer ${staffToken}`)
      .set('Idempotency-Key', 'upload_ad_key_123456789')
      .send({
        title: 'Metabolic Masterclass Trailer Ad',
        description: '60-second promo ad',
        sizeBytes: 1200000,
        kind: 'ad',
        accessTier: 'free',
        priceCents: 0,
      })
      .expect(201);

    const adVideoId = adUploadRes.body.video.id as string;
    const adVimeoId = adUploadRes.body.video.vimeoVideoId as string;
    expect(adUploadRes.body.uploadLink).toContain('https://tus.vimeo.com/upload/');

    // Idempotent replay returns same video
    const adReplay = await request(app.getHttpServer())
      .post('/v1/video/videos/uploads')
      .set('Authorization', `Bearer ${staffToken}`)
      .set('Idempotency-Key', 'upload_ad_key_123456789')
      .send({
        title: 'Metabolic Masterclass Trailer Ad',
        description: '60-second promo ad',
        sizeBytes: 1200000,
        kind: 'ad',
        accessTier: 'free',
        priceCents: 0,
      })
      .expect(201);
    expect(adReplay.headers['idempotent-replayed']).toBe('true');
    expect(adReplay.body.video.id).toBe(adVideoId);

    // 2. Vimeo webhook marks the ad ready
    const vimeoPayload = JSON.stringify({ uri: `/videos/${adVimeoId}` });
    const vimeoSig = createHmac('sha256', testEnv.VIMEO_WEBHOOK_SECRET).update(vimeoPayload).digest('hex');
    await request(app.getHttpServer())
      .post('/webhooks/vimeo')
      .set('Content-Type', 'application/json')
      .set('x-vimeo-signature', vimeoSig)
      .send(vimeoPayload)
      .expect(200)
      .expect(({ body }) => {
        expect(body).toEqual({ processed: true, videoId: adVideoId, status: 'ready' });
      });

    // 3. Staff uploads a free video and a premium video linked to the ad
    const freeRes = await request(app.getHttpServer())
      .post('/v1/video/videos/uploads')
      .set('Authorization', `Bearer ${staffToken}`)
      .set('Idempotency-Key', 'upload_free_key_1234567')
      .send({
        title: 'Free Morning Mobility',
        sizeBytes: 5000000,
        accessTier: 'free',
        priceCents: 0,
      })
      .expect(201);
    const freeVideoId = freeRes.body.video.id as string;
    await request(app.getHttpServer())
      .post(`/v1/video/videos/${freeVideoId}/sync`)
      .set('Authorization', `Bearer ${staffToken}`)
      .expect(200);

    const premRes = await request(app.getHttpServer())
      .post('/v1/video/videos/uploads')
      .set('Authorization', `Bearer ${staffToken}`)
      .set('Idempotency-Key', 'upload_prem_key_1234567')
      .send({
        title: 'Premium Deep Metabolic Protocol',
        description: 'Full workshop + downloadable video',
        sizeBytes: 25000000,
        accessTier: 'premium',
        priceCents: 3900,
        currency: 'USD',
        allowDownload: true,
        previewAdVideoId: adVideoId,
      })
      .expect(201);
    const premVideoId = premRes.body.video.id as string;
    await request(app.getHttpServer())
      .post(`/v1/video/videos/${premVideoId}/sync`)
      .set('Authorization', `Bearer ${staffToken}`)
      .expect(200);

    // 4. Users can browse ads & catalog and watch free videos immediately
    const adsList = await request(app.getHttpServer()).get('/v1/video/ads').expect(200);
    expect(adsList.body).toHaveLength(1);
    expect(adsList.body[0].id).toBe(adVideoId);

    const catalogList = await request(app.getHttpServer())
      .get('/v1/video/videos?kind=content')
      .set('Authorization', 'Bearer invalid.jwt.token')
      .expect(200);
    expect(catalogList.body).toHaveLength(2);

    const singleVideo = await request(app.getHttpServer())
      .get(`/v1/video/videos/${premVideoId}`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(200);
    expect(singleVideo.body.hasAccess).toBe(false);

    const freeStream = await request(app.getHttpServer())
      .get(`/v1/video/videos/${freeVideoId}/stream?refresh=true`)
      .expect(200);
    expect(freeStream.body.entitled).toBe(true);
    expect(freeStream.body.hlsUrl).toContain('.m3u8');

    // 5. Unpaid user cannot stream or download the premium video, but CAN watch their favorite ad preview
    await request(app.getHttpServer())
      .get(`/v1/video/videos/${premVideoId}/stream`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(403);

    const previewRes = await request(app.getHttpServer())
      .get(`/v1/video/videos/${premVideoId}/preview?adVideoId=${adVideoId}`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(200);
    expect(previewRes.body.targetVideo.requiresPayment).toBe(true);
    expect(previewRes.body.targetVideo.priceCents).toBe(3900);
    expect(previewRes.body.previewVideo.id).toBe(adVideoId);
    expect(previewRes.body.previewVideo.embedUrl).toContain('player.vimeo.com');

    // 6. User proceeds to pay for the premium video
    const checkoutRes = await request(app.getHttpServer())
      .post(`/v1/video/videos/${premVideoId}/checkout`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .set('Idempotency-Key', 'checkout_prem_key_12345')
      .expect(201);
    const purchaseId = checkoutRes.body.id as string;
    expect(checkoutRes.body.status).toBe('pending');
    expect(checkoutRes.body.amountCents).toBe(3900);

    // Payment webhook confirms settlement and permanently unlocks the video
    const payPayload = JSON.stringify({
      event: 'payment.succeeded',
      purchaseId,
      providerReference: checkoutRes.body.providerReference,
    });
    const paySig = createHmac('sha256', testEnv.PAYMENT_WEBHOOK_SECRET).update(payPayload).digest('hex');
    await request(app.getHttpServer())
      .post('/webhooks/video-payments')
      .set('Content-Type', 'application/json')
      .set('x-payment-signature', paySig)
      .send(payPayload)
      .expect(200)
      .expect(({ body }) => {
        expect(body).toEqual({ processed: true, purchaseId });
      });

    // 7. User can also confirm via POST /purchases/:id/confirm when settled, and access library/stream/download
    paymentGateway.markSettled(checkoutRes.body.providerReference as string);
    await request(app.getHttpServer())
      .post(`/v1/video/purchases/${purchaseId}/confirm`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .set('Idempotency-Key', 'confirm_prem_key_123456')
      .send({ providerReference: checkoutRes.body.providerReference })
      .expect(200);

    const libraryRes = await request(app.getHttpServer())
      .get('/v1/video/me/library')
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(200);
    expect(libraryRes.body).toHaveLength(1);
    expect(libraryRes.body[0].video.id).toBe(premVideoId);
    expect(libraryRes.body[0].video.hasAccess).toBe(true);

    const paidStream = await request(app.getHttpServer())
      .get(`/v1/video/videos/${premVideoId}/stream`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(200);
    expect(paidStream.body.entitled).toBe(true);
    expect(paidStream.body.hlsUrl).toContain('.m3u8');
    expect(paidStream.body.progressiveFiles).toHaveLength(1);
    expect(paidStream.body.downloadLinks).toHaveLength(1);

    const paidDownload = await request(app.getHttpServer())
      .get(`/v1/video/videos/${premVideoId}/download`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(200);
    expect(paidDownload.body.downloadLinks).toHaveLength(1);

    // 8. Staff can update and delete a video
    await request(app.getHttpServer())
      .patch(`/v1/video/videos/${freeVideoId}`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ title: 'Free Morning Mobility v2' })
      .expect(200)
      .expect(({ body }) => {
        expect(body.title).toBe('Free Morning Mobility v2');
      });

    await request(app.getHttpServer())
      .delete(`/v1/video/videos/${freeVideoId}`)
      .set('Authorization', `Bearer ${staffToken}`)
      .expect(200)
      .expect(({ body }) => {
        expect(body).toEqual({ deleted: true, videoId: freeVideoId });
      });
  });
});
