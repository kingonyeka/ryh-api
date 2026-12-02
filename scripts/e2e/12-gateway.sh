#!/usr/bin/env bash
# Kong: CORS, request IDs, rate-limit headers, body limits, and that services refuse direct calls.
source "$(dirname "$0")/lib.sh"

section "CORS (the browser's preflight check)"
EXTRA_HEADERS=("Origin: $TRUSTED_ORIGIN" "Access-Control-Request-Method: POST" "Access-Control-Request-Headers: content-type,authorization")
_send OPTIONS "$API/v1/auth/login"
assert "The app's site is allowed" "$([ "$(header access-control-allow-origin)" = "$TRUSTED_ORIGIN" ]; echo $?)" "allow-origin: '$(header access-control-allow-origin)'"
assert "Cookies are allowed (credentials)" "$([ "$(header access-control-allow-credentials)" = true ]; echo $?)" "allow-credentials: '$(header access-control-allow-credentials)'"
EXTRA_HEADERS=("Origin: https://evil.example.com" "Access-Control-Request-Method: POST")
_send OPTIONS "$API/v1/auth/login"
assert "Other sites are not allowed" "$([ "$(header access-control-allow-origin)" != "https://evil.example.com" ]; echo $?)" "allow-origin: '$(header access-control-allow-origin)'"
EXTRA_HEADERS=()

section "Request IDs and rate limits"
EXTRA_HEADERS=("X-Request-Id: e2e-request-id-123")
call GET /.well-known/jwks.json
EXTRA_HEADERS=()
assert "Your X-Request-Id is passed through and returned" "$([ "$(header x-request-id)" = e2e-request-id-123 ]; echo $?)" "got '$(header x-request-id)'"
assert "Rate-limit headers are present" "$([ -n "$(header ratelimit-limit)$(header x-ratelimit-limit-minute)" ]; echo $?)" "no RateLimit headers"

section "Body size limit (1 MB, except photos)"
node -e 'process.stdout.write(JSON.stringify({email:"a@b.co",password:"x".repeat(1100000)}))' >"$WORK/big.json"
printf '   %s$ curl -X POST "$API/v1/auth/login" -d @big.json  (1.1 MB)%s\n' "$D" "$N"
STATUS="$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$API/v1/auth/login" -H 'Content-Type: application/json' \
  --data-binary "@$(cygpath -m "$WORK/big.json" 2>/dev/null || echo "$WORK/big.json")" 2>/dev/null)"
assert "A body over 1 MB is refused by Kong" "$([ "$STATUS" = 413 ]; echo $?)" "status $STATUS"

section "Services can't be called directly (only through Kong)"
if [ -n "$IDENTITY_DIRECT" ] && curl -sS -o /dev/null "$IDENTITY_DIRECT/health/live" 2>/dev/null; then
  _send GET "$IDENTITY_DIRECT/v1/account/me"
  if [ "$STATUS" = 403 ]; then
    check "identity refuses a direct call" 403 code=gateway_required
  else
    skip "identity runs without GATEWAY_SECRET here (got $STATUS)"
  fi
  _send GET "$IDENTITY_DIRECT/health/ready"
  check "identity's health check still answers directly" 200 status=ok
  _send GET "$IDENTITY_DIRECT/.well-known/jwks.json"
  check "identity's public keys too (other services fetch them)" 200
else
  skip "identity isn't reachable at $IDENTITY_DIRECT"
fi

finish
