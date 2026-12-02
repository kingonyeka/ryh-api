#!/usr/bin/env bash
# Sign-up: details → 6-digit code (email + SMS) → password. Uses a fresh throwaway address each
# run (techillionaire+signup…@gmail.com) so it can be repeated; then makes sure Lee's own
# account exists too.
source "$(dirname "$0")/lib.sh"

NEW_EMAIL="$(unique_email signup)"
NEW_PHONE="$(unique_phone)"

section "Step 1: your details"
call POST /v1/auth/register '{"fullName":"L","email":"not-an-email","phone":"0803"}'
check "Invalid details are refused, field by field" 400 code=validation_failed 'errors.0.field~=^(fullName|email|phone)$'

before="$(mail_latest_id "$NEW_EMAIL")"
call POST /v1/auth/register "{\"fullName\":\"$FIRST_NAME $LAST_NAME\",\"email\":\"$NEW_EMAIL\",\"phone\":\"$NEW_PHONE\"}"
check "Details accepted; code sent by email and SMS" 201 phoneMasked~=•
REG_ID="$(json registrationId)"

call POST /v1/auth/register/resend "{\"registrationId\":\"$REG_ID\"}"
check "Resending straight away is refused (30-second timer)" 429 code=resend_too_soon retryAfterSeconds~=^[0-9]+$

section "Step 2: the code"
CODE="$(get_code "$NEW_EMAIL" "$before" registrationCode "email in Mailpit, or the identity terminal")"
WRONG="$([ "$CODE" = 000000 ] && echo 111111 || echo 000000)"
call POST /v1/auth/register/verify "{\"registrationId\":\"$REG_ID\",\"code\":\"$WRONG\"}"
check "A wrong code is refused, with tries left" 400 code=code_invalid attemptsRemaining=4
call POST /v1/auth/register/verify "{\"registrationId\":\"$REG_ID\",\"code\":\"12\"}"
check "A code that isn't 6 digits is refused" 400 code=validation_failed
call POST /v1/auth/register/verify '{"registrationId":"00000000-0000-4000-8000-000000000000","code":"123456"}'
check "An unknown sign-up is refused" 404 code=registration_not_found
call POST /v1/auth/register/verify "{\"registrationId\":\"$REG_ID\",\"code\":\"$CODE\"}"
check "The right code verifies email and phone" 200 registrationToken~=.
REG_TOKEN="$(json registrationToken)"

section "Step 3: password"
call POST /v1/auth/register/complete "{\"registrationToken\":\"$REG_TOKEN\",\"password\":\"weak\"}"
check "A weak password is refused" 400 code=validation_failed
before="$(mail_latest_id "$NEW_EMAIL")"
call POST /v1/auth/register/complete "{\"registrationToken\":\"$REG_TOKEN\",\"password\":\"$PASSWORD\",\"rememberMe\":true}"
check "Account created and signed in" 201 user.email="$NEW_EMAIL" user.emailVerified=true user.phoneVerified=true user.firstName="$FIRST_NAME"
TOKEN="$(json accessToken)"
call POST /v1/auth/register/complete "{\"registrationToken\":\"$REG_TOKEN\",\"password\":\"$PASSWORD\"}"
check "The same sign-up can't be completed twice" 401 code=registration_token_invalid
expect_mail "Welcome email sent (comms)" "$NEW_EMAIL" "$before" "Welcome"

section "Duplicates"
TOKEN=""
call POST /v1/auth/register "{\"fullName\":\"Someone Else\",\"email\":\"$NEW_EMAIL\",\"phone\":\"$(unique_phone)\"}"
check "An email that has an account is refused" 409 code=email_already_registered
call POST /v1/auth/register "{\"fullName\":\"Someone Else\",\"email\":\"$(unique_email dup)\",\"phone\":\"$NEW_PHONE\"}"
check "A phone that has an account is refused" 409 code=phone_already_registered

ensure_member
call GET /v1/account/me
check "Lee's account is ready" 200 email="$EMAIL"

finish
