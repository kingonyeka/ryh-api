#!/usr/bin/env bash
# Shared helpers for the end-to-end scripts in scripts/e2e/. Each flow script sources this file.
# Requests go through the Kong gateway with curl; JSON is read with node. Works in Git Bash,
# macOS and Linux. Settings come from environment variables (see README.md in this folder).

set -uo pipefail

# ── settings ────────────────────────────────────────────────────────────────────────────────
API="${API_URL:-http://localhost:8000}"
MAILPIT="${MAILPIT_URL-http://localhost:8025}"
IDENTITY_DIRECT="${IDENTITY_DIRECT_URL-http://localhost:3001}"
IDENTITY_LOG="${IDENTITY_LOG:-}"
TRUSTED_ORIGIN="${TRUSTED_ORIGIN:-http://localhost:3000}"
# 1 = never ask a question (steps that need a pasted code are skipped)
NO_PROMPTS="${NO_PROMPTS:-0}"

FIRST_NAME="${FIRST_NAME:-Lee}"
LAST_NAME="${LAST_NAME:-Owonikoko}"
EMAIL="${EMAIL:-techillionaire@gmail.com}"
PHONE="${PHONE:-+2349031106037}"
PASSWORD="${PASSWORD:-Reclaim2026}"

# ── state ───────────────────────────────────────────────────────────────────────────────────
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
JAR="$WORK/cookies-laptop.txt" # the refresh cookie, like a browser's; switch with use_jar
TOKEN=""
STATUS=""
BODY=""
EXTRA_HEADERS=()
PASSED=0
FAILED=0
SKIPPED=0
FAILURES=()

# ── output ──────────────────────────────────────────────────────────────────────────────────
if [ -t 1 ]; then
  B=$'\e[1m' G=$'\e[32m' R=$'\e[31m' Y=$'\e[33m' D=$'\e[2m' N=$'\e[0m'
else
  B="" G="" R="" Y="" D="" N=""
fi
title() { printf '\n%s%s%s  %s→ %s%s\n' "$B" "$1" "$N" "$D" "$API" "$N"; }
section() { printf '\n%s━━ %s ━━%s\n' "$B" "$1" "$N"; }
info() { printf '   %s%s%s\n' "$D" "$1" "$N"; }
warn() { printf '   %s⚠ %s%s\n' "$Y" "$1" "$N"; }
skip() { SKIPPED=$((SKIPPED + 1)); printf '   %s↷ skipped: %s%s\n' "$Y" "$1" "$N"; }

# ── JSON ────────────────────────────────────────────────────────────────────────────────────
# json '.user.email' (or 'user.email', 'items.0.id') → that field of the last response
json() {
  printf '%s' "$BODY" | node -e '
    let s = ""; process.stdin.on("data", (c) => (s += c)).on("end", () => {
      let v; try { v = JSON.parse(s); } catch { return; }
      for (const k of process.argv[1].split(".").filter(Boolean)) v = v == null ? v : v[k];
      if (v !== undefined && v !== null) process.stdout.write(typeof v === "object" ? JSON.stringify(v) : String(v));
    });' "$1"
}
# header 'x-request-id' → that header of the last response (case-insensitive)
header() {
  grep -i "^$1:" "$WORK/headers" 2>/dev/null | tail -1 | cut -d: -f2- | tr -d '\r' | sed 's/^ *//'
}

# ── requests ────────────────────────────────────────────────────────────────────────────────
_send() { # METHOD URL [JSON]; prints the equivalent curl command first
  local method="$1" url="$2" data="${3:-}"
  local args=(-sS -X "$method" "$url" -b "$JAR" -c "$JAR" -o "$WORK/body" -D "$WORK/headers" -w '%{http_code}')
  local shown="curl -X $method \"${url/#$API/\$API}\""
  if [ -n "$TOKEN" ]; then
    args+=(-H "Authorization: Bearer $TOKEN")
    shown+=' -H "Authorization: Bearer $TOKEN"'
  fi
  for h in "${EXTRA_HEADERS[@]+"${EXTRA_HEADERS[@]}"}"; do
    args+=(-H "$h")
    shown+=" -H '$h'"
  done
  if [ -n "$data" ]; then
    args+=(-H 'Content-Type: application/json' --data "$data")
    shown+=" -H 'Content-Type: application/json' -d '$data'"
  fi
  [[ "$url" == */v1/auth/* ]] && shown+=' -b cookies.txt -c cookies.txt'
  printf '   %s$ %s%s\n' "$D" "$shown" "$N"
  : >"$WORK/headers"
  STATUS="$(curl "${args[@]}" 2>"$WORK/curl.err")" || STATUS="000"
  BODY="$(cat "$WORK/body" 2>/dev/null || true)"
}

# call METHOD PATH [JSON]: through Kong. Waits and retries once when Kong's per-minute limit
# answers 429 (its 429s have no "code"), so long runs don't fail on rate limits.
call() {
  _send "$1" "$API$2" "${3:-}"
  if [ "$STATUS" = "429" ] && [ -z "$(json code)" ]; then
    local wait
    wait="$(header retry-after | tr -dc '0-9')"
    warn "Kong rate limit (20 a minute on sign-in endpoints): waiting ${wait:-60}s"
    sleep "${wait:-60}"
    _send "$1" "$API$2" "${3:-}"
  fi
}

# call_waiting METHOD PATH [JSON]: like call, but also waits out "resend_too_soon".
call_waiting() {
  call "$@"
  if [ "$STATUS" = "429" ] && [ "$(json code)" = "resend_too_soon" ]; then
    local wait
    wait="$(json retryAfterSeconds)"
    info "a code or link was sent moments ago: waiting ${wait:-45}s"
    sleep "$((${wait:-45} + 1))"
    call "$@"
  fi
}

# upload PATH FILE [content-type]: multipart, field "photo"
upload() {
  local file
  # Git Bash: curl is a Windows program and doesn't understand /tmp/... inside "photo=@…".
  file="$(cygpath -m "$2" 2>/dev/null || printf '%s' "$2")"
  printf '   %s$ curl -X PUT "$API%s" -H "Authorization: Bearer $TOKEN" -F "photo=@%s"%s\n' \
    "$D" "$1" "$(basename "$2")" "$N"
  : >"$WORK/headers"
  STATUS="$(curl -sS -X PUT "$API$1" -H "Authorization: Bearer $TOKEN" \
    -F "photo=@$file;type=${3:-image/png}" -o "$WORK/body" -D "$WORK/headers" \
    -w '%{http_code}' 2>"$WORK/curl.err")" || STATUS="000"
  BODY="$(cat "$WORK/body" 2>/dev/null || true)"
}

# download PATH FILE: GET through Kong into FILE (e.g. a PDF); sets STATUS. Uses TOKEN and
# EXTRA_HEADERS like call.
download() {
  local args=(-sS "$API$1" -o "$2" -D "$WORK/headers" -w '%{http_code}')
  [ -n "$TOKEN" ] && args+=(-H "Authorization: Bearer $TOKEN")
  for h in "${EXTRA_HEADERS[@]+"${EXTRA_HEADERS[@]}"}"; do args+=(-H "$h"); done
  printf '   %s$ curl "$API%s" -o %s%s\n' "$D" "$1" "$(basename "$2")" "$N"
  : >"$WORK/headers"
  STATUS="$(curl "${args[@]}" 2>"$WORK/curl.err")" || STATUS="000"
  BODY=""
}

# use_jar NAME: switch to another "browser" (cookie jar), e.g. a second device
use_jar() { JAR="$WORK/cookies-$1.txt"; }

# ── checks ──────────────────────────────────────────────────────────────────────────────────
# check "what" EXPECTED_STATUS [field=value ...]   (field~=regex also works)
check() {
  local what="$1" expected="$2"
  shift 2
  local ok=1 detail=""
  [ "$STATUS" = "$expected" ] || { ok=0; detail="status $STATUS, expected $expected"; }
  for pair in "$@"; do
    local key got
    if [[ "$pair" == *"~="* ]]; then
      key="${pair%%~=*}"
      got="$(json "$key")"
      [[ "$got" =~ ${pair#*~=} ]] || { ok=0; detail+="${detail:+; }$key is '$got', expected to match ${pair#*~=}"; }
    else
      key="${pair%%=*}"
      got="$(json "$key")"
      [ "$got" = "${pair#*=}" ] || { ok=0; detail+="${detail:+; }$key is '$got', expected '${pair#*=}'"; }
    fi
  done
  _record "$ok" "$what" "$detail"
}

# assert "what" CONDITION_EXIT_CODE "detail if it failed"   e.g. assert "has id" "$([ -n "$x" ]; echo $?)" "…"
assert() { _record "$([ "$2" = 0 ] && echo 1 || echo 0)" "$1" "${3:-}"; }

_record() {
  if [ "$1" = 1 ]; then
    PASSED=$((PASSED + 1))
    printf '   %s✔ %s%s\n' "$G" "$2" "$N"
  else
    FAILED=$((FAILED + 1))
    FAILURES+=("$2${3:+ ($3)}")
    printf '   %s✘ %s%s%s\n' "$R" "$2" "${3:+ — $3}" "$N"
    [ -n "$BODY" ] && printf '     %s%s%s\n' "$D" "${BODY:0:400}" "$N"
    [ "$STATUS" = "000" ] && printf '     %scurl: %s%s\n' "$D" "$(cat "$WORK/curl.err" 2>/dev/null)" "$N"
  fi
}

# finish: prints the summary; exit code 0 only if nothing failed. Also adds the counts to
# $E2E_RESULTS (used by run-all.sh).
finish() {
  printf '\n%s%d passed%s, %s%d failed%s' "$G" "$PASSED" "$N" \
    "$([ "$FAILED" = 0 ] && echo "$G" || echo "$R")" "$FAILED" "$N"
  [ "$SKIPPED" -gt 0 ] && printf ', %s%d skipped%s' "$Y" "$SKIPPED" "$N"
  printf '\n'
  for failure in "${FAILURES[@]+"${FAILURES[@]}"}"; do printf '  %s✘ %s%s\n' "$R" "$failure" "$N"; done
  [ -n "${E2E_RESULTS:-}" ] && printf '%s %d %d %d\n' "$(basename "$0")" "$PASSED" "$FAILED" "$SKIPPED" >>"$E2E_RESULTS"
  [ "$FAILED" = 0 ]
}

# ── codes and links: Mailpit locally, else the identity log file, else you paste them ───────
mailpit_ready() { [ -n "$MAILPIT" ] && curl -sS -o /dev/null "$MAILPIT/api/v1/info" 2>/dev/null; }
mailpit_ready || MAILPIT=""

mail_latest_id() { # newest message ID sent to $1
  [ -n "$MAILPIT" ] || return 0
  curl -sS "$MAILPIT/api/v1/search?limit=1&query=$(node -p 'encodeURIComponent(`to:"${process.argv[1]}"`)' "$1")" 2>/dev/null |
    node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{try{process.stdout.write(JSON.parse(s).messages?.[0]?.ID??"")}catch{}})'
}

# wait_mail TO PREVIOUS_ID [SUBJECT_REGEX] → "subject<TAB>text" of the newest new email (waits 20 s)
wait_mail() {
  [ -n "$MAILPIT" ] || return 0
  local id
  for _ in $(seq 1 40); do
    id="$(mail_latest_id "$1")"
    if [ -n "$id" ] && [ "$id" != "$2" ]; then
      curl -sS "$MAILPIT/api/v1/message/$id" 2>/dev/null |
        node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{try{const m=JSON.parse(s);process.stdout.write(`${m.Subject}\t${m.Text}`)}catch{}})'
      return 0
    fi
    sleep 0.5
  done
}

from_log() { # newest devPreview value for KEY in $IDENTITY_LOG
  [ -n "$IDENTITY_LOG" ] && [ -f "$IDENTITY_LOG" ] || return 0
  grep -o "\"$1\":\"[^\"]*\"" "$IDENTITY_LOG" | tail -1 | sed -E "s/\"$1\":\"([^\"]*)\"/\1/"
}

ask() {
  if [ "$NO_PROMPTS" = 1 ]; then return 0; fi
  local answer
  read -r -p "   → $1: " answer
  printf '%s' "$answer"
}

# get_code TO PREVIOUS_MAIL_ID LOG_KEY "where to find it" → prints the 6-digit code
get_code() {
  local code
  code="$(wait_mail "$1" "$2" | cut -f2- | grep -oE '\b[0-9]{6}\b' | head -1)"
  [ -n "$code" ] || code="$(from_log "$3")"
  [ -n "$code" ] || code="$(ask "Paste the 6-digit code ($4)")"
  printf '%s' "$code"
}

# get_link_token TO PREVIOUS_MAIL_ID "where to find it" → prints the token from the emailed link
get_link_token() {
  local token
  token="$(wait_mail "$1" "$2" | grep -oE 'token=[A-Za-z0-9_-]+' | head -1 | cut -d= -f2)"
  [ -n "$token" ] || token="$(from_log link | grep -oE 'token=[A-Za-z0-9_-]+' | cut -d= -f2)"
  [ -n "$token" ] || token="$(ask "Paste the token=… part of the link ($3)" | sed 's/.*token=//')"
  printf '%s' "$token"
}

# expect_mail "what" TO PREVIOUS_MAIL_ID SUBJECT_REGEX: checks comms sent that email (Mailpit only)
expect_mail() {
  if [ -z "$MAILPIT" ]; then skip "$1 (needs Mailpit)"; return; fi
  local mail subject
  mail="$(wait_mail "$2" "$3")"
  subject="$(printf '%s' "$mail" | cut -f1)"
  if [[ "$subject" =~ $4 ]]; then
    PASSED=$((PASSED + 1)); printf '   %s✔ %s%s  %s(“%s”)%s\n' "$G" "$1" "$N" "$D" "$subject" "$N"
  else
    BODY=""; _record 0 "$1" "no email matching /$4/ to $2 within 20 s (got '${subject:-nothing}')"
  fi
}

# find_mail TO PREVIOUS_MAIL_ID SUBJECT_REGEX → the ID of the newest new email to TO with that
# subject (waits up to 20 s; empty if none). Every new email is checked, not just the newest.
find_mail() {
  [ -n "$MAILPIT" ] || return 0
  local found=""
  for _ in $(seq 1 40); do
    found="$(curl -sS "$MAILPIT/api/v1/search?limit=20&query=$(node -p 'encodeURIComponent(`to:"${process.argv[1]}"`)' "$1")" 2>/dev/null |
      node -e '
        const [before, subjectRe] = process.argv.slice(1);
        let s = ""; process.stdin.on("data", (c) => (s += c)).on("end", () => {
          let list = []; try { list = JSON.parse(s).messages ?? []; } catch {}
          for (const m of list) { // newest first
            if (m.ID === before) break;
            if (new RegExp(subjectRe).test(m.Subject)) { process.stdout.write(m.ID); return; }
          }
        });' "$2" "$3")"
    [ -n "$found" ] && break
    sleep 0.5
  done
  printf '%s' "$found"
}

# mail_parts ID → "subject<TAB>attachments<TAB>text"
mail_parts() {
  curl -sS "$MAILPIT/api/v1/message/$1" |
    node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{const m=JSON.parse(s);process.stdout.write([m.Subject,(m.Attachments??[]).map(a=>`${a.FileName} (${a.ContentType}, ${a.Size} bytes)`).join(", "),m.Text].join("\t"))})'
}

# expect_mail_matching "what" TO PREVIOUS_MAIL_ID SUBJECT_REGEX [BODY_REGEX] [ATTACHMENT_REGEX]:
# checks comms sent that email (Mailpit only; skipped on staging). Sets MAIL_TEXT to its text.
expect_mail_matching() {
  MAIL_TEXT=""
  if [ -z "$MAILPIT" ]; then skip "$1 (needs Mailpit)"; return; fi
  local found
  found="$(find_mail "$2" "$3" "$4")"
  if [ -z "$found" ]; then
    BODY=""
    _record 0 "$1" "no new email to $2 with a subject matching /$4/ within 20 s"
    return
  fi
  local mail subject text files
  mail="$(mail_parts "$found")"
  subject="$(printf '%s' "$mail" | cut -f1)"
  files="$(printf '%s' "$mail" | cut -f2)"
  text="$(printf '%s' "$mail" | cut -f3-)"
  MAIL_TEXT="$text"
  if [ -n "${5:-}" ] && ! [[ "$text" =~ $5 ]]; then
    BODY=""; _record 0 "$1" "“$subject” doesn't say /$5/"; return
  fi
  if [ -n "${6:-}" ] && ! [[ "$files" =~ $6 ]]; then
    BODY=""; _record 0 "$1" "“$subject” has no attachment matching /$6/ (has: ${files:-none})"; return
  fi
  PASSED=$((PASSED + 1))
  printf '   %s✔ %s%s  %s(“%s”%s)%s\n' "$G" "$1" "$N" "$D" "$subject" "${files:+ + $files}" "$N"
}

# ── staff (local only) ──────────────────────────────────────────────────────────────────────
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# totp SECRET → the authenticator code, like Google Authenticator would show
totp() {
  node -e '
    const [secret, offset = "0"] = process.argv.slice(1);
    const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; let bits = 0, val = 0; const out = [];
    for (const c of secret) { val = (val << 5) | A.indexOf(c); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
    const step = Math.floor(Date.now() / 30000) + Number(offset); const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(step));
    const h = require("crypto").createHmac("sha1", Buffer.from(out)).update(buf).digest(); const o = h[h.length - 1] & 15;
    process.stdout.write(String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0"));' "$1" "${2:-0}"
}

# staff_sign_in: a throwaway super admin (staff:create → password → 2FA); sets STAFF_TOKEN.
# Returns 1 on staging (staff:create only reaches your local database).
staff_sign_in() {
  [[ "$API" == *localhost* ]] || return 1
  local email invite saved_token="$TOKEN" saved=("${EXTRA_HEADERS[@]+"${EXTRA_HEADERS[@]}"}")
  email="$(unique_email e2e-admin)"
  invite="$(cd "$ROOT" && pnpm --silent --filter @ryh/identity staff:create --email "$email" \
    --name "E2E Admin" 2>/dev/null | grep -oE 'token=[A-Za-z0-9_-]+' | head -1 | cut -d= -f2)"
  [ -n "$invite" ] || return 1
  EXTRA_HEADERS=("Origin: $TRUSTED_ORIGIN")
  TOKEN=""
  call POST /v1/staff/auth/invite/accept "{\"token\":\"$invite\",\"password\":\"Admin2026Pass\"}"
  local mfa secret
  mfa="$(json mfaToken)"
  call POST /v1/staff/auth/mfa/setup "{\"mfaToken\":\"$mfa\"}"
  secret="$(json secret)"
  call POST /v1/staff/auth/mfa/setup/confirm "{\"mfaToken\":\"$mfa\",\"code\":\"$(totp "$secret")\"}"
  STAFF_TOKEN="$(json accessToken)"
  EXTRA_HEADERS=("${saved[@]+"${saved[@]}"}")
  TOKEN="$saved_token"
  [ -n "$STAFF_TOKEN" ]
}

# ── members ─────────────────────────────────────────────────────────────────────────────────
# unique_email PREFIX → techillionaire+PREFIX123@gmail.com (lands in the same inbox / Mailpit)
unique_email() { printf '%s+%s%s%s@%s' "${EMAIL%@*}" "$1" "$(date +%s)" "$RANDOM" "${EMAIL#*@}"; }
unique_phone() { printf '+23490%08d' "$(((RANDOM * 32768 + RANDOM) % 100000000))"; }

# sign_up EMAIL PHONE PASSWORD [FULL_NAME]: the whole 3-step sign-up; sets TOKEN on success
sign_up() {
  local email="$1" phone="$2" password="$3" name="${4:-$FIRST_NAME $LAST_NAME}" before reg_id code
  before="$(mail_latest_id "$email")"
  call POST /v1/auth/register "{\"fullName\":\"$name\",\"email\":\"$email\",\"phone\":\"$phone\"}"
  [ "$STATUS" = 201 ] || return 1
  reg_id="$(json registrationId)"
  code="$(get_code "$email" "$before" registrationCode "email in Mailpit, or the identity terminal")"
  call POST /v1/auth/register/verify "{\"registrationId\":\"$reg_id\",\"code\":\"$code\"}"
  [ "$STATUS" = 200 ] || return 1
  call POST /v1/auth/register/complete "{\"registrationToken\":\"$(json registrationToken)\",\"password\":\"$password\",\"rememberMe\":true}"
  [ "$STATUS" = 201 ] || return 1
  TOKEN="$(json accessToken)"
}

# log_in EMAIL PASSWORD: sets TOKEN on success
log_in() {
  local saved="$TOKEN"
  TOKEN=""
  call POST /v1/auth/login "{\"email\":\"$1\",\"password\":\"$2\",\"rememberMe\":true}"
  if [ "$STATUS" = 200 ]; then TOKEN="$(json accessToken)"; else TOKEN="$saved"; return 1; fi
}

# ensure_member: makes sure Lee's account exists with $PASSWORD and signs in (sets TOKEN).
ensure_member() {
  section "Setup: sign in as $FIRST_NAME $LAST_NAME <$EMAIL>"
  if log_in "$EMAIL" "$PASSWORD"; then
    info "signed in"
    return 0
  fi
  if [ "$(json code)" = "account_not_found" ]; then
    info "no account yet: signing up"
    if sign_up "$EMAIL" "$PHONE" "$PASSWORD"; then info "account created"; return 0; fi
  fi
  _record 0 "Setup: sign in as $EMAIL" "status $STATUS $(json code). If the password changed, run with PASSWORD=…"
  finish
  exit 1
}

# new_member PREFIX: a throwaway account for tests that would harm Lee's (lockout, …).
# Sets M_EMAIL, M_PHONE, M_PASSWORD and TOKEN.
new_member() {
  M_EMAIL="$(unique_email "$1")"
  M_PHONE="$(unique_phone)"
  M_PASSWORD="Throwaway2026"
  info "creating a throwaway account: $M_EMAIL"
  sign_up "$M_EMAIL" "$M_PHONE" "$M_PASSWORD" "Test Member"
}

# A small orange PNG for photo tests.
make_photo() {
  node -e 'require("fs").writeFileSync(process.argv[1], Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAoElEQVRoge2SQQkAQRDDqqeCzv8zMlbEPcJAIQLS0PD1NNEN2IDqFdmFepfoBmxA9YrsQr1LdAM2oHpFdqHeJboBG1C9IrtQ7xLdgA2oXpFdqHeJbsAGVK/ILtS7RDdgA6pXZBfqXaIbsAHVK7IL9S7RDdiA6hXZhXqX6AZsQPWK7EK9S3QDNqB6RXah3iW6ARtQvSK7UO8S3YANqF7xDw/g9YFLtaIqeAAAAABJRU5ErkJggg==", "base64"))' "$1"
}

title "RYH end-to-end · $(basename "$0" .sh)"
if [ -n "$MAILPIT" ]; then info "codes and links: read from Mailpit ($MAILPIT)"
else info "codes and links: from \$IDENTITY_LOG, or you paste them (identity's logs show them)"; fi
