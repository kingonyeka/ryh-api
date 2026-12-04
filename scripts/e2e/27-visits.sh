#!/usr/bin/env bash
# Visits · after paying: the visit's rules (24 hours), the waiting room before it opens, moving it
# (twice), the calendar feed, Dr. Dieter's day (running late), and cancelling with a refund
# (commerce refunds the order, the credit goes). The live call (check in → admit → join) needs the
# clock at the visit time: it's covered by the unit tests.
source "$(dirname "$0")/lib.sh"
source "$(dirname "$0")/commerce-lib.sh"
source "$(dirname "$0")/booking-lib.sh"
title "27 · Visits: waiting room, reschedule, cancel, calendar"

new_member visits || { _record 0 "A new member" "status $STATUS"; finish; exit 1; }
MEMBER_TOKEN="$TOKEN"

section "Book and pay (Fit, more than 24 hours ahead)"
SLOT="$(free_slot_after 30 fit 1)"
if book_and_pay fit "$SLOT" "Test Member" "$M_EMAIL" "$M_PHONE"; then
  check "Booked" 200 status=confirmed visit.state=scheduled visit.canReschedule=true \
    visit.canCancel=true visit.canCheckIn=false visit.rescheduleCount=0 'visit.changeBy~=^20'
else
  check "Booked (needs RabbitMQ, commerce and consultation)" 200 status=confirmed
  finish
  exit 1
fi

section "The waiting room before it opens"
call GET "/v1/bookings/$BOOKING/visit"
check "Not open yet" 200 state=scheduled canCheckIn=false admitted=false clinician.name="Dr. Dieter" \
  clinician.inRoom=false 'checkInFrom~=^20'
call POST "/v1/bookings/$BOOKING/visit/check-in"
check "\"The waiting room opens 15 minutes before\"" 409 code=too_early
call POST "/v1/bookings/$BOOKING/visit/join"
check "No room before Dr. Dieter lets you in" 409 code=not_admitted
TOKEN=""
call GET "/v1/bookings/$BOOKING/visit"
check "Nobody else can open it" 404
TOKEN="$MEMBER_TOKEN"

section "Reschedule (until 24 hours before, twice)"
before="$(mail_latest_id "$M_EMAIL")"
call POST "/v1/bookings/$BOOKING/reschedule" "{\"startsAt\":\"$SLOT\"}"
check "Same time" 409 code=same_time
NEW="$(free_slot_after 30 fit 1)"
call POST "/v1/bookings/$BOOKING/reschedule" "{\"startsAt\":\"$NEW\"}"
check "Moved" 200 "startsAt=$NEW" visit.rescheduleCount=1
expect_mail_matching "\"New time\" email with the updated invite (comms)" "$M_EMAIL" "$before" \
  "^New time: " "it was " "consultation\.ics \(text/calendar"
call POST "/v1/bookings/$BOOKING/reschedule" "{\"startsAt\":\"$(free_slot_after 30 fit 1)\"}"
check "Moved again" 200 visit.rescheduleCount=2 visit.canReschedule=false
call POST "/v1/bookings/$BOOKING/reschedule" "{\"startsAt\":\"$(free_slot_after 30 fit 1)\"}"
check "A third time: \"contact the care team\"" 409 code=reschedule_limit

section "Calendar subscription"
call POST /v1/bookings/calendar-feed
check "A secret link" 201 'webcalUrl~=^webcal://' 'url~=/v1/calendar/.+\.ics$'
FEED="$(json url)"
FEED_PATH="/v1/calendar/${FEED##*/v1/calendar/}"
call GET "$FEED_PATH"
check_text() { assert "$1" "$(printf '%s' "$BODY" | grep -q "$2"; echo $?)" "$(printf '%s' "$BODY" | head -c 200)"; }
assert "The feed is a calendar" "$([ "$STATUS" = 200 ]; echo $?)" "status $STATUS"
check_text "…with the visit in it" "UID:$BOOKING@reclaimyourhealth"
check_text "…moved twice (SEQUENCE:2)" "SEQUENCE:2"
call POST /v1/bookings/calendar-feed
call GET "$FEED_PATH"
check "A new link retires the old one" 404 code=calendar_not_found

section "Dr. Dieter's day (local only)"
if staff_sign_in; then
  TOKEN="$STAFF_TOKEN"
  call GET "/v1/admin/bookings/$BOOKING"
  STARTS="$(json startsAt)"
  call GET "/v1/admin/visits?date=$(node -p "new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York'}).format(new Date('$STARTS'))")"
  check "The day's visits, with the member" 200 'visits.0.state~=scheduled' 'timeZone=America/New_York'
  call POST "/v1/admin/visits/$BOOKING/running-late" '{"minutes":10}'
  check "\"Running about 10 minutes late\"" 200 visit.runningLateMinutes=10
  call POST "/v1/admin/visits/$BOOKING/admit"
  check "Can't admit before they're waiting" 409 code=member_not_waiting
  call POST "/v1/admin/visits/$BOOKING/join"
  check "Dr. Dieter's room link (owner token)" 200 'token~=.' 'roomUrl~=.'
  TOKEN="$MEMBER_TOKEN"
else
  skip "Needs a local super admin (pnpm staff:create)"
fi

section "Cancel 24 hours ahead: refunded in full"
call POST "/v1/bookings/$BOOKING/cancel" '{"reason":"Travelling that week"}'
check "Cancelled" 200 status=cancelled cancelReason="Travelling that week" visit=
if wait_for_status "/v1/orders/$ORDER" status refunded; then
  check "Commerce refunded the order" 200 status=refunded amountRefunded=14900
else
  check "Commerce refunded the order (needs RabbitMQ and commerce)" 200 status=refunded
fi
expect_mail_matching "\"Cancelled\" email: refunded, with the calendar cancellation (comms)" "$M_EMAIL" "$before" \
  "is cancelled$" "refunded in full" "cancelled\.ics \(text/calendar"
call GET /v1/credits
check "The credit it earned is gone" 200 credits=[]
call POST "/v1/bookings/$BOOKING/cancel"
check "Can't cancel twice" 409 code=visit_not_booked

finish
