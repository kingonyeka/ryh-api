#!/usr/bin/env bash
# Videos (local: staff steps need a local super admin): staff add a free video (linked from
# Vimeo) and a premium one (uploaded), publish them; anyone plays the free one; a member buys
# the premium one (commerce) → "Your video is ready" → plays it, progress, "Continue watching",
# "My videos" → refund takes it away; staff grant it by hand.
# VIDEO_PROVIDER=fake locally: a test player instead of Vimeo, files "encode" instantly.
source "$(dirname "$0")/lib.sh"
source "$(dirname "$0")/commerce-lib.sh"
source "$(dirname "$0")/booking-lib.sh"
title "29 · Videos: free, premium, progress"

if ! staff_sign_in; then
  skip "Needs localhost and a local super admin (pnpm staff:create)"
  finish
  exit 0
fi
STAFF="$STAFF_TOKEN"
RUN="$(node -p 'Date.now().toString(36)')"
TOKEN="$STAFF"

section "Staff: a free video linked from Vimeo"
call POST /v1/admin/videos "{\"title\":\"Why weight settles around the middle $RUN\",\"tier\":\"free\",\"description\":\"Ten minutes.\"}"
check "Draft" 201 status=draft tier=free 'slug~=^why-weight-settles'
FREE="$(json id)"
FREE_SLUG="$(json slug)"
call POST "/v1/admin/videos/$FREE/link" '{"vimeo":"https://youtube.com/watch?v=1"}'
check "Only Vimeo links" 400 code=invalid_vimeo_link
call POST "/v1/admin/videos/$FREE/link" "{\"vimeo\":\"https://vimeo.com/7$(node -p 'String(Date.now()).slice(-8)')\"}"
check "Linked: private on Vimeo, encoded" 200 status=ready 'vimeoId~=^[0-9]+$' 'playerUrl~=.'
call POST "/v1/admin/videos/$FREE/publish"
check "Published" 200 status=published

section "Staff: a premium video uploaded from the admin app"
PREMIUM_SLUG="e2e-masterclass-$RUN"
call POST /v1/admin/videos "{\"title\":\"E2E Masterclass $RUN\",\"slug\":\"$PREMIUM_SLUG\",\"tier\":\"premium\"}"
check "Draft" 201 "slug=$PREMIUM_SLUG"
PREMIUM="$(json id)"
call POST "/v1/admin/videos/$PREMIUM/publish"
check "No file yet: can't publish" 409 code=video_not_ready
call POST "/v1/admin/videos/$PREMIUM/upload" '{"size":734003200}'
check "A tus upload URL for the browser" 200 video.status=processing upload.approach=tus 'upload.uploadUrl~=.'
call POST "/v1/admin/videos/$PREMIUM/sync"
check "\"Check Vimeo now\": ready" 200 status=ready 'durationSeconds~=^[0-9]+$'
call POST "/v1/admin/videos/$PREMIUM/publish"
check "Published" 200 status=published
call POST /v1/admin/products "{\"slug\":\"$PREMIUM_SLUG\",\"kind\":\"video\",\"refId\":\"$PREMIUM_SLUG\",\"name\":\"E2E Masterclass\",\"prices\":[{\"currency\":\"USD\",\"unitAmount\":4900}]}"
check "Its price in commerce (kind video, refId = slug)" 201 kind=video
PRODUCT="$(json id)"

section "Anyone: the catalog and the free video"
TOKEN=""
call GET /v1/videos
check "Catalog" 200 'videos.0.id~=.'
call GET "/v1/videos/$PREMIUM_SLUG"
check "Premium: locked" 200 access=locked tier=premium
call POST "/v1/videos/$FREE_SLUG/playback"
check "The free video plays without signing in" 200 provider=vimeo saveProgress=false 'embedUrl~=dnt=1'
call POST "/v1/videos/$PREMIUM/playback"
check "The premium one needs an account" 401 code=sign_in_required

new_member videos || { _record 0 "A new member" "status $STATUS"; finish; exit 1; }
MEMBER_TOKEN="$TOKEN"

section "A member buys the premium video"
call POST "/v1/videos/$PREMIUM/playback"
check "\"Buy this video\"" 403 code=video_locked purchase.kind=video "purchase.refId=$PREMIUM_SLUG"
call GET "/v1/products?kind=video&refId=$PREMIUM_SLUG"
check "Its price (commerce)" 200 "products.0.id=$PRODUCT"
before="$(mail_latest_id "$M_EMAIL")"
with_key "$(new_key)" POST /v1/checkout "{\"country\":\"US\",\"items\":[{\"productId\":\"$PRODUCT\"}]}"
check "Checkout" 201 order.total=4900
ORDER="$(json order.id)"
URL="$(json payment.checkoutUrl)"
fake_payments_on "$URL"
press "$URL" pay >/dev/null
if wait_for_status "/v1/videos/$PREMIUM_SLUG" access owned; then
  check "Owned (commerce → RabbitMQ → video)" 200 access=owned
else
  check "Owned (needs RabbitMQ, commerce and video)" 200 access=owned
fi
expect_mail_matching "\"Your video is ready\" (comms)" "$M_EMAIL" "$before" "^Your video is ready: E2E Masterclass" "/videos/$PREMIUM_SLUG"

section "Watching"
call POST "/v1/videos/$PREMIUM/playback"
check "Plays" 200 startAt=0 saveProgress=true
call PUT "/v1/videos/$PREMIUM/progress" '{"positionSeconds":125}'
check "Progress saved" 200 positionSeconds=125 completed=false
call POST "/v1/videos/$PREMIUM_SLUG/playback"
check "Picks up where they stopped" 200 startAt=125 'embedUrl~=#t=2m5s$'
call GET /v1/videos/continue-watching
check "\"Continue watching\"" 200 "videos.0.id=$PREMIUM" videos.0.positionSeconds=125
call GET /v1/videos/library
check "\"My videos\"" 200 "videos.0.id=$PREMIUM" videos.0.source=purchase
call PUT "/v1/videos/$PREMIUM/progress" '{"positionSeconds":86400}'
check "Watched to the end: completed" 200 completed=true percent=100
call GET /v1/videos/continue-watching
check "…and off \"Continue watching\"" 200 videos=[]

section "Refund takes it away; staff can give it"
TOKEN="$STAFF"
call GET "/v1/admin/orders/$ORDER"
PAYMENT="$(json payments.0.id)"
with_key "$(new_key)" POST "/v1/admin/orders/$ORDER/refunds" "{\"paymentId\":\"$PAYMENT\",\"reason\":\"E2E video refund\"}"
check "Refunded" 201 status=refunded
TOKEN="$MEMBER_TOKEN"
if wait_for_status "/v1/videos/$PREMIUM_SLUG" access locked; then
  check "Locked again" 200 access=locked
else
  check "Locked again (needs RabbitMQ)" 200 access=locked
fi
MEMBER_ID="$(printf '%s' "$MEMBER_TOKEN" | cut -d. -f2 | node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>process.stdout.write(JSON.parse(Buffer.from(s,"base64url")).sub))')"
TOKEN="$STAFF"
call POST "/v1/admin/videos/$PREMIUM/grants" "{\"userId\":\"$MEMBER_ID\"}"
check "Staff give it back" 201 source=grant active=true
call GET "/v1/admin/videos/$PREMIUM"
check "The admin view: 1 owner" 200 owners=1 status=published
TOKEN="$MEMBER_TOKEN"
call POST "/v1/videos/$PREMIUM/playback"
check "Plays again" 200

section "Archive: off the catalog, owners keep it"
TOKEN="$STAFF"
call POST "/v1/admin/videos/$PREMIUM/archive"
check "Archived" 200 status=archived
TOKEN=""
call GET "/v1/videos/$PREMIUM_SLUG"
check "Gone from the catalog" 404
TOKEN="$MEMBER_TOKEN"
call POST "/v1/videos/$PREMIUM/playback"
check "The owner still watches" 200

finish
