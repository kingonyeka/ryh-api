#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────────────────────
# End-to-end test of everything built so far, with curl, through the Kong gateway.
#
#   Run it in Git Bash (VS Code terminal → "+" → Git Bash), from the repo root:
#     bash scripts/e2e.sh
#
#   Locally it reads codes and links from Mailpit by itself. Anywhere else (staging) it asks you
#   to paste them (they're printed in identity's logs). Every request is printed as a curl
#   command you can copy and run on its own. Full guide: docs/testing-with-curl.md
#
#   Settings (all optional), e.g.  EMAIL=someone@example.com PHONE=+2348011111111 bash scripts/e2e.sh
#     API_URL        gateway URL                      default http://localhost:8000
#     MAILPIT_URL    Mailpit, to read codes ("" = ask) default http://localhost:8025
#     FIRST_NAME / LAST_NAME / EMAIL / PHONE / PASSWORD
#     IDENTITY_LOG   a file identity's output goes to: codes are read from it if Mailpit has none
# ─────────────────────────────────────────────────────────────────────────────────────────────
set -uo pipefail

API="${API_URL:-http://localhost:8000}"
MAILPIT="${MAILPIT_URL-http://localhost:8025}"
IDENTITY_LOG="${IDENTITY_LOG:-}"

FIRST_NAME="${FIRST_NAME:-Lee}"
LAST_NAME="${LAST_NAME:-Owonikoko}"
EMAIL="${EMAIL:-techillionaire@gmail.com}"
PHONE="${PHONE:-+2349031106037}"
PASSWORD="${PASSWORD:-Reclaim2026}"
NEW_PASSWORD="${PASSWORD}x9Z"
# Gmail delivers user+anything@gmail.com to the same inbox: used for the email-change test.
EMAIL_ALT="${EMAIL%@*}+ryhtest@${EMAIL#*@}"

WORK="$(mktemp -d)"
JAR="$WORK/cookies.txt"
BODY_FILE="$WORK/body.json"
trap 'rm -rf "$WORK"' EXIT

TOKEN=""
STATUS=""
BODY=""
CURRENT_PASSWORD="$PASSWORD"
PASSED=0
FAILED=0
FAILURES=()

# ── output ──────────────────────────────────────────────────────────────────────────────────
if [ -t 1 ]; then B=$'\e[1m'; G=$'\e[32m'; R=$'\e[31m'; Y=$'\e[33m'; D=$'\e[2m'; N=$'\e[0m'
else B=""; G=""; R=""; Y=""; D=""; N=""; fi

section() { printf '\n%s━━ %s ━━%s\n' "$B" "$1" "$N"; }
info() { printf '   %s%s%s\n' "$D" "$1" "$N"; }
warn() { printf '   %s⚠ %s%s\n' "$Y" "$1" "$N"; }

# ── JSON (read with node, which every developer here has) ───────────────────────────────────
# json '.user.firstName'  → prints that field of the last response (empty if missing)
json() {
  printf '%s' "$BODY" | node -e '
    let s = ""; process.stdin.on("data", (c) => (s += c)).on("end", () => {
      let v; try { v = JSON.parse(s); } catch { return; }
      for (const k of process.argv[1].split(".").filter(Boolean)) v = v == null ? v : v[k];
      if (v !== undefined && v !== null) process.stdout.write(typeof v === "object" ? JSON.stringify(v) : String(v));
    });' "$1"
}

# ── requests ────────────────────────────────────────────────────────────────────────────────
# call METHOD PATH [JSON]   (uses $TOKEN if set, and the cookie jar for the refresh cookie)
call() {
  local method="$1" path="$2" data="${3:-}"
  local args=(-sS -X "$method" "$API$path" -b "$JAR" -c "$JAR" -o "$BODY_FILE" -w '%{http_code}')
  local shown="curl -X $method \"\$API$path\""
  if [ -n "$TOKEN" ]; then
    args+=(-H "Authorization: Bearer $TOKEN")
    shown+=' -H "Authorization: Bearer $TOKEN"'
  fi
  if [ -n "$data" ]; then
    args+=(-H 'Content-Type: application/json' --data "$data")
    shown+=" -H 'Content-Type: application/json' -d '$data'"
  fi
  [[ "$path" == /v1/auth/* ]] && shown+=' -b cookies.txt -c cookies.txt'
  printf '   %s$ %s%s\n' "$D" "$shown" "$N"
  STATUS="$(curl "${args[@]}" -D "$WORK/headers" 2>"$WORK/curl.err")" || STATUS="000"
  BODY="$(cat "$BODY_FILE" 2>/dev/null || true)"
  # Kong's per-minute limit on sign-in endpoints (its 429s have no "code"): wait, then retry once.
  if [ "$STATUS" = "429" ] && [ -z "$(json code)" ]; then
    local wait
    wait="$(grep -i '^retry-after:' "$WORK/headers" | tr -dc '0-9')"
    warn "Kong rate limit reached: waiting ${wait:-60}s, then retrying"
    sleep "${wait:-60}"
    STATUS="$(curl "${args[@]}" 2>/dev/null)" || STATUS="000"
    BODY="$(cat "$BODY_FILE" 2>/dev/null || true)"
  fi
}

# upload PATH FILE  (multipart, field "photo")
upload() {
  printf '   %s$ curl -X PUT "$API%s" -H "Authorization: Bearer $TOKEN" -F "photo=@%s"%s\n' "$D" "$1" "$(basename "$2")" "$N"
  # Git Bash: curl is a Windows program and doesn't understand /tmp/... inside "photo=@…",
  # so pass the Windows form of the path (cygpath exists only on Windows; elsewhere keep it).
  local file
  file="$(cygpath -m "$2" 2>/dev/null || printf '%s' "$2")"
  STATUS="$(curl -sS -X PUT "$API$1" -H "Authorization: Bearer $TOKEN" -F "photo=@$file;type=image/png" \
    -o "$BODY_FILE" -w '%{http_code}' 2>"$WORK/curl.err")" || STATUS="000"
  BODY="$(cat "$BODY_FILE" 2>/dev/null || true)"
}

# check "what" EXPECTED_STATUS [field=value ...]
check() {
  local what="$1" expected="$2"; shift 2
  local ok=1 detail=""
  [ "$STATUS" = "$expected" ] || { ok=0; detail="status $STATUS, expected $expected"; }
  for pair in "$@"; do
    local key="${pair%%=*}" want="${pair#*=}" got
    got="$(json "$key")"
    [ "$got" = "$want" ] || { ok=0; detail+="${detail:+; }$key is '$got', expected '$want'"; }
  done
  if [ "$ok" = 1 ]; then
    PASSED=$((PASSED + 1)); printf '   %s✔ %s%s\n' "$G" "$what" "$N"
  else
    FAILED=$((FAILED + 1)); FAILURES+=("$what ($detail)")
    printf '   %s✘ %s — %s%s\n' "$R" "$what" "$detail" "$N"
    [ -n "$BODY" ] && printf '     %s%s%s\n' "$D" "${BODY:0:400}" "$N"
    [ "$STATUS" = "000" ] && printf '     %scurl: %s%s\n' "$D" "$(cat "$WORK/curl.err" 2>/dev/null)" "$N"
  fi
  [ "$ok" = 1 ]
}

# ── codes and links (Mailpit locally; otherwise you paste them) ─────────────────────────────
mail_latest_id() { # newest message ID sent to $1
  [ -n "$MAILPIT" ] || return 0
  curl -sS "$MAILPIT/api/v1/search?limit=1&query=$(node -p 'encodeURIComponent(`to:"${process.argv[1]}"`)' "$1")" 2>/dev/null |
    node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{try{process.stdout.write(JSON.parse(s).messages?.[0]?.ID??"")}catch{}})'
}

# wait_mail TO PREVIOUS_ID → prints the plain text of the first new email to TO (waits 20 s)
wait_mail() {
  [ -n "$MAILPIT" ] || return 0
  local id
  for _ in $(seq 1 40); do
    id="$(mail_latest_id "$1")"
    if [ -n "$id" ] && [ "$id" != "$2" ]; then
      curl -sS "$MAILPIT/api/v1/message/$id" 2>/dev/null |
        node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{try{process.stdout.write(JSON.parse(s).Text??"")}catch{}})'
      return 0
    fi
    sleep 0.5
  done
}

# from_log KEY → newest value of devPreview.KEY in $IDENTITY_LOG (registrationCode, link, …)
from_log() {
  [ -n "$IDENTITY_LOG" ] && [ -f "$IDENTITY_LOG" ] || return 0
  grep -o "\"$1\":\"[^\"]*\"" "$IDENTITY_LOG" | tail -1 | sed -E "s/\"$1\":\"([^\"]*)\"/\1/"
}

ask() { local answer; read -r -p "   → $1: " answer; printf '%s' "$answer"; }

# get_code TO PREVIOUS_MAIL_ID LOG_KEY "where to find it"
get_code() {
  local text code
  text="$(wait_mail "$1" "$2")"
  code="$(printf '%s' "$text" | grep -oE '\b[0-9]{6}\b' | head -1)"
  [ -n "$code" ] || code="$(from_log "$3")"
  [ -n "$code" ] && { info "code: $code"; printf '%s' "$code" >"$WORK/value"; return; }
  ask "Paste the 6-digit code ($4)" >"$WORK/value"
}

# get_link_token TO PREVIOUS_MAIL_ID "where to find it"
get_link_token() {
  local text token
  text="$(wait_mail "$1" "$2")"
  token="$(printf '%s' "$text" | grep -oE 'token=[A-Za-z0-9_-]+' | head -1 | cut -d= -f2)"
  [ -n "$token" ] || token="$(from_log link | grep -oE 'token=[A-Za-z0-9_-]+' | cut -d= -f2)"
  [ -n "$token" ] && { info "link token: ${token:0:12}…"; printf '%s' "$token" >"$WORK/value"; return; }
  ask "Paste the token=… part of the link ($3)" >"$WORK/value"
}
value() { cat "$WORK/value"; }

# ─────────────────────────────────────────────────────────────────────────────────────────────
printf '%sRYH end-to-end test%s  →  %s\n' "$B" "$N" "$API"
info "member: $FIRST_NAME $LAST_NAME <$EMAIL>, $PHONE"
if [ -n "$MAILPIT" ] && curl -sS -o /dev/null "$MAILPIT/api/v1/info" 2>/dev/null; then
  info "codes and links: read from Mailpit ($MAILPIT)"
else
  MAILPIT=""
  info "codes and links: you'll be asked to paste them (identity's logs show them)"
fi

# ── 0. Is everything up? ────────────────────────────────────────────────────────────────────
section "0. Health"
call GET /health
check "Kong gateway is up" 200 status=ok
call GET /.well-known/jwks.json
check "identity answers through Kong (public keys)" 200

# ── 1. Sign up: details → 6-digit code (email + SMS) → password ────────────────────────────
section "1. Sign up with email, phone and password"
before="$(mail_latest_id "$EMAIL")"
call POST /v1/auth/register "{\"fullName\":\"$FIRST_NAME $LAST_NAME\",\"email\":\"$EMAIL\",\"phone\":\"$PHONE\"}"
if [ "$STATUS" = "409" ]; then
  warn "This email already has an account ($(json code)): skipping sign-up, using log-in"
else
  check "Step 1: details accepted, code sent" 201
  REG_ID="$(json registrationId)"
  get_code "$EMAIL" "$before" registrationCode "email in Mailpit, or the identity terminal"
  CODE="$(value)"

  WRONG="$([ "$CODE" = "000000" ] && echo 111111 || echo 000000)"
  call POST /v1/auth/register/verify "{\"registrationId\":\"$REG_ID\",\"code\":\"$WRONG\"}"
  check "Step 2: a wrong code is refused (4 tries left)" 400 code=code_invalid attemptsRemaining=4

  call POST /v1/auth/register/verify "{\"registrationId\":\"$REG_ID\",\"code\":\"$CODE\"}"
  check "Step 2: the right code verifies email and phone" 200
  REG_TOKEN="$(json registrationToken)"

  call POST /v1/auth/register/complete "{\"registrationToken\":\"$REG_TOKEN\",\"password\":\"$PASSWORD\",\"rememberMe\":true}"
  check "Step 3: password set, account created, signed in" 201 user.email="$EMAIL"
  TOKEN="$(json accessToken)"
fi

# ── 2. Log in with a password ───────────────────────────────────────────────────────────────
section "2. Log in with email and password"
TOKEN=""
call POST /v1/auth/login "{\"email\":\"$EMAIL\",\"password\":\"WrongPassword1\"}"
check "A wrong password is refused" 401 code=invalid_password
call POST /v1/auth/login "{\"email\":\"$EMAIL\",\"password\":\"$CURRENT_PASSWORD\",\"rememberMe\":true}"
check "The right password signs in" 200 user.email="$EMAIL"
TOKEN="$(json accessToken)"
call GET /v1/account/me
check "GET /v1/account/me: the signed-in member" 200 email="$EMAIL" emailVerified=true

# ── 3. Stay signed in, then log out ─────────────────────────────────────────────────────────
section "3. Refresh and log out"
call POST /v1/auth/refresh
check "Refresh: new access token from the cookie (cookie rotated)" 200
TOKEN="$(json accessToken)"
call POST /v1/auth/logout
check "Log out: session ended, cookie cleared" 204
call POST /v1/auth/refresh
check "Refresh after log-out is refused" 401 code=session_expired
TOKEN=""

# ── 4. Passwordless: sign-in link ───────────────────────────────────────────────────────────
section "4. Sign in with an emailed link (passwordless)"
before="$(mail_latest_id "$EMAIL")"
call POST /v1/auth/magic-link "{\"email\":\"$EMAIL\",\"rememberMe\":true}"
if [ "$STATUS" = "429" ]; then
  warn "A link was sent less than 45 seconds ago; wait a minute and run again to test this part"
else
  check "Link requested" 202
  get_link_token "$EMAIL" "$before" "the email in Mailpit, or the identity terminal"
  call POST /v1/auth/magic-link/verify "{\"token\":\"$(value)\"}"
  check "The link signs in" 200 user.email="$EMAIL"
  TOKEN="$(json accessToken)"
  call POST /v1/auth/magic-link/verify "{\"token\":\"$(value)\"}"
  check "The same link can't be used twice" 400
fi

# ── 5. Forgot password ──────────────────────────────────────────────────────────────────────
section "5. Forgot password → reset link → new password"
before="$(mail_latest_id "$EMAIL")"
call POST /v1/auth/password/forgot "{\"email\":\"$EMAIL\"}"
check "Reset link requested (same answer whether or not the account exists)" 202
get_link_token "$EMAIL" "$before" "the email in Mailpit, or the identity terminal"
RESET_TOKEN="$(value)"
call POST /v1/auth/password/reset/check "{\"token\":\"$RESET_TOKEN\"}"
check "The reset link is valid" 200 email="$EMAIL"
call POST /v1/auth/password/reset "{\"token\":\"$RESET_TOKEN\",\"password\":\"$NEW_PASSWORD\"}"
check "New password saved, every device signed out" 200 passwordUpdated=true
CURRENT_PASSWORD="$NEW_PASSWORD"
TOKEN=""
call POST /v1/auth/login "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}"
check "The old password no longer works" 401
call POST /v1/auth/login "{\"email\":\"$EMAIL\",\"password\":\"$NEW_PASSWORD\",\"rememberMe\":true}"
check "The new password works" 200
TOKEN="$(json accessToken)"

# ── 6. Profile & settings: Profile tab ──────────────────────────────────────────────────────
section "6. Profile: name, time zone, address, emergency contact, photo"
call PATCH /v1/account/profile "{\"firstName\":\"$FIRST_NAME\",\"lastName\":\"$LAST_NAME\",\"timeZone\":\"Africa/Lagos\",\"address\":{\"line1\":\"12 Admiralty Way\",\"city\":\"Lagos\",\"region\":\"Lagos\",\"postalCode\":\"106104\",\"country\":\"NG\"},\"emergencyContact\":{\"name\":\"Ada Owonikoko\",\"relationship\":\"Sister\",\"phone\":\"+2348098765432\"}}"
check "Details saved" 200 firstName="$FIRST_NAME" lastName="$LAST_NAME" timeZone=Africa/Lagos address.country=NG

PHOTO="$WORK/photo.png"
node -e 'require("fs").writeFileSync(process.argv[1], Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAoElEQVRoge2SQQkAQRDDqqeCzv8zMlbEPcJAIQLS0PD1NNEN2IDqFdmFepfoBmxA9YrsQr1LdAM2oHpFdqHeJboBG1C9IrtQ7xLdgA2oXpFdqHeJbsAGVK/ILtS7RDdgA6pXZBfqXaIbsAHVK7IL9S7RDdiA6hXZhXqX6AZsQPWK7EK9S3QDNqB6RXah3iW6ARtQvSK7UO8S3YANqF7xDw/g9YFLtaIqeAAAAABJRU5ErkJggg==", "base64"))' "$PHOTO"
upload /v1/account/photo "$PHOTO"
check "Photo uploaded (stored as a 512×512 WebP)" 200
info "avatarUrl: $(json avatarUrl)"
call DELETE /v1/account/photo
check "Photo removed" 200
call POST /v1/account/photo/undo
check "Undo brings the photo back" 200
[ -n "$(json avatarUrl)" ] || warn "avatarUrl is empty after undo"

# ── 7. Notifications tab ────────────────────────────────────────────────────────────────────
section "7. Notification preferences"
call GET /v1/account/notification-preferences
check "Defaults from the design" 200 channels.visitReminders.sms=true
call PUT /v1/account/notification-preferences '{"channels":{"newsAndOffers":{"email":true,"sms":false,"inApp":true}},"quietHours":{"enabled":false}}'
check "Changes saved" 200 channels.newsAndOffers.email=true quietHours.enabled=false
call PUT /v1/account/notification-preferences '{"channels":{"paymentsAndReceipts":{"email":false,"sms":false,"inApp":true}}}'
check "Email can't be switched off for a required row" 400 code=validation_failed
call DELETE /v1/account/notification-preferences
check "Reset to default" 200 isDefault=true

# ── 8. Change email (code to the new address) ───────────────────────────────────────────────
section "8. Change email: $EMAIL → $EMAIL_ALT → back"
before="$(mail_latest_id "$EMAIL_ALT")"
call POST /v1/account/email/change "{\"email\":\"$EMAIL_ALT\"}"
check "Code sent to the new email" 202
get_code "$EMAIL_ALT" "$before" contactChangeCode "email to $EMAIL_ALT, or the identity terminal"
call POST /v1/account/email/verify "{\"code\":\"$(value)\"}"
check "Email changed (the old address is told)" 200 email="$EMAIL_ALT"
before="$(mail_latest_id "$EMAIL")"
call POST /v1/account/email/change "{\"email\":\"$EMAIL\"}"
check "Changing back: code sent" 202
get_code "$EMAIL" "$before" contactChangeCode "email to $EMAIL, or the identity terminal"
call POST /v1/account/email/verify "{\"code\":\"$(value)\"}"
check "Email changed back" 200 email="$EMAIL"

# ── 9. Change phone (code by SMS: you paste it) ─────────────────────────────────────────────
section "9. Change mobile number"
answer="$(ask "Test the phone change? The code comes by SMS (comms terminal locally) [y/N]")"
if [[ "$answer" =~ ^[Yy] ]]; then
  NEW_PHONE="$(ask "New number with country code, e.g. +2348011112222")"
  call POST /v1/account/phone/change "{\"phone\":\"$NEW_PHONE\"}"
  check "Code texted to the new number" 202
  call POST /v1/account/phone/verify "{\"code\":\"$(ask "Paste the 6-digit code")\"}"
  check "Mobile number changed" 200 phoneVerified=true
else
  info "skipped"
fi

# ── 10. Security tab: change password ───────────────────────────────────────────────────────
section "10. Change password (and back to the original)"
call POST /v1/account/password "{\"currentPassword\":\"WrongPassword1\",\"newPassword\":\"$PASSWORD\"}"
check "A wrong current password is refused" 400 code=current_password_invalid
call POST /v1/account/password "{\"currentPassword\":\"$CURRENT_PASSWORD\",\"newPassword\":\"$PASSWORD\"}"
check "Password changed; this device stays signed in" 200 passwordUpdated=true
CURRENT_PASSWORD="$PASSWORD"
call GET /v1/account/me
check "Still signed in after the change" 200 hasPassword=true

# ── 11. The bell (comms) ────────────────────────────────────────────────────────────────────
section "11. In-app notifications (comms)"
call GET '/v1/notifications?limit=5'
if [ "$STATUS" = "502" ] || [ "$STATUS" = "503" ]; then
  warn "comms isn't running here (Kong answered $STATUS): skipped"
else
  check "The bell list" 200
  info "unread: $(json unreadCount)"
  FIRST_ID="$(json notifications.0.id)"
  if [ -n "$FIRST_ID" ]; then
    call POST "/v1/notifications/$FIRST_ID/read"
    check "Mark one as read" 200
  fi
  call POST /v1/notifications/read-all
  check "Mark all read" 200 unreadCount=0
fi

# ── 12. Videos ──────────────────────────────────────────────────────────────────────────────
section "12. Video catalog"
call GET /v1/videos
if [ "$STATUS" = "502" ] || [ "$STATUS" = "503" ]; then
  warn "video isn't running here (Kong answered $STATUS): skipped"
else
  check "The catalog (free / owned / locked)" 200
  call GET /v1/videos/no-such-video
  check "Unknown video" 404 code=video_not_found
fi

# ── 13. Done ────────────────────────────────────────────────────────────────────────────────
section "13. Log out"
call POST /v1/auth/logout
check "Logged out" 204

printf '\n%s%d passed%s, %s%d failed%s\n' "$G" "$PASSED" "$N" "$([ "$FAILED" = 0 ] && echo "$G" || echo "$R")" "$FAILED" "$N"
for failure in "${FAILURES[@]}"; do printf '  %s✘ %s%s\n' "$R" "$failure" "$N"; done
info "Emails: $MAILPIT  ·  password is back to the one you started with"
[ "$FAILED" = 0 ]
