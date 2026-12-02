#!/usr/bin/env bash
# Kept for convenience: runs every end-to-end flow. The flows live in scripts/e2e/ and can also
# be run one at a time, e.g. bash scripts/e2e/02-login.sh. See scripts/e2e/README.md.
exec bash "$(dirname "$0")/e2e/run-all.sh" "$@"
