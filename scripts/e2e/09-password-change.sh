#!/usr/bin/env bash
# Profile & settings → Security tab: change password. Puts the original password back.
source "$(dirname "$0")/lib.sh"
ensure_member
NEW_PASSWORD="${PASSWORD}Change7"
LOCAL_PART="${EMAIL%@*}"

use_jar other-device
log_in "$EMAIL" "$PASSWORD"
use_jar laptop
log_in "$EMAIL" "$PASSWORD"

section "Rules"
call POST /v1/account/password "{\"newPassword\":\"$NEW_PASSWORD\"}"
check "The current password is required" 400 code=current_password_required
call POST /v1/account/password "{\"currentPassword\":\"WrongPass1\",\"newPassword\":\"$NEW_PASSWORD\"}"
check "A wrong current password is refused" 400 code=current_password_invalid errors.0.field=currentPassword
call POST /v1/account/password "{\"currentPassword\":\"$PASSWORD\",\"newPassword\":\"$PASSWORD\"}"
check "The same password is refused" 400 code=password_unchanged
call POST /v1/account/password "{\"currentPassword\":\"$PASSWORD\",\"newPassword\":\"X9${LOCAL_PART}\"}"
check "A password containing your email is refused" 400 code=password_contains_email
call POST /v1/account/password "{\"currentPassword\":\"$PASSWORD\",\"newPassword\":\"alllowercase\"}"
check "8+ characters, a number and an uppercase letter are required" 400 code=validation_failed

section "Change it"
before="$(mail_latest_id "$EMAIL")"
call POST /v1/account/password "{\"currentPassword\":\"$PASSWORD\",\"newPassword\":\"$NEW_PASSWORD\"}"
check "Password changed; other devices signed out" 200 passwordUpdated=true 'otherDevicesSignedOut~=^[1-9]'
expect_mail "Confirmation email sent (comms)" "$EMAIL" "$before" "password was changed"
call GET /v1/account/me
check "This device stays signed in; \"Last changed\" updated" 200 hasPassword=true 'passwordChangedAt~=^20'
call POST /v1/auth/refresh
check "This device's refresh cookie still works" 200
TOKEN="$(json accessToken)"
use_jar other-device
call POST /v1/auth/refresh
check "The other device is signed out" 401 code=session_expired
use_jar laptop

section "Put the original password back"
call POST /v1/account/password "{\"currentPassword\":\"$NEW_PASSWORD\",\"newPassword\":\"$PASSWORD\"}"
check "Original password restored" 200
TOKEN=""
call POST /v1/auth/login "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}"
check "Log in with it works" 200

finish
