# playback

`POST /v1/videos/:id/playback` 🔑 → a short-lived, signed playback URL (or token) from the video
provider, only if the member may watch (free, or an active entitlement). Never return a
permanent URL for premium videos. Waiting on the video provider decision (Mux or Cloudflare
Stream).
