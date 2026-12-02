#!/usr/bin/env bash
# Tokens and the refresh cookie: refresh, rotation, stolen-cookie detection, log-out, CSRF.
source "$(dirname "$0")/lib.sh"
ensure_member

section "Access tokens"
SAVED="$TOKEN"
TOKEN=""
call GET /v1/account/me
check "No token: refused" 401 code=token_missing
TOKEN="not.a.token"
call GET /v1/account/me
check "A broken token: refused" 401 code=token_invalid
TOKEN="$SAVED"
call GET /v1/account/me
check "A valid token works" 200

section "Refresh (the cookie is replaced each time)"
cp "$JAR" "$WORK/old-cookie.txt"
call POST /v1/auth/refresh
check "Refresh: a new access token" 200 accessToken~=^ey
TOKEN="$(json accessToken)"
call GET /v1/account/me
check "The new token works" 200

section "A stolen (already used) refresh cookie ends the session"
CURRENT_JAR="$JAR"
JAR="$WORK/old-cookie.txt"
call POST /v1/auth/refresh
check "Reusing the old cookie is refused" 401 code=session_expired
JAR="$CURRENT_JAR"
call POST /v1/auth/refresh
check "…and the current cookie stops working too (session ended)" 401 code=session_expired

section "Requests from other websites (CSRF)"
log_in "$EMAIL" "$PASSWORD"
EXTRA_HEADERS=("Origin: https://evil.example.com")
call POST /v1/auth/refresh
check "A refresh from an unknown site is refused" 403 code=origin_not_allowed
EXTRA_HEADERS=("Origin: $TRUSTED_ORIGIN")
call POST /v1/auth/refresh
check "A refresh from the app's own site works" 200
TOKEN="$(json accessToken)"
EXTRA_HEADERS=()

section "Several devices"
use_jar phone
log_in "$EMAIL" "$PASSWORD"
check "Signed in on a second device" 200
use_jar laptop
call POST /v1/auth/logout
check "Log out on the first device" 204
call POST /v1/auth/refresh
check "The first device is signed out" 401 code=session_expired
use_jar phone
call POST /v1/auth/refresh
check "The second device is still signed in" 200
TOKEN="$(json accessToken)"
call POST /v1/auth/logout
check "Log out on the second device" 204
call POST /v1/auth/logout
check "Logging out twice is harmless" 204

finish
