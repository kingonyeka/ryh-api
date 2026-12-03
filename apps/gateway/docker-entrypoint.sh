#!/bin/sh
# Fills in kong.template.yml from environment variables, then starts Kong as usual.
set -eu

: "${IDENTITY_URL:?IDENTITY_URL is required, e.g. http://host.docker.internal:3001}"
: "${CORS_ORIGINS:?CORS_ORIGINS is required, e.g. http://localhost:3000}"
: "${GATEWAY_SECRET:?GATEWAY_SECRET is required (the shared secret Kong sends to services)}"
# Services that aren't deployed everywhere yet get an address that never answers, so Kong still
# starts; their routes reply 502/503 until the real URL is set.
: "${VIDEO_URL:=http://video.invalid}"
: "${COMMS_URL:=http://comms.invalid}"
: "${COMMERCE_URL:=http://commerce.invalid}"
: "${CONSULTATION_URL:=http://consultation.invalid}"

# The secret is placed inside the config as-is, so only allow safe characters (base64/base64url).
case "$GATEWAY_SECRET" in
  *[!A-Za-z0-9+/=_-]*) echo "GATEWAY_SECRET may only contain letters, digits and + / = _ -" >&2; exit 1 ;;
esac
if [ "${#GATEWAY_SECRET}" -lt 32 ]; then
  echo "GATEWAY_SECRET must be at least 32 characters" >&2; exit 1
fi

# "https://a.com, https://b.com" -> https://a.com', 'https://b.com (the template adds the outer quotes)
origins=$(printf '%s' "$CORS_ORIGINS" | tr -d " '" | sed "s/,/', '/g")

sed -e "s|\${IDENTITY_URL}|${IDENTITY_URL}|g" \
  -e "s|\${VIDEO_URL}|${VIDEO_URL}|g" \
  -e "s|\${COMMS_URL}|${COMMS_URL}|g" \
  -e "s|\${COMMERCE_URL}|${COMMERCE_URL}|g" \
  -e "s|\${CONSULTATION_URL}|${CONSULTATION_URL}|g" \
  -e "s|\${CORS_ORIGINS}|${origins}|g" \
  -e "s|\${GATEWAY_SECRET}|${GATEWAY_SECRET}|g" \
  /kong/kong.template.yml > /tmp/kong.yml

export KONG_DECLARATIVE_CONFIG=/tmp/kong.yml
exec /docker-entrypoint.sh "$@"
