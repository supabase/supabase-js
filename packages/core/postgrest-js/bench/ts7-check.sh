#!/usr/bin/env bash
# Type-check the postgrest-js tests with plain tsc on the TS 7 lines.
# Versions live outside the repo: ${TS_VERSIONS_DIR:-$HOME/.cache/ts-versions}/<version>/node_modules/.bin/tsc
# (install one with: npm i typescript@7.0.2 --prefix ~/.cache/ts-versions/7.0.2)
# Usage: bench/ts7-check.sh [version ...]   (default: 7.0.2 7.1.0-beta)
set -u
cd "$(dirname "$0")/.."
root="${TS_VERSIONS_DIR:-$HOME/.cache/ts-versions}"
out="${TYPE_PERF_RESULTS_DIR:-}"
versions=("$@")
[ ${#versions[@]} -eq 0 ] && versions=(7.0.2 7.1.0-beta)
status=0
for v in "${versions[@]}"; do
  tsc="$root/$v/node_modules/.bin/tsc"
  if [ ! -x "$tsc" ]; then echo "missing: $tsc" >&2; status=1; continue; fi
  echo "== $v: $("$tsc" --version)"
  log=$("$tsc" -p tsconfig.ts7.json --noEmit 2>&1)
  rc=$?
  echo "$log"
  [ -n "$out" ] && { mkdir -p "$out"; { "$tsc" --version; echo "$log"; echo "exit=$rc"; } > "$out/ts7-check-$v.txt"; }
  echo "== $v: exit $rc"
  [ $rc -ne 0 ] && status=1
done
exit $status
