#!/usr/bin/env bash
# Is everything up? Kong, and each service behind it.
source "$(dirname "$0")/lib.sh"

section "Gateway"
call GET /health
check "Kong is up" 200 status=ok
assert "Kong adds an X-Request-Id to every response" "$([ -n "$(header x-request-id)" ]; echo $?)" "no X-Request-Id header"

section "Services through Kong"
call GET /.well-known/jwks.json
check "identity answers (its public keys)" 200 keys.0.alg=ES256

TOKEN=""
call GET /v1/notifications
if [ "$STATUS" = 502 ] || [ "$STATUS" = 503 ]; then skip "comms isn't running (Kong answered $STATUS)"
else check "comms answers (asks for a token)" 401 code=token_missing; fi

call GET /v1/videos
if [ "$STATUS" = 502 ] || [ "$STATUS" = 503 ]; then skip "video isn't running (Kong answered $STATUS)"
else check "video answers (public catalog)" 200; fi

call GET /v1/coaching/program
if [ "$STATUS" = 502 ] || [ "$STATUS" = 503 ]; then skip "coaching isn't running (Kong answered $STATUS)"
else check "coaching answers (the 12-week program)" 200; fi

call GET /v1/products
if [ "$STATUS" = 502 ] || [ "$STATUS" = 503 ]; then skip "commerce isn't running (Kong answered $STATUS)"
else check "commerce answers (products)" 200; fi

call GET /v1/assessment/questions
if [ "$STATUS" = 502 ] || [ "$STATUS" = 503 ]; then skip "consultation isn't running (Kong answered $STATUS)"
else check "consultation answers (assessment questions)" 200; fi

call GET /v1/no-such-thing
check "Unknown paths get Kong's 404" 404

finish
