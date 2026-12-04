#!/usr/bin/env bash
# Checks that each service's Docker image would have every package it needs, without Docker:
# it copies what the Dockerfile copies (package.json files, then dist folders), installs the
# production dependencies the same way, and loads the service. A missing COPY line fails here
# instead of on Render ("Cannot find module '@ryh/…'").
#
#   pnpm build && bash scripts/check-images.sh            # every service
#   bash scripts/check-images.sh video commerce           # some
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
services=("$@")
if [ ${#services[@]} -eq 0 ]; then
  for dockerfile in "$root"/apps/*/Dockerfile; do
    name="$(basename "$(dirname "$dockerfile")")"
    [ "$name" = gateway ] || services+=("$name")
  done
fi

failed=0
for svc in "${services[@]}"; do
  dockerfile="$root/apps/$svc/Dockerfile"
  sim="$(mktemp -d)"
  cp "$root"/package.json "$root"/pnpm-lock.yaml "$root"/pnpm-workspace.yaml "$root"/.npmrc "$sim"/
  # Stage 2 (deps): the package.json files it copies, then a production install.
  while read -r _ src dst; do
    mkdir -p "$sim/$dst" && cp "$root/$src" "$sim/$dst"
  done < <(grep -E '^COPY (apps|packages)/[a-z-]+/package.json' "$dockerfile")
  if ! (cd "$sim" && pnpm install --frozen-lockfile --prod --ignore-scripts --filter "@ryh/$svc..." >"$sim/install.log" 2>&1); then
    echo "✘ $svc: production install failed"; tail -5 "$sim/install.log"; failed=1; continue
  fi
  # Stage 3 (runtime): the built folders it copies.
  while read -r src dst; do
    mkdir -p "$sim/$(dirname "$dst")" && cp -r "$root/$src" "$sim/$dst"
  done < <(grep -E '^COPY --from=build .* /repo/' "$dockerfile" | sed -E 's|.*/repo/([^ ]+) ([^ ]+)$|\1 \2|')

  # Load it: with no settings it must stop at config validation, not at a missing module.
  output="$(cd "$sim" && env -i PATH="$PATH" timeout 20 node "apps/$svc/dist/main.js" 2>&1 || true)"
  if grep -q "Cannot find module" <<<"$output"; then
    echo "✘ $svc: $(grep -m1 -o "Cannot find module '[^']*'" <<<"$output") (add it to apps/$svc/Dockerfile)"
    failed=1
  else
    echo "✔ $svc"
  fi
  rm -rf "$sim"
done
exit $failed
