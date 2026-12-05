#!/usr/bin/env bash
# Helpers for the coaching scripts (31–34): the 12-Week Metabolic Reset. Sourced after lib.sh,
# commerce-lib.sh and booking-lib.sh. Needs localhost (a local super admin for the staff steps),
# CLASSES_PROVIDER=fake (a test class room) and PAYMENT_PROVIDER_*=fake.

# iso_in MINUTES → an ISO time that many minutes from now (negative = in the past)
iso_in() { node -p "new Date(Date.now() + $1 * 60000).toISOString()"; }
# date_in DAYS → YYYY-MM-DD that many days from now (UTC)
date_in() { node -p "new Date(Date.now() + $1 * 86400000).toISOString().slice(0, 10)"; }

# coaching_staff: signs in a local super admin (sets STAFF); skips the script elsewhere
coaching_staff() {
  if ! staff_sign_in; then
    skip "Needs localhost and a local super admin (pnpm staff:create)"
    finish
    exit 0
  fi
  STAFF="$STAFF_TOKEN"
}

# new_cohort [CAPACITY]: staff open a cohort whose first class is in 3 days (sets COHORT and
# WEEK1, the week-1 class ID)
new_cohort() {
  local saved="$TOKEN"
  TOKEN="$STAFF"
  call POST /v1/admin/coaching/cohorts "{\"startsOn\":\"$(date_in 2)\",\"firstClassAt\":\"$(iso_in $((3 * 1440)))\",\"capacity\":${1:-15},\"status\":\"open\"}"
  check "Staff open a cohort: 12 weekly classes" 201 classCount=12 status=open
  COHORT="$(json id)"
  WEEK1="$(json sessions.0.id)"
  TOKEN="$saved"
}

# join_cohort PLAN: hold a place, pay through commerce's fake checkout, wait for "You're in".
# PLAN is 1 (pay in full) or 3 (instalments). Uses TOKEN (a member). Sets ENROLMENT and ORDER.
join_cohort() {
  local plan="${1:-1}" metadata url
  call POST "/v1/coaching/cohorts/$COHORT/holds" '{"displayName":"Test Member"}'
  check "Hold a place (15 minutes)" 201 checkout.productSlug=12-week-reset "checkout.metadata.cohortId=$COHORT"
  metadata="$(json checkout.metadata)"
  call GET /v1/products/12-week-reset
  local product
  product="$(json id)"
  with_key "$(new_key)" POST /v1/checkout "{\"country\":\"US\",\"installments\":$plan,\"items\":[{\"productId\":\"$product\",\"metadata\":$metadata}]}"
  check "Checkout (commerce) with the hold" 201 'order.id~=.'
  ORDER="$(json order.id)"
  url="$(json payment.checkoutUrl)"
  fake_payments_on "$url"
  press "$url" pay >/dev/null
  if wait_for_status /v1/coaching/me enrolments.0.status active; then
    check "You're in (commerce → RabbitMQ → coaching)" 200 enrolments.0.status=active "enrolments.0.cohort.id=$COHORT"
  else
    check "You're in (needs RabbitMQ, commerce and coaching)" 200 enrolments.0.status=active
  fi
  ENROLMENT="$(json enrolments.0.id)"
}

# upload_file METHOD PATH FILE TYPE: multipart, field "file" (assignment files, slides, …)
upload_file() {
  local file
  file="$(cygpath -m "$3" 2>/dev/null || printf '%s' "$3")"
  printf '   %s$ curl -X %s "$API%s" -H "Authorization: Bearer $TOKEN" -F "file=@%s"%s\n' \
    "$D" "$1" "$2" "$(basename "$3")" "$N"
  : >"$WORK/headers"
  STATUS="$(curl -sS -X "$1" "$API$2" -H "Authorization: Bearer $TOKEN" \
    -F "file=@$file;type=$4" -o "$WORK/body" -D "$WORK/headers" \
    -w '%{http_code}' 2>"$WORK/curl.err")" || STATUS="000"
  BODY="$(cat "$WORK/body" 2>/dev/null || true)"
}

# make_pdf FILE: a tiny valid PDF
make_pdf() {
  printf '%%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%%%EOF\n' >"$1"
}
