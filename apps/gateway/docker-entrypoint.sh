#!/bin/sh
# Fills in kong.template.yml from environment variables, then starts Kong as usual.
set -eu

: "${IDENTITY_URL:?IDENTITY_URL is required, e.g. http://host.docker.internal:3001}"

sed -e "s|\${IDENTITY_URL}|${IDENTITY_URL}|g" \
  /kong/kong.template.yml > /tmp/kong.yml

export KONG_DECLARATIVE_CONFIG=/tmp/kong.yml
exec /docker-entrypoint.sh "$@"