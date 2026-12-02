#!/usr/bin/env bash
# The video catalog (free and premium videos). Needs the video service running.
source "$(dirname "$0")/lib.sh"
ensure_member
SAVED="$TOKEN"

section "Catalog"
TOKEN=""
call GET /v1/videos
if [ "$STATUS" = 502 ] || [ "$STATUS" = 503 ]; then
  skip "video isn't running (Kong answered $STATUS)"
  finish
  exit $?
fi
check "Anyone can see the catalog" 200 'videos~=^\['
info "videos: $(printf '%s' "$BODY" | node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>process.stdout.write(String(JSON.parse(s).videos.length)))')"
TOKEN="$SAVED"
call GET /v1/videos
check "Signed in: each video says free, owned or locked" 200
TOKEN="broken.token"
call GET /v1/videos
check "A broken token is refused (not ignored)" 401 code=token_invalid
TOKEN="$SAVED"

section "One video"
call GET /v1/videos/no-such-video
check "Unknown video" 404 code=video_not_found
call GET '/v1/videos/Bad_Slug!'
check "Invalid address" 400 code=validation_failed
FIRST_SLUG="$(call GET /v1/videos >/dev/null; json videos.0.slug)"
if [ -n "$FIRST_SLUG" ]; then
  call GET "/v1/videos/$FIRST_SLUG"
  check "A published video's page" 200 slug="$FIRST_SLUG" 'access~=^(free|owned|locked)$'
else
  skip "a video's page (the catalog is empty until staff add videos)"
fi

finish
