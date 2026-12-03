# video service

Owns the **standalone videos**: the 3–6 free short recordings and the premium videos members
can buy. It decides who may watch what, hands out playback, and remembers where each member
stopped.

**Not here:** the 12-week coaching program (the **learning** service) and prices or payments
(the **commerce** service). Video never takes money; commerce never decides access.

|               |                                              |
| ------------- | -------------------------------------------- |
| Package       | `@ryh/video`                                 |
| Port          | **3007**                                     |
| Database      | `video` (login `video_svc`)                  |
| Gateway paths | `/v1/videos/*`, `/v1/admin/videos/*`         |
| Commit scope  | `video`, e.g. `feat(video): playback tokens` |

## Run it

```powershell
pnpm infra:up                          # Postgres, Kong, …
pnpm --filter @ryh/video db:migrate    # create the tables
pnpm --filter @ryh/identity dev        # identity must run too: video checks tokens with its keys
pnpm --filter @ryh/video dev           # http://localhost:3007/health/ready
pnpm --filter @ryh/video test
```

Through Kong: <http://localhost:8000/v1/videos>.

First time on a machine whose Postgres already existed before this service: create the
database once (see the root README, "Adding the video database").

## How it fits

```mermaid
sequenceDiagram
  participant B as Browser
  participant V as video
  participant CO as commerce
  participant MQ as RabbitMQ
  participant P as Video provider
  B->>V: GET /v1/videos (catalog, access per video)
  B->>CO: POST /v1/checkout {productId of a premium video}
  Note over CO: payment confirmed (webhook)
  CO-->>MQ: commerce.order.confirmed.v1 {lines: [{kind: "video", refId}]}
  MQ->>V: grant access (video_entitlements)
  B->>V: POST /v1/videos/:id/playback
  V->>P: signed, short-lived playback token
  V-->>B: playback URL
  B->>V: PUT /v1/videos/:id/progress (every ~15 s)
```

## Layout

```
src/
  config.ts, container.ts, app.ts, main.ts, migrate.ts
  db/schema.ts          videos, video_entitlements, watch_progress, processed_events, outbox
  events/events.ts      the event contract with commerce and comms
  modules/
    catalog/            ✅ GET /v1/videos, GET /v1/videos/:slug (built, tested)
    playback/           ⏳ signed playback (needs the video provider)
    entitlements/       ⏳ commerce.order.confirmed / refunded consumers, "My videos"
    progress/           ⏳ watch progress, "Continue watching"
    admin/              ⏳ staff: upload, publish, reorder, archive, grant
  test/helpers.ts       test app, tokens, createVideo()
drizzle/                migrations (pnpm --filter @ryh/video db:generate after schema changes)
```

Each unbuilt module folder has a README describing what it should do.

## Rules

- **Premium URLs are never permanent.** Playback is signed and short-lived, checked on every
  request.
- **Access comes from events.** `commerce.order.confirmed.v1` grants, `commerce.order.refunded.v1`
  revokes. Record each `eventId` in `processed_events` in the same transaction (events can
  arrive twice).
- **No cross-database reads.** `userId` is identity's ID; there is no foreign key to users.
- **Register fixed paths before `/:slug`** (e.g. `/v1/videos/library`), or Express matches the
  slug route first.
- Same conventions as identity: Zod for input, RFC 9457 errors with a `code`, tests against a
  real Postgres, 80% coverage.

## Open decisions (Lee confirms before building)

1. **Video provider:** Mux or Cloudflare Stream (upload, encoding, signed playback).
2. **Free videos:** watchable by anyone, or signed-in members only? (Catalog is public either way.)
