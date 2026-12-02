#!/usr/bin/env bash
# Runs every end-to-end flow in order and prints one summary.
#
#   bash scripts/e2e/run-all.sh            # everything
#   bash scripts/e2e/run-all.sh 02 06      # only the flows whose names start with 02 and 06
#
# Kong allows 20 sign-in requests a minute per IP, so a full run pauses now and then; it takes
# a few minutes. Settings: see scripts/e2e/README.md.
set -uo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
export E2E_RESULTS
E2E_RESULTS="$(mktemp)"
trap 'rm -f "$E2E_RESULTS"' EXIT

scripts=()
for file in "$DIR"/[0-9][0-9]-*.sh; do
  name="$(basename "$file")"
  if [ "$#" -eq 0 ]; then scripts+=("$file"); continue; fi
  for wanted in "$@"; do [[ "$name" == "$wanted"* ]] && scripts+=("$file"); done
done

for file in "${scripts[@]}"; do bash "$file"; done

printf '\n\e[1m━━ Summary ━━\e[0m\n'
total_pass=0 total_fail=0 total_skip=0
while read -r name pass fail skipped; do
  mark=$([ "$fail" = 0 ] && printf '\e[32m✔\e[0m' || printf '\e[31m✘\e[0m')
  printf '  %s %-34s %3d passed  %3d failed  %3d skipped\n' "$mark" "${name%.sh}" "$pass" "$fail" "$skipped"
  total_pass=$((total_pass + pass)); total_fail=$((total_fail + fail)); total_skip=$((total_skip + skipped))
done <"$E2E_RESULTS"
printf '  %-36s %3d passed  %3d failed  %3d skipped\n' "Total" "$total_pass" "$total_fail" "$total_skip"
[ "$total_fail" = 0 ]
