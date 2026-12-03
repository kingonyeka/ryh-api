#!/usr/bin/env bash
# Booking · Dr. Dieter's schedule (local only, admin app): weekly hours, time off (the times
# disappear for members), the bookings list.
source "$(dirname "$0")/lib.sh"
source "$(dirname "$0")/booking-lib.sh"
title "25 · Booking: Dr. Dieter's schedule"

if ! staff_sign_in; then
  skip "Needs a local super admin (pnpm staff:create): run against localhost"
  finish
  exit 0
fi
TOKEN="$STAFF_TOKEN"

section "Weekly hours"
call GET /v1/admin/schedule
check "Mon/Tue/Wed/Fri/Sat 09–12 and 13–17, New York time" 200 clinician.timeZone=America/New_York \
  weekly.1.blocks.0.start=09:00 weekly.1.blocks.1.end=17:00 weekly.4.blocks.0= weekly.0.blocks.0=
WEEKLY="$(json weekly)"
call PUT /v1/admin/schedule '{"weekly":[{"weekday":1,"blocks":[{"start":"09:00","end":"12:00"},{"start":"11:00","end":"13:00"}]}]}'
check "Overlapping blocks are refused" 400
call PUT /v1/admin/schedule "{\"weekly\":$WEEKLY}"
check "Saved (unchanged)" 200 weekly.2.blocks.0.start=09:00

section "Time off"
FROM="$(node -p 'new Date().toISOString()')"
TO="$(node -p 'new Date(Date.now()+15*86400000).toISOString()')"
call POST /v1/admin/schedule/time-off "{\"startsAt\":\"$FROM\",\"endsAt\":\"$TO\",\"reason\":\"E2E conference\"}"
check "Two weeks off" 201 timeOff.reason="E2E conference"
OFF="$(json timeOff.id)"
SAVED="$TOKEN"
TOKEN=""
FREE="$(free_slot fit 1)"
assert "No free times for members while away" "$([ -z "$FREE" ]; echo $?)" "found $FREE"
TOKEN="$SAVED"
call DELETE "/v1/admin/schedule/time-off/$OFF"
check "Removed" 204
TOKEN=""
FREE="$(free_slot fit 1)"
assert "Times are back" "$([ -n "$FREE" ]; echo $?)"
TOKEN="$SAVED"

section "Bookings"
call GET "/v1/admin/bookings?status=confirmed&limit=5"
check "Confirmed bookings, soonest first" 200 'total~=^[0-9]+$'

finish
