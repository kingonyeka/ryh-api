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
