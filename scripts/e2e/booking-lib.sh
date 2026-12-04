#!/usr/bin/env bash
# Helpers for the booking scripts (22–25). Sourced after lib.sh and commerce-lib.sh.

# free_slot VISIT_TYPE [N] [TIME_ZONE] → the Nth free start time (1 = first) in the next 2 weeks.
# Use as VAR="$(free_slot …)" (it runs in a subshell, so it doesn't change BODY).
free_slot() {
  call GET "/v1/consultations/availability?visitType=$1&days=14&timeZone=${3:-America/New_York}" >/dev/null
  printf '%s' "$BODY" | node -e '
    let s = ""; process.stdin.on("data", (c) => (s += c)).on("end", () => {
      const free = JSON.parse(s).days.flatMap((d) => d.slots).filter((x) => x.available);
      process.stdout.write(free[Number(process.argv[1]) - 1]?.startsAt ?? "");
    });' "${2:-1}"
}

# as_booking_guest TOKEN: send the booking token (empty = stop)
as_booking_guest() {
  if [ -n "$1" ]; then EXTRA_HEADERS=("X-Booking-Token: $1"); else EXTRA_HEADERS=(); fi
}

# product_id SLUG → the commerce product's ID
product_id() {
  call GET "/v1/products/$1" >/dev/null
  json id
}

# wait_for_status PATH FIELD VALUE: polls (up to 20 s) until the JSON field has that value
wait_for_status() {
  for _ in $(seq 1 40); do
    call GET "$1"
    [ "$(json "$2")" = "$3" ] && return 0
    sleep 0.5
  done
  return 1
}

# free_slot_after HOURS VISIT_TYPE [N] → the Nth free start time at least HOURS from now (2 weeks)
free_slot_after() {
  call GET "/v1/consultations/availability?visitType=$2&days=14" >/dev/null
  printf '%s' "$BODY" | node -e '
    let s = ""; process.stdin.on("data", (c) => (s += c)).on("end", () => {
      const after = Date.now() + Number(process.argv[1]) * 3600e3;
      const free = JSON.parse(s).days.flatMap((d) => d.slots)
        .filter((x) => x.available && Date.parse(x.startsAt) > after);
      process.stdout.write(free[Number(process.argv[2]) - 1]?.startsAt ?? "");
    });' "$1" "${3:-1}"
}

# book_and_pay VISIT_TYPE STARTS_AT NAME EMAIL PHONE → BOOKING, ORDER (signed in, test checkout)
book_and_pay() {
  call POST /v1/bookings "{\"visitType\":\"$1\",\"startsAt\":\"$2\",\"timeZone\":\"Africa/Lagos\"}" >/dev/null
  BOOKING="$(json booking.id)"
  call PUT "/v1/bookings/$BOOKING/details" "{\"fullName\":\"$3\",\"email\":\"$4\",\"phone\":\"$5\"}" >/dev/null
  local metadata product
  metadata="$(json checkout.metadata)"
  product="$(product_id "$(json checkout.productSlug)")"
  with_key "$(new_key)" POST /v1/checkout "{\"currency\":\"USD\",\"items\":[{\"productId\":\"$product\",\"metadata\":$metadata}]}" >/dev/null
  ORDER="$(json order.id)"
  local url
  url="$(json payment.checkoutUrl)"
  fake_payments_on "$url"
  press "$url" pay >/dev/null
  wait_for_status "/v1/bookings/$BOOKING" status confirmed
}

# local_sql SQL: runs SQL on the local consultation database (localhost only: "time travel" for
# visits, which can't otherwise start before their time). Prints the rows as JSON.
# (Uses the pg driver from packages/db.)
local_sql() {
  [[ "$API" == *localhost* ]] || return 1
  local url
  url="$(grep -E '^CONSULTATION_DATABASE_URL=' "$ROOT/.env" | head -1 | cut -d= -f2-)"
  [ -n "$url" ] || return 1
  (cd "$ROOT/packages/db" && SQL="$1" DB_URL="$url" node -e '
    const { Client } = require("pg");
    const c = new Client({ connectionString: process.env.DB_URL });
    c.connect().then(() => c.query(process.env.SQL))
      .then((r) => { process.stdout.write(JSON.stringify(r.rows)); return c.end(); })
      .catch((e) => { console.error(e.message); process.exit(1); });')
}
