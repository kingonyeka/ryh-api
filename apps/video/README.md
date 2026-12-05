# video service

Owns the **standalone videos** on Vimeo: the short free recordings (anyone can watch) and the
premium videos members buy and stream whenever they like. It decides who may watch what, hands out playback, and remembers where each member
stopped.

It also stores the **12-week program's class replays** on Vimeo for the coaching service (see
"Class replays" below); coaching decides who watches them.

**Not here:** the 12-week coaching program itself (the **coaching** service) and prices or
payments (the **commerce** service). Video never takes money; commerce never decides access.

|               |                                            |
| ------------- | ------------------------------------------ |
| Package       | `@ryh/video`                               |
| Port          | **3007**                                   |
| Database      | `video` (login `video_svc`)                |
| Gateway paths | `/v1/videos/*`, `/v1/admin/videos/*`       |
| Commit scope  | `video`, e.g. `feat(video): vimeo uploads` |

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
  participant A as Admin app
  participant B as Browser
  participant V as video
  participant VM as Vimeo
  participant CO as commerce
  participant MQ as RabbitMQ
  A->>V: POST /v1/admin/videos/:id/upload {size}
  V->>VM: new hidden, domain-locked video (tus)
  A->>VM: file, straight from the browser (tus)
  V->>VM: every minute: encoded yet? → ready → staff publish
  B->>V: GET /v1/videos (free / owned / locked)
  B->>CO: POST /v1/checkout {productId of a premium video}
  CO-->>MQ: commerce.order.confirmed.v1 {lines: [{kind: "video", refId: slug}]}
  MQ->>V: access (video_entitlements) → video.access.granted.v1 (comms email)
  B->>V: POST /v1/videos/:id/playback → Vimeo player URL
  B->>V: PUT /v1/videos/:id/progress (every ~15 s)
```

## Vimeo

- **Plan:** Core or above (domain-level privacy). **Token:** developer.vimeo.com/apps → your app →
  personal access token with the `public`, `private`, `edit`, `upload` and `video_files` scopes →
  `VIMEO_ACCESS_TOKEN` (Render, never in chat). `VIDEO_PROVIDER=vimeo`.
- **Privacy, set on every video we upload or link:** hidden from vimeo.com
  (`privacy.view: disable`), embeddable only on `VIMEO_EMBED_DOMAINS` (`privacy.embed: whitelist`),
  no downloads, no comments. A copied embed won't play on anyone else's site.
- **Who gets the player URL:** free videos: anyone; premium: owners (bought or given), checked
  on every playback request. Archived premium videos keep playing for owners.
- **Uploads** go from the admin app straight to Vimeo with tus (resumable), never through us.
  Or link a video already on Vimeo by its link or ID.
- **Processing:** a job asks Vimeo every minute about `processing` videos → `ready` (duration,
  thumbnail, player URL) or `failed`. Staff publish when ready.
- Locally and on staging `VIDEO_PROVIDER=fake`: a test player page (`GET /v1/videos/dev-player/:id`), and uploads go to `PATCH /v1/videos/dev-upload/:id` and "encode" instantly. Neither route exists with `vimeo`.

## Class replays (for coaching)

1. After a live class, coaching sends `coaching.replay.recorded.v1` with a download link from
   Daily (valid for 12 hours).
2. Video makes a `videos` row (`origin = coaching_replay`, `originRef` = the class ID) and asks
   Vimeo to fetch the file itself (`upload.approach: pull`): hidden and domain-locked like every
   video.
3. The processing job sees it encoded and sends `video.replay.ready.v1 { sessionId, videoId,
playerUrl, durationSeconds, thumbnailUrl }` (or `video.replay.failed.v1`). Coaching shows
   "Watch replay".

Replays never appear in the catalog or the admin video list, and staff can't edit them here.
A replay that failed is tried again if coaching sends the recording again.

## Layout

```
src/
  config.ts, container.ts, app.ts (createServices), main.ts, migrate.ts
  db/schema.ts          videos, video_entitlements, watch_progress, processed_events, outbox
  shared/events.ts      the event contract with commerce, identity and comms
  modules/
    vimeo/              Vimeo REST client (upload ticket, adopt, status) and the fake
    catalog/            GET /v1/videos, GET /v1/videos/:slug
    watch/              playback, progress, "Continue watching", "My videos"
    entitlements/       commerce/identity events → access; staff grants
    replays/            coaching's class recordings → Vimeo (pull)
    admin/              staff: create, upload, link, sync, publish, archive, reorder
    jobs/               every minute: Vimeo processing status
  test/helpers.ts       test app, tokens, createVideo()
drizzle/                migrations (pnpm --filter @ryh/video db:generate after schema changes)
```

## Settings

| Setting                                             | Default |                                                              |
| --------------------------------------------------- | ------- | ------------------------------------------------------------ |
| `VIDEO_PROVIDER`                                    | `fake`  | `vimeo` for real videos                                      |
| `VIMEO_ACCESS_TOKEN`                                | —       | required with `vimeo`                                        |
| `VIMEO_EMBED_DOMAINS`                               | —       | the app's hostnames, comma-separated (required with `vimeo`) |
| `ALLOW_FAKE_VIDEO`                                  | `false` | `fake` in production only if `true` (staging)                |
| `RABBITMQ_URL`                                      | —       | purchases and recordings in, events out (`video.events`)     |
| `WAKE_URLS`                                         | —       | Render: wake comms and coaching after publishing             |
| `JOBS_INTERVAL_MS`                                  | `60000` | how often to ask Vimeo                                       |
| `VIDEO_DATABASE_NAME`, `CREATE_DATABASE_IF_MISSING` | —       | Render's shared Postgres                                     |

## Rules

- **Premium player URLs go only to owners.** Checked on every playback request; the player
  itself only plays on our domains.
- **Access comes from events.** `commerce.order.confirmed.v1` grants, `commerce.order.refunded.v1`
  revokes. Record each `eventId` in `processed_events` in the same transaction (events can
  arrive twice).
- **No cross-database reads.** `userId` is identity's ID; there is no foreign key to users.
- **Register fixed paths before `/:slug`** (e.g. `/v1/videos/library`), or Express matches the
  slug route first.
- Same conventions as identity: Zod for input, RFC 9457 errors with a `code`, tests against a
  real Postgres, 80% coverage.
