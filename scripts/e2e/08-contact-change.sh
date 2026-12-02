#!/usr/bin/env bash
# Changing email (code to the new address) and mobile number (code by SMS). Changes back at the end.
source "$(dirname "$0")/lib.sh"
ensure_member
ALT_EMAIL="$(unique_email newemail)"

section "Change email"
call POST /v1/account/email/change "{\"email\":\"$EMAIL\"}"
check "The same email is refused" 400 code=unchanged
call POST /v1/account/email/change '{"email":"not-an-email"}'
check "An invalid email is refused" 400 code=validation_failed
before="$(mail_latest_id "$ALT_EMAIL")"
call_waiting POST /v1/account/email/change "{\"email\":\"$ALT_EMAIL\"}"
check "Code sent to the NEW email" 202 kind=email sentTo~=•••@
call POST /v1/account/email/change "{\"email\":\"$ALT_EMAIL\"}"
check "Asking again straight away is refused" 429 code=resend_too_soon
CODE="$(get_code "$ALT_EMAIL" "$before" contactChangeCode "email to $ALT_EMAIL, or the identity terminal")"
WRONG="$([ "$CODE" = 000000 ] && echo 111111 || echo 000000)"
call POST /v1/account/email/verify "{\"code\":\"$WRONG\"}"
check "A wrong code is refused, with tries left" 400 code=code_invalid attemptsRemaining=4
old_before="$(mail_latest_id "$EMAIL")"
call POST /v1/account/email/verify "{\"code\":\"$CODE\"}"
check "Email changed" 200 email="$ALT_EMAIL" emailVerified=true
expect_mail "The OLD address is told (comms)" "$EMAIL" "$old_before" "email address was changed"
call POST /v1/account/email/verify "{\"code\":\"$CODE\"}"
check "The code can't be used twice" 404 code=no_pending_change

TOKEN_SAVED="$TOKEN"
TOKEN=""
call POST /v1/auth/login "{\"email\":\"$ALT_EMAIL\",\"password\":\"$PASSWORD\"}"
check "Log in works with the new email" 200
TOKEN="$TOKEN_SAVED"

section "Change it back"
before="$(mail_latest_id "$EMAIL")"
call_waiting POST /v1/account/email/change "{\"email\":\"$EMAIL\"}"
check "Code sent" 202
CODE="$(get_code "$EMAIL" "$before" contactChangeCode "email to $EMAIL, or the identity terminal")"
call POST /v1/account/email/verify "{\"code\":\"$CODE\"}"
check "Email changed back" 200 email="$EMAIL"

section "An email someone else uses"
SAVED_TOKEN="$TOKEN"
use_jar second
if new_member taken; then
  OTHER_EMAIL="$M_EMAIL"
  TOKEN="$SAVED_TOKEN"
  use_jar laptop
  call POST /v1/account/email/change "{\"email\":\"$OTHER_EMAIL\"}"
  check "Refused: another account uses it" 409 code=email_taken
else
  check "Setup: second account" 201
fi
TOKEN="$SAVED_TOKEN"

section "Change mobile number (the code comes by SMS)"
call GET /v1/account/me
CURRENT_PHONE="$(json phone)"
call POST /v1/account/phone/change "{\"phone\":\"$CURRENT_PHONE\"}"
check "The same number is refused" 400 code=unchanged
NEW_PHONE="$(unique_phone)"
call_waiting POST /v1/account/phone/change "{\"phone\":\"$NEW_PHONE\"}"
check "Code texted to the NEW number" 202 kind=phone
CODE="$(from_log contactChangeCode)"
[ -n "$CODE" ] || CODE="$(ask "Paste the SMS code sent to $NEW_PHONE (comms or identity terminal), or press Enter to skip")"
if [ -z "$CODE" ]; then
  skip "phone change (no code)"
else
  call POST /v1/account/phone/verify "{\"code\":\"$CODE\"}"
  check "Mobile number changed" 200 phone="$NEW_PHONE" phoneVerified=true
  call_waiting POST /v1/account/phone/change "{\"phone\":\"$CURRENT_PHONE\"}"
  check "Changing back: code sent" 202
  CODE="$(from_log contactChangeCode)"
  [ -n "$IDENTITY_LOG" ] || CODE="$(ask "Paste the SMS code sent to $CURRENT_PHONE")"
  call POST /v1/account/phone/verify "{\"code\":\"$CODE\"}"
  check "Mobile number changed back" 200 phone="$CURRENT_PHONE"
fi

finish
