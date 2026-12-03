#!/usr/bin/env bash
# Booking · a guest, the whole way: assessment → hold a time → "That time was just booked" →
# change → details → pay (guest checkout, card declined then paid) → booked → "You're booked,
# sign in" email with the calendar invite → link → code ("send to email instead") → set a
# password → signed in: the booking, the order and the assessment are on the new account.
source "$(dirname "$0")/lib.sh"
source "$(dirname "$0")/commerce-lib.sh"
source "$(dirname "$0")/assessment-lib.sh"
source "$(dirname "$0")/booking-lib.sh"
title "23 · Booking: a guest books and pays"

GUEST_EMAIL="$(unique_email booking)"
GUEST_PHONE="$(unique_phone)"

section "Assessment first (as a guest)"
call POST /v1/assessments '{}'
A_ID="$(json assessment.id)"
A_TOKEN="$(json guestToken)"
as_guest "$A_TOKEN"
answer_all "$A_ID"
call POST "/v1/assessments/$A_ID/submit"
check "Profile: Fit Consultation recommended" 200 recommendation.primary.slug=fit-consultation
as_guest ""

section "Pick a time: held for 10 minutes"
SLOT="$(free_slot fit 1)"
SLOT2="$(free_slot fit 2)"
call POST /v1/bookings "{\"visitType\":\"fit\",\"startsAt\":\"$SLOT\",\"timeZone\":\"Africa/Lagos\",\"assessmentId\":\"$A_ID\"}"
check "Someone else's assessment can't be attached" 404
EXTRA_HEADERS=("X-Assessment-Token: $A_TOKEN")
call POST /v1/bookings "{\"visitType\":\"fit\",\"startsAt\":\"$SLOT\",\"timeZone\":\"Africa/Lagos\",\"assessmentId\":\"$A_ID\"}"
check "Held, with a booking token" 201 booking.status=held 'booking.reference~=^BK-' \
  'booking.hold.secondsLeft~=^(59[0-9]|600)$' 'guestToken~=^[A-Za-z0-9_-]{43}$' booking.checkout=
BOOKING="$(json booking.id)"
B_TOKEN="$(json guestToken)"
EXTRA_HEADERS=()
call POST /v1/bookings "{\"visitType\":\"fit\",\"startsAt\":\"$SLOT\",\"timeZone\":\"America/New_York\"}"
check "Another guest, same time: \"That time was just booked\"" 409 code=slot_taken 'nextAvailable.0.startsAt~=^20'
as_booking_guest "$B_TOKEN"
call PATCH "/v1/bookings/$BOOKING" "{\"startsAt\":\"$SLOT2\"}"
check "\"Change\": a different time, held again" 200 "startsAt=$SLOT2" status=held
call PATCH "/v1/bookings/$BOOKING" "{\"startsAt\":\"$SLOT\"}"
check "…and back" 200 "startsAt=$SLOT"

section "Your details"
call PUT "/v1/bookings/$BOOKING/details" '{"fullName":"T","email":"nope","phone":"555"}'
check "Checked" 400
call PUT "/v1/bookings/$BOOKING/details" "{\"fullName\":\"Tolu Adebayo\",\"email\":\"$GUEST_EMAIL\",\"phone\":\"$GUEST_PHONE\"}"
check "Saved: ready to pay" 200 detailsComplete=true checkout.productSlug=fit-consultation \
  "checkout.metadata.bookingId=$BOOKING" checkout.metadata.timeZone=Africa/Lagos "checkout.guest.email=$GUEST_EMAIL"
METADATA="$(json checkout.metadata)"
as_booking_guest ""

section "Pay as a guest (test checkout)"
FIT="$(product_id fit-consultation)"
ORDER_BODY="{\"currency\":\"USD\",\"items\":[{\"productId\":\"$FIT\",\"metadata\":$METADATA}],\"guest\":{\"fullName\":\"Tolu Adebayo\",\"email\":\"$GUEST_EMAIL\",\"phone\":\"$GUEST_PHONE\"}}"
call POST /v1/checkout "{\"currency\":\"USD\",\"items\":[{\"productId\":\"$FIT\"}]}"
check "Without an account: name, email and mobile needed" 400 code=guest_details_required
with_key "$(new_key)" POST /v1/checkout "$ORDER_BODY"
check "Order created, with a token to follow it" 201 order.status=pending_payment 'guestToken~=^[A-Za-z0-9_-]{43}$' 'payment.checkoutUrl~=PAY-'
ORDER="$(json order.id)"
O_TOKEN="$(json guestToken)"
URL="$(json payment.checkoutUrl)"
fake_payments_on "$URL"
press "$URL" fail
check "Card declined" 303
EXTRA_HEADERS=("X-Order-Token: $O_TOKEN")
with_key "$(new_key)" POST "/v1/orders/$ORDER/installments/1/pay"
check "\"Retry\": a new checkout" 200
URL="$(json payment.checkoutUrl)"
EXTRA_HEADERS=()
before="$(mail_latest_id "$GUEST_EMAIL")"
press "$URL" pay
check "Paid" 303
EXTRA_HEADERS=("X-Order-Token: $O_TOKEN")
call POST "/v1/orders/$ORDER/sync"
check "\"Processing your payment\": paid" 200 status=paid

section "Booked"
as_booking_guest "$B_TOKEN"
if wait_for_status "/v1/bookings/$BOOKING" status confirmed; then
  check "The booking is confirmed" 200 status=confirmed "orderId=$ORDER" hold=
else
  check "The booking is confirmed (needs RabbitMQ and consultation)" 200 status=confirmed
fi
as_booking_guest ""
expect_mail_matching "\"You're booked — sign in\" email with the calendar invite (comms)" "$GUEST_EMAIL" "$before" \
  "^You're booked — sign in to your Reclaim dashboard$" "Sign in securely: http" "consultation\.ics \(text/calendar"
LINK_TOKEN="$(printf '%s' "$MAIL_TEXT" | grep -oE 'booking-link\?token=[A-Za-z0-9_-]+' | head -1 | cut -d= -f2)"
[ -n "$LINK_TOKEN" ] || LINK_TOKEN="$(ask "Paste the token=… from the \"You're booked\" email link")"
if [ -z "$LINK_TOKEN" ]; then
  skip "Signing in with the link (needs the email in Mailpit)"
  finish
  exit 0
fi

section "Open the link: confirm it's you"
call POST /v1/auth/booking-link '{"token":"not-a-real-token-but-long-enough-xxxxx"}'
check "A made-up link" 410 code=link_expired
call POST /v1/auth/booking-link "{\"token\":\"$LINK_TOKEN\"}"
check "Code texted to the mobile" 200 channel=sms 'destination~=•' channels.email=true firstName=Tolu
CHALLENGE="$(json challengeId)"
before="$(mail_latest_id "$GUEST_EMAIL")"
call POST /v1/auth/booking-link/resend "{\"challengeId\":\"$CHALLENGE\",\"channel\":\"email\"}"
check "\"Send to email instead\"" 200 channel=email
CODE="$(wait_mail "$GUEST_EMAIL" "$before" | cut -f2- | grep -oE '\b[0-9]{6}\b' | head -1)"
[ -n "$CODE" ] || CODE="$(ask "Paste the 6-digit code from the email")"
WRONG="$([ "$CODE" = 000000 ] && echo 111111 || echo 000000)"
call POST /v1/auth/booking-link/confirm "{\"challengeId\":\"$CHALLENGE\",\"code\":\"$WRONG\"}"
check "\"Code not recognized\"" 400 code=code_invalid attemptsRemaining=4
call POST /v1/auth/booking-link/confirm "{\"challengeId\":\"$CHALLENGE\",\"code\":\"$CODE\",\"password\":\"weak\"}"
check "A weak password is refused" 400
call POST /v1/auth/booking-link/confirm "{\"challengeId\":\"$CHALLENGE\",\"code\":\"$CODE\",\"password\":\"Reclaim2026x\",\"rememberMe\":true}"
check "Signed in, password saved" 200 passwordSet=true "user.email=$GUEST_EMAIL" 'accessToken~=.'
TOKEN="$(json accessToken)"
call POST /v1/auth/booking-link "{\"token\":\"$LINK_TOKEN\"}"
check "The link works once" 410 code=link_expired

section "Everything is on the new account"
call GET /v1/bookings
check "\"Your next consultation\"" 200 "upcoming.0.id=$BOOKING" upcoming.0.status=confirmed
call GET /v1/orders
check "\"Purchases & receipts\"" 200 "orders.0.id=$ORDER" orders.0.status=paid
call GET /v1/assessments/latest
check "\"Your assessment profile\"" 200 "assessment.id=$A_ID"
TOKEN=""
call POST /v1/auth/login "{\"email\":\"$GUEST_EMAIL\",\"password\":\"Reclaim2026x\",\"rememberMe\":true}"
check "The new password works" 200

finish
