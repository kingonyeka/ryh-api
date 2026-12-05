import { type DynamicModule, Module } from '@nestjs/common';
import { AuthModule, type TokenVerifier } from '@ryh/auth';
import { HealthModule } from '@ryh/health';
import { IdempotencyModule, type IdempotencyStore, InMemoryIdempotencyStore } from '@ryh/idempotency';
import { RyhLoggerModule } from '@ryh/logger';
import { type InboxRepository, InMemoryInbox, InMemoryOutbox, type OutboxRepository } from '@ryh/messaging';

import { DefaultPaymentGateway } from './adapters/default-payment.gateway';
import { HttpVimeoGateway } from './adapters/http-vimeo.gateway';
import {
  InMemoryEntitlementRepository,
  InMemoryPreviewEngagementRepository,
  InMemoryPurchaseRepository,
  InMemoryVideoRepository,
} from './adapters/in-memory-video.repository';
import { VIDEO_INBOX, VIDEO_OUTBOX, VideoService } from './application/video.service';
import { type AppConfig } from './config';
import { VideosController } from './http/videos.controller';
import { WebhooksController } from './http/webhooks.controller';
import { MetaController } from './meta/meta.controller';
import { SERVICE_INFO, type ServiceInfo } from './meta/service-info';
import { PAYMENT_GATEWAY, type PaymentGateway } from './ports/payment.port';
import {
  ENTITLEMENT_REPOSITORY,
  type EntitlementRepository,
  PREVIEW_ENGAGEMENT_REPOSITORY,
  type PreviewEngagementRepository,
  PURCHASE_REPOSITORY,
  type PurchaseRepository,
  VIDEO_REPOSITORY,
  type VideoRepository,
} from './ports/video-repository.port';
import { VIMEO_GATEWAY, type VimeoGateway } from './ports/vimeo.port';

export interface AppModuleOverrides {
  /** Tests inject a verifier backed by a local key pair instead of the remote JWKS. */
  tokenVerifier?: TokenVerifier;
  vimeoGateway?: VimeoGateway;
  paymentGateway?: PaymentGateway;
  idempotencyStore?: IdempotencyStore;
  videoRepository?: VideoRepository;
  purchaseRepository?: PurchaseRepository;
  entitlementRepository?: EntitlementRepository;
  previewEngagementRepository?: PreviewEngagementRepository;
  outbox?: OutboxRepository<unknown>;
  inbox?: InboxRepository<unknown>;
}

@Module({})
export class AppModule {
  static forRoot(config: AppConfig, overrides: AppModuleOverrides = {}): DynamicModule {
    const info: ServiceInfo = { service: config.SERVICE_NAME, title: 'Video Streaming', phase: 1 };

    return {
      module: AppModule,
      imports: [
        RyhLoggerModule.forRoot({ service: config.SERVICE_NAME, level: config.LOG_LEVEL }),
        HealthModule.forRoot(),
        IdempotencyModule.forRoot(overrides.idempotencyStore ?? new InMemoryIdempotencyStore()),
        overrides.tokenVerifier
          ? AuthModule.withVerifier(overrides.tokenVerifier)
          : AuthModule.forRoot({
              issuer: config.AUTH_ISSUER,
              audience: config.AUTH_AUDIENCE,
              jwks: config.AUTH_JWKS_URL,
            }),
      ],
      controllers: [MetaController, VideosController, WebhooksController],
      providers: [
        { provide: SERVICE_INFO, useValue: info },
        {
          provide: VIMEO_GATEWAY,
          useValue:
            overrides.vimeoGateway ??
            new HttpVimeoGateway({
              apiBaseUrl: config.VIMEO_API_BASE_URL,
              accessToken: config.VIMEO_ACCESS_TOKEN,
              webhookSecret: config.VIMEO_WEBHOOK_SECRET,
            }),
        },
        {
          provide: PAYMENT_GATEWAY,
          useValue:
            overrides.paymentGateway ??
            new DefaultPaymentGateway({
              webhookSecret: config.PAYMENT_WEBHOOK_SECRET,
              autoVerifyInNonProd: config.NODE_ENV === 'development',
            }),
        },
        { provide: VIDEO_REPOSITORY, useValue: overrides.videoRepository ?? new InMemoryVideoRepository() },
        {
          provide: PURCHASE_REPOSITORY,
          useValue: overrides.purchaseRepository ?? new InMemoryPurchaseRepository(),
        },
        {
          provide: ENTITLEMENT_REPOSITORY,
          useValue: overrides.entitlementRepository ?? new InMemoryEntitlementRepository(),
        },
        {
          provide: PREVIEW_ENGAGEMENT_REPOSITORY,
          useValue: overrides.previewEngagementRepository ?? new InMemoryPreviewEngagementRepository(),
        },
        { provide: VIDEO_OUTBOX, useValue: overrides.outbox ?? new InMemoryOutbox() },
        { provide: VIDEO_INBOX, useValue: overrides.inbox ?? new InMemoryInbox() },
        VideoService,
      ],
    };
  }
}
