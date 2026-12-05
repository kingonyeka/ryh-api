<!-- Generated from tools/generators/service/services.json — edit the manifest, then run `pnpm gen:service --docs-only`. -->

# Video Streaming service

`@ryh/video-service` · port `3009` · Phase 1 · Consulting

Vimeo-hosted video uploads, free videos, ad/trailer previews, paid unlocks, permanent library access, streaming and downloads.

## Responsibilities and data

|          |                                                                  |
| -------- | ---------------------------------------------------------------- |
| Owns     | videos; ad previews; purchases; entitlements                     |
| Database | `video` (its own PostgreSQL database; no other service reads it) |
| Designs  | VOD·01–06                                                        |

## Endpoints

All public routes go through the API gateway at `/v1/video/…`. `/internal/…` routes are reachable only inside the cluster (service token + mTLS) and are not exposed by the gateway. Webhook routes verify the provider's signature instead of a user token. Live, interactive docs: `http://localhost:3009/docs` (OpenAPI JSON at `/docs/openapi.json`).

| Method   | Path                                       | What it does                                                                        | Who can call it              | Idempotency-Key |
| -------- | ------------------------------------------ | ----------------------------------------------------------------------------------- | ---------------------------- | --------------- |
| `GET`    | `/health/live`                             | Liveness probe (process up)                                                         | Public                       | —               |
| `GET`    | `/health/ready`                            | Readiness probe (dependencies up)                                                   | Public                       | —               |
| `GET`    | `/v1/video/meta`                           | Service name, title and phase                                                       | Public                       | —               |
| `POST`   | `/v1/video/videos/uploads`                 | Create a Vimeo TUS upload ticket and register video metadata (free, ad, or premium) | Staff · `courses:edit`       | Yes             |
| `GET`    | `/v1/video/videos`                         | List published videos with pricing, preview metadata and caller access status       | Public                       | —               |
| `GET`    | `/v1/video/ads`                            | List published ad/preview videos users can preview before paying                    | Public                       | —               |
| `GET`    | `/v1/video/videos/{videoId}`               | Get public video details and preview metadata                                       | Public                       | —               |
| `PATCH`  | `/v1/video/videos/{videoId}`               | Update video metadata, tier, pricing, linked preview ad or download policy          | Staff · `courses:edit`       | —               |
| `DELETE` | `/v1/video/videos/{videoId}`               | Delete a video from the service and Vimeo                                           | Staff · `courses:edit`       | —               |
| `POST`   | `/v1/video/videos/{videoId}/sync`          | Sync transcode status, streaming URLs and download links from Vimeo                 | Staff · `courses:edit`       | —               |
| `GET`    | `/v1/video/videos/{videoId}/preview`       | Watch the video's preview or chosen favorite ad before paying                       | Public                       | —               |
| `POST`   | `/v1/video/videos/{videoId}/checkout`      | Start a purchase for a premium video                                                | Signed in (patient or staff) | Yes             |
| `POST`   | `/v1/video/purchases/{purchaseId}/confirm` | Verify payment completion and grant permanent access                                | Signed in (patient or staff) | Yes             |
| `GET`    | `/v1/video/videos/{videoId}/stream`        | Stream a free video or a paid premium video (embed, HLS and progressive files)      | Public                       | —               |
| `GET`    | `/v1/video/videos/{videoId}/download`      | Get Vimeo download links for a free or entitled premium video                       | Public                       | —               |
| `GET`    | `/v1/video/me/library`                     | List all premium videos the signed-in user has permanently unlocked                 | Signed in (patient or staff) | —               |
| `POST`   | `/webhooks/vimeo`                          | Vimeo transcode and upload completion webhook                                       | Provider signature           | —               |
| `POST`   | `/webhooks/video-payments`                 | Signed payment webhook that unlocks purchased premium videos                        | Provider signature           | —               |

Errors use [RFC 9457 problem details](../../docs/api/conventions.md#errors) (`application/problem+json`) with a stable `code`. Routes marked _Idempotency-Key: Yes_ require the header; see [idempotency](../../docs/architecture/idempotency.md).

## Events

**Publishes** (through its transactional outbox)

- `video.uploaded`
- `video.ready`
- `video.access_granted`

**Consumes** (idempotently, through its inbox)

- `order.paid`
- `refund.succeeded`

Payload schemas live in [`@ryh/contracts`](../../packages/contracts/src).

## Configuration

Shared settings (`DATABASE_URL`, `REDIS_URL`, `RABBITMQ_URL`, `AUTH_*`, `LOG_LEVEL`, `PORT`) are described in [`.env.example`](../../.env.example).

| Variable                 | Purpose                                                           |
| ------------------------ | ----------------------------------------------------------------- |
| `VIMEO_ACCESS_TOKEN`     | Provider or service setting (required once the integration ships) |
| `VIMEO_WEBHOOK_SECRET`   | Provider or service setting (required once the integration ships) |
| `PAYMENT_WEBHOOK_SECRET` | Provider or service setting (required once the integration ships) |

## Run and test

```bash
pnpm infra:up                                  # Postgres, Redis, RabbitMQ, MinIO, Mailpit, Kong
pnpm --filter @ryh/video-service dev        # http://localhost:3009
pnpm --filter @ryh/video-service test       # unit + component tests
pnpm --filter @ryh/video-service test:cov   # with the 80% coverage gate
```
