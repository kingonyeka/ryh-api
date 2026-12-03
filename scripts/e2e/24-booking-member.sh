#!/usr/bin/env bash
# Booking · a signed-in member: hold (details from the account), a second hold replaces the
# first, pay, "You're booked" email with the calendar invite, upcoming consultations.
source "$(dirname "$0")/lib.sh"
source "$(dirname "$0")/commerce-lib.sh"
source "$(dirname "$0")/booking-lib.sh"
title "24 · Booking: a member books"

ensure_member

section "Hold a Strategy Consultation"
SLOT="$(free_slot strategy 1)"
SLOT2="$(free_slot strategy 2)"
call POST /v1/bookings "{\"visitType\":\"strategy\",\"startsAt\":\"$SLOT\",\"timeZone\":\"Africa/Lagos\"}"
check "Held: name and email from the account" 201 booking.visitType.minutes=75 guestToken= \
  "booking.details.email=$EMAIL" booking.details.fullName="$FIRST_NAME $LAST_NAME"
FIRST="$(json booking.id)"
call POST /v1/bookings "{\"visitType\":\"strategy\",\"startsAt\":\"$SLOT2\",\"timeZone\":\"Africa/Lagos\"}"
check "A second hold" 201
BOOKING="$(json booking.id)"
call GET "/v1/bookings/$FIRST"
check "…replaces the first (one hold at a time)" 200 status=cancelled cancelReason=replaced
call PUT "/v1/bookings/$BOOKING/details" "{\"fullName\":\"$FIRST_NAME $LAST_NAME\",\"email\":\"$EMAIL\",\"phone\":\"$PHONE\"}"
check "Details confirmed" 200 detailsComplete=true checkout.guest= checkout.productSlug=strategy-consultation
METADATA="$(json checkout.metadata)"

section "Pay"
STRATEGY="$(product_id strategy-consultation)"
with_key "$(new_key)" POST /v1/checkout "{\"currency\":\"USD\",\"items\":[{\"productId\":\"$STRATEGY\",\"metadata\":$METADATA}]}"
check "Order" 201 guestToken=
URL="$(json payment.checkoutUrl)"
fake_payments_on "$URL"
before="$(mail_latest_id "$EMAIL")"
press "$URL" pay
check "Paid" 303

section "Booked"
if wait_for_status "/v1/bookings/$BOOKING" status confirmed; then
  check "Confirmed" 200 status=confirmed
else
  check "Confirmed (needs RabbitMQ and consultation)" 200 status=confirmed
fi
expect_mail_matching "\"You're booked\" with the calendar invite (comms)" "$EMAIL" "$before" \
  "^You're booked: " "Booking summary" "consultation\.ics \(text/calendar"
call GET /v1/bookings
check "Upcoming consultations" 200 'upcoming.0.status=confirmed'

section "Rules"
call PATCH "/v1/bookings/$BOOKING" "{\"startsAt\":\"$SLOT\"}"
check "A paid booking can't be changed here (reschedule comes later)" 409 code=booking_not_held
call DELETE "/v1/bookings/$BOOKING/hold"
check "…nor released" 409 code=booking_not_held
SAVED="$TOKEN"
TOKEN=""
call GET "/v1/bookings/$BOOKING"
check "Nobody else can see it" 404
TOKEN="$SAVED"

finish
