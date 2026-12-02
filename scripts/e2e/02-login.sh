#!/usr/bin/env bash
# Email + password log-in, mistakes and the 15-minute lockout (on a throwaway account).
source "$(dirname "$0")/lib.sh"
ensure_member

section "Log in"
TOKEN=""
call POST /v1/auth/login '{"email":"","password":""}'
check "Empty fields are refused" 400 code=validation_failed
call POST /v1/auth/login "{\"email\":\"$(unique_email nobody)\",\"password\":\"Whatever1\"}"
check "Unknown email: \"We couldn't find that account\"" 404 code=account_not_found maskedEmail~=•••@
call POST /v1/auth/login "{\"email\":\"${EMAIL^^}\",\"password\":\"$PASSWORD\"}"
check "Email is not case-sensitive" 200 user.email="$EMAIL"
call POST /v1/auth/login "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\",\"rememberMe\":true}"
check "Right password: signed in" 200 accessToken~=^ey user.email="$EMAIL"
assert "Keep me logged in: a 30-day refresh cookie" "$(grep -qi 'ryh_refresh' "$JAR"; echo $?)" "no ryh_refresh cookie saved"
TOKEN="$(json accessToken)"
call GET /v1/account/me
check "GET /v1/account/me" 200 email="$EMAIL" hasPassword=true

section "Lockout after 5 wrong passwords (throwaway account)"
use_jar lockout
if new_member lockout; then
  TOKEN=""
  for attempt in 1 2 3 4; do
    call POST /v1/auth/login "{\"email\":\"$M_EMAIL\",\"password\":\"Wrong${attempt}Pass\"}"
  done
  check "Wrong password: tries left are shown" 401 code=invalid_password attemptsRemaining=1
  call POST /v1/auth/login "{\"email\":\"$M_EMAIL\",\"password\":\"Wrong5Pass\"}"
  check "The 5th wrong password pauses log-in for 15 minutes" 423 code=account_locked retryAfterSeconds~=^[0-9]+$
  call POST /v1/auth/login "{\"email\":\"$M_EMAIL\",\"password\":\"$M_PASSWORD\"}"
  check "While paused, even the right password is refused" 423 code=account_locked
else
  check "Setup: throwaway account" 201
fi

finish
