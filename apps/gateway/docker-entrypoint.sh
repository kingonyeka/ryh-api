#!/bin/sh
# Fills in kong.template.yml from environment variables, then starts Kong as usual.
set -eu

: "${IDENTITY_URL:?IDENTITY_URL is required, e.g. http://host.docker.internal:3001}"
: "${CORS_ORIGINS:?CORS_ORIGINS is required, e.g. http://localhost:3000}"

# "https://a.com, https://b.com" -> https://a.com', 'https://b.com (the template adds the outer quotes)
origins=$(printf '%s' "$CORS_ORIGINS" | tr -d " '" | sed "s/,/', '/g")

sed -e "s|\${IDENTITY_URL}|${IDENTITY_URL}|g" \
  -e "s|\${CORS_ORIGINS}|${origins}|g" \
  /kong/kong.template.yml > /tmp/kong.yml

export KONG_DECLARATIVE_CONFIG=/tmp/kong.yml
exec /docker-entrypoint.sh "$@"