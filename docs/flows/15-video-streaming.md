<!-- Generated from tools/generators/flows/flows.py — edit there, then run it. -->
# Flow 15: Video streaming on Vimeo

Phase 1 · Consulting · Screens VOD·01–06 · Services: Video Streaming, Orders & Checkout, Payments

Staff upload free, ad/preview and premium videos to Vimeo; viewers watch free videos and preview their favorite ad before paying to permanently unlock streaming and downloads.

```mermaid
sequenceDiagram
    autonumber
    actor E as Staff editor
    actor U as Viewer
    participant VI as Video Streaming
    participant VM as Vimeo
    participant PA as Payment webhook
    E->>VI: POST /v1/video/videos/uploads (Idempotency-Key)
    VI->>VM: POST /me/videos (approach = tus)
    VI-->>E: 201 uploadLink
    VM->>VI: POST /webhooks/vimeo (signed, ready)
    U->>VI: GET /v1/video/videos/{freeId}/stream
    VI-->>U: 200 Vimeo embed, HLS and downloads
    U->>VI: GET /v1/video/videos/{premId}/preview?adVideoId={adId}
    VI-->>U: 200 ad preview + purchase price
    U->>VI: POST /v1/video/videos/{premId}/checkout (Idempotency-Key)
    PA->>VI: POST /webhooks/video-payments (signed, paid)
    U->>VI: GET /v1/video/me/library & /stream & /download
    VI-->>U: 200 permanent access, stream and downloads
```

## Steps

1. Staff create a Vimeo TUS upload ticket for free, ad/preview, or premium videos; Vimeo webhooks or sync mark the video ready.
2. Any viewer can list videos and immediately stream or download free videos.
3. For premium videos, viewers can browse and preview their favorite ad clip before checkout.
4. After payment settles (via signed webhook, confirmation, or order.paid event), an entitlement grants permanent access in the user's library for streaming and downloading anytime.

## Failure paths

- Unpaid viewers attempting to stream or download a premium video receive 403 payment_required.
- Invalid Vimeo or payment webhook signatures are rejected with 401.

## Automated tests

[`tests/e2e/src/flows/15-video-streaming.e2e-spec.ts`](../../tests/e2e/src/flows/15-video-streaming.e2e-spec.ts) — each scenario below is one test.

- [x] requires courses:edit permission to upload videos to Vimeo
- [x] creates a Vimeo TUS upload ticket once per Idempotency-Key
- [x] marks uploaded videos ready via signed Vimeo webhook and rejects bad signatures
- [x] allows public streaming of free videos
- [x] allows viewers to preview a chosen favorite ad before paying for a premium video
- [x] blocks unpaid streaming and downloading of premium videos with 403
- [x] unlocks permanent library, streaming and download access after signed payment confirmation
- [x] revokes access when a purchase is refunded
