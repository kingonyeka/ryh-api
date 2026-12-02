#!/usr/bin/env bash
# Passwordless: "Email me a sign-in link".
source "$(dirname "$0")/lib.sh"
ensure_member
TOKEN=""

section "Request a link"
call POST /v1/auth/magic-link "{\"email\":\"$(unique_email nobody)\"}"
check "Unknown email: \"We couldn't find that account\"" 404 code=account_not_found
before="$(mail_latest_id "$EMAIL")"
call_waiting POST /v1/auth/magic-link "{\"email\":\"$EMAIL\",\"rememberMe\":true}"
check "Link emailed" 202 resendAvailableAt~=.
call POST /v1/auth/magic-link "{\"email\":\"$EMAIL\"}"
check "Asking again straight away is refused (45-second timer)" 429 code=resend_too_soon retryAfterSeconds~=^[0-9]+$

section "Open the link"
LINK_TOKEN="$(get_link_token "$EMAIL" "$before" "the email in Mailpit, or the identity terminal")"
call POST /v1/auth/magic-link/verify '{"token":"made-up-token"}'
check "A made-up link is refused" 400 code=link_invalid_or_expired
call POST /v1/auth/magic-link/verify "{\"token\":\"$LINK_TOKEN\"}"
check "The link signs in" 200 user.email="$EMAIL" accessToken~=^ey
TOKEN="$(json accessToken)"
call GET /v1/account/me
check "The token from the link works" 200 email="$EMAIL"
call POST /v1/auth/refresh
check "…and so does the refresh cookie" 200
call POST /v1/auth/magic-link/verify "{\"token\":\"$LINK_TOKEN\"}"
check "A link works only once" 400 code=link_invalid_or_expired

finish
