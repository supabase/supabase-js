#!/usr/bin/env bash
# Generates a tsc trace for one fixture and analyzes it with @typescript/analyze-trace (pinned).
# Run separately from measurement runs (tracing slows tsc).
# Usage: bench/types/trace.sh <fixture> [version ...]   (default versions: 6.0 7.1.0-beta)
# Output: ${TYPE_PERF_RESULTS_DIR:-~/.cache/type-perf-results}/traces/<fixture>-<version>/{trace.json,types*.json,analyze.txt,hot-types.txt}
set -u
here="$(cd "$(dirname "$0")" && pwd)"
fixture="${1:?fixture name}"; shift
versions=("$@"); [ ${#versions[@]} -eq 0 ] && versions=(6.0 7.1.0-beta)
root="${TS_VERSIONS_DIR:-$HOME/.cache/ts-versions}"
out="${TYPE_PERF_RESULTS_DIR:-$HOME/.cache/type-perf-results}/traces"
ANALYZE="@typescript/analyze-trace@0.11.0"
[ -d "$here/generated/$fixture" ] || node "$here/gen.mjs" >/dev/null
for v in "${versions[@]}"; do
  tsc="$root/$v/node_modules/.bin/tsc"
  dest="$out/$fixture-$v"; rm -rf "$dest"; mkdir -p "$dest"
  extra=(); [ "${v%%.*}" -ge 7 ] && extra=(--checkers 1)
  echo "== $v $fixture"
  "$tsc" -p "$here/generated/$fixture" --generateTrace "$dest" "${extra[@]}" >"$dest/tsc.txt" 2>&1 || true
  if [ ! -s "$dest/trace.json" ]; then echo "no trace.json produced by $v (see $dest/tsc.txt)"; head -3 "$dest/tsc.txt"; continue; fi
  npx --yes "$ANALYZE" "$dest" --forceMillis 50 --skipMillis 0 >"$dest/analyze.txt" 2>&1 \
    || echo "analyze-trace failed on $v output (see $dest/analyze.txt)"
  node "$here/trace-hot.mjs" "$dest" 10 >"$dest/hot-types.txt" 2>&1
  echo "analysis: $dest/analyze.txt  hot types: $dest/hot-types.txt"
done
