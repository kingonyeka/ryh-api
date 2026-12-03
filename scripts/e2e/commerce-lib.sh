#!/usr/bin/env bash
# Helpers for the commerce scripts (14–18). Sourced after lib.sh.
# Payments use the fake provider (PAYMENT_PROVIDER_USD=fake, PAYMENT_PROVIDER_NGN=fake): its
# test checkout page has Pay and "Card declined" buttons, and no real money moves.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# new_key → a fresh Idempotency-Key (one per click of a Pay button)
new_key() { node -p 'crypto.randomUUID()'; }

# with_key KEY METHOD PATH [JSON]: a call with an Idempotency-Key header
with_key() {
  local key="$1" saved=("${EXTRA_HEADERS[@]+"${EXTRA_HEADERS[@]}"}")
  shift
  EXTRA_HEADERS+=("Idempotency-Key: $key")
  call "$@"
  EXTRA_HEADERS=("${saved[@]+"${saved[@]}"}")
}

# press CHECKOUT_URL pay|fail: presses a button on the test checkout page (303 back to the app)
press() { call POST "/v1/dev/checkout/${1##*/}/$2"; }

# load_products: sets CONSULTATION, VIDEO and PROGRAM to the sample products' IDs
load_products() {
  call GET /v1/products/initial-consultation
  CONSULTATION="$(json id)"
  call GET /v1/products/gut-health-masterclass
  VIDEO="$(json id)"
  call GET /v1/products/12-week-program
  PROGRAM="$(json id)"
  if [ -z "$CONSULTATION" ] || [ -z "$VIDEO" ] || [ -z "$PROGRAM" ]; then
    _record 0 "The sample products exist" \
      "run 'pnpm db:seed' (locally) or set SEED_SAMPLE_PRODUCTS=true (staging)"
    finish
    exit 1
  fi
}

# fake_payments_on: stops the script (as skipped) when real providers are switched on
fake_payments_on() {
  local url="$1"
  if [[ "$url" != */v1/dev/checkout/* ]]; then
    skip "Real Stripe/Paystack checkout ($url): these scripts need PAYMENT_PROVIDER_*=fake"
    finish
    exit 0
  fi
}

# expect_payment_mail "what" PREVIOUS_MAIL_ID SUBJECT_REGEX [BODY_REGEX]: an email comms sent
# to $EMAIL since PREVIOUS_MAIL_ID with that subject (Mailpit only; skipped on staging, where it
# goes to the real inbox). Looks at every new email, so other emails arriving too don't matter.
expect_payment_mail() {
  if [ -z "$MAILPIT" ]; then skip "$1 (needs Mailpit)"; return; fi
  local found=""
  for _ in $(seq 1 40); do
    found="$(curl -sS "$MAILPIT/api/v1/search?limit=20&query=$(node -p 'encodeURIComponent(`to:"${process.argv[1]}"`)' "$EMAIL")" 2>/dev/null |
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
  if [ -z "$found" ]; then
    BODY=""
    _record 0 "$1" "no new email to $EMAIL with a subject matching /$3/ within 20 s"
    return
  fi
  local mail subject text
  mail="$(curl -sS "$MAILPIT/api/v1/message/$found" |
    node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{const m=JSON.parse(s);process.stdout.write(`${m.Subject}\t${m.Text}`)})')"
  subject="$(printf '%s' "$mail" | cut -f1)"
  text="$(printf '%s' "$mail" | cut -f2-)"
  if [ -n "${4:-}" ] && ! [[ "$text" =~ $4 ]]; then
    BODY=""
    _record 0 "$1" "“$subject” doesn't say /$4/"
    return
  fi
  PASSED=$((PASSED + 1))
  printf '   %s✔ %s%s  %s(“%s”)%s\n' "$G" "$1" "$N" "$D" "$subject" "$N"
}

# ── staff (local only) ──────────────────────────────────────────────────────────────────────
# totp SECRET → the authenticator code, like Google Authenticator would show
totp() {
  node -e '
    const [secret] = process.argv.slice(1);
    const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; let bits = 0, val = 0; const out = [];
    for (const c of secret) { val = (val << 5) | A.indexOf(c); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
    const step = Math.floor(Date.now() / 30000); const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(step));
    const h = require("crypto").createHmac("sha1", Buffer.from(out)).update(buf).digest(); const o = h[h.length - 1] & 15;
    process.stdout.write(String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0"));' "$1"
}

# staff_sign_in: a throwaway super admin (staff:create → password → 2FA); sets STAFF_TOKEN.
# Returns 1 on staging (staff:create only reaches your local database).
staff_sign_in() {
  [[ "$API" == *localhost* ]] || return 1
  local email invite saved_token="$TOKEN" saved=("${EXTRA_HEADERS[@]+"${EXTRA_HEADERS[@]}"}")
  email="$(unique_email commerce-admin)"
  invite="$(cd "$ROOT" && pnpm --silent --filter @ryh/identity staff:create --email "$email" \
    --name "E2E Commerce Admin" 2>/dev/null | grep -oE 'token=[A-Za-z0-9_-]+' | head -1 | cut -d= -f2)"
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
