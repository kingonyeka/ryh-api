#!/usr/bin/env bash
# Helpers for the commerce scripts (14–18). Sourced after lib.sh.
# Payments use the fake provider (PAYMENT_PROVIDER_USD=fake, PAYMENT_PROVIDER_NGN=fake): its
# test checkout page has Pay and "Card declined" buttons, and no real money moves.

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

# load_products: sets CONSULTATION (Fit Consultation), VIDEO (Metabolism Masterclass) and PROGRAM
# (12-Week Metabolic Reset) to the sample products' IDs
load_products() {
  call GET /v1/products/fit-consultation
  CONSULTATION="$(json id)"
  call GET /v1/products/metabolism-masterclass
  VIDEO="$(json id)"
  call GET /v1/products/12-week-reset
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

# expect_payment_mail "what" PREVIOUS_MAIL_ID SUBJECT_REGEX [BODY_REGEX]: an email comms sent to
# $EMAIL since PREVIOUS_MAIL_ID (Mailpit only; see expect_mail_matching in lib.sh)
expect_payment_mail() { expect_mail_matching "$1" "$EMAIL" "$2" "$3" "${4:-}"; }
