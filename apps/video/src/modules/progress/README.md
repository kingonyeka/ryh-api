# progress

`PUT /v1/videos/:id/progress` 🔑 `{ positionSeconds }`: the player saves this every ~15 seconds
and on pause. Mark `completedAt` at ≥ 90% watched and publish `video.completed.v1` once.
`GET /v1/videos/continue-watching` 🔑 for the home page.
