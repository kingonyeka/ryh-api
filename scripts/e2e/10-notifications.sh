#!/usr/bin/env bash
# comms: the bell (in-app list) and the emails it sends. Needs comms running.
source "$(dirname "$0")/lib.sh"
ensure_member

section "The bell"
call GET '/v1/notifications?limit=3'
if [ "$STATUS" = 502 ] || [ "$STATUS" = 503 ]; then
  skip "comms isn't running (Kong answered $STATUS)"
  finish
  exit $?
fi
check "Newest first, with the unread count" 200 'unreadCount~=^[0-9]+$'
COUNT="$(printf '%s' "$BODY" | node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>process.stdout.write(String(JSON.parse(s).notifications.length)))')"
NEXT="$(json nextBefore)"
info "this page: $COUNT, unread: $(json unreadCount)"
FIRST_ID="$(json notifications.0.id)"
if [ -n "$NEXT" ]; then
  call GET "/v1/notifications?limit=3&before=$(node -p 'encodeURIComponent(process.argv[1])' "$NEXT")"
  check "The next page" 200
fi

section "Mark as read"
if [ -n "$FIRST_ID" ]; then
  call POST "/v1/notifications/$FIRST_ID/read"
  check "Mark one as read" 200 id="$FIRST_ID" 'readAt~=^20'
  call POST "/v1/notifications/$FIRST_ID/read"
  check "Marking it again is harmless" 200
else
  skip "mark one as read (no notifications yet)"
fi
call POST /v1/notifications/read-all
check "Mark all read" 200 unreadCount=0
call GET '/v1/notifications?limit=1'
check "Nothing unread now" 200 unreadCount=0

section "Mistakes"
call POST /v1/notifications/00000000-0000-4000-8000-000000000000/read
check "Someone else's or an unknown notification" 404 code=notification_not_found
call POST /v1/notifications/not-a-uuid/read
check "An invalid ID" 400 code=validation_failed
call GET '/v1/notifications?limit=500'
check "Too many at once" 400 code=validation_failed
SAVED="$TOKEN"; TOKEN=""
call GET /v1/notifications
check "Needs a token" 401 code=token_missing
TOKEN="$SAVED"

section "A new in-app notification arrives (change password → \"Password updated\")"
call POST /v1/account/password "{\"currentPassword\":\"$PASSWORD\",\"newPassword\":\"${PASSWORD}Bell5\"}"
check "Password changed" 200
call POST /v1/account/password "{\"currentPassword\":\"${PASSWORD}Bell5\",\"newPassword\":\"$PASSWORD\"}"
check "…and changed back" 200
found=1
for _ in $(seq 1 20); do
  call GET '/v1/notifications?limit=1' >/dev/null
  [ "$(json notifications.0.title)" = "Password updated" ] && [ "$(json unreadCount)" != 0 ] && { found=0; break; }
  sleep 0.5
done
assert "\"Password updated\" is at the top of the bell, unread" "$found" "not there after 10 s (is identity publishing? RABBITMQ_URL in .env)"

finish
