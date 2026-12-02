#!/usr/bin/env bash
# "Forgot password" → emailed link → new password. Puts the original password back at the end.
source "$(dirname "$0")/lib.sh"
ensure_member
NEW_PASSWORD="${PASSWORD}Reset9"
use_jar other-device
log_in "$EMAIL" "$PASSWORD"
use_jar laptop
TOKEN=""

section "Ask for a reset link"
call POST /v1/auth/password/forgot "{\"email\":\"$(unique_email nobody)\"}"
check "Unknown email gets the same answer (no one can find out who has an account)" 202
before="$(mail_latest_id "$EMAIL")"
call POST /v1/auth/password/forgot "{\"email\":\"$EMAIL\"}"
check "Reset link requested" 202 email="$EMAIL"
RESET_TOKEN="$(get_link_token "$EMAIL" "$before" "the email in Mailpit, or the identity terminal")"

section "Open the link"
call POST /v1/auth/password/reset/check '{"token":"made-up-token"}'
check "A made-up link is refused" 400 code=link_invalid
call POST /v1/auth/password/reset/check "{\"token\":\"$RESET_TOKEN\"}"
check "The link is valid and shows whose it is" 200 email="$EMAIL"

section "Choose a new password"
call POST /v1/auth/password/reset "{\"token\":\"$RESET_TOKEN\",\"password\":\"short\"}"
check "A weak password is refused" 400 code=validation_failed
before="$(mail_latest_id "$EMAIL")"
call POST /v1/auth/password/reset "{\"token\":\"$RESET_TOKEN\",\"password\":\"$NEW_PASSWORD\"}"
check "New password saved" 200 passwordUpdated=true
expect_mail "\"Your password was changed\" email sent (comms)" "$EMAIL" "$before" "password was changed"
call POST /v1/auth/password/reset/check "{\"token\":\"$RESET_TOKEN\"}"
check "The link can't be used again (\"This link has expired\")" 410 code=reset_link_expired email="$EMAIL"

use_jar other-device
call POST /v1/auth/refresh
check "Every device was signed out" 401 code=session_expired
use_jar laptop

section "Log in again"
call POST /v1/auth/login "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}"
check "The old password no longer works" 401 code=invalid_password
log_in "$EMAIL" "$NEW_PASSWORD"
check "The new password works" 200

section "Put the original password back"
call POST /v1/account/password "{\"currentPassword\":\"$NEW_PASSWORD\",\"newPassword\":\"$PASSWORD\"}"
check "Original password restored" 200 passwordUpdated=true

finish
