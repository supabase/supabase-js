#!/usr/bin/env bash
# Compares the core fixture set at HEAD against another git ref (default: merge-base with origin/master).
# Creates a temporary worktree at <base-ref>, copies this bench/types generator into it, runs the core set
# there and at HEAD, and prints the per-fixture deltas. The worktree is removed on exit.
# Usage: bench/types/vs-base.sh [base-ref] [-- run.mjs options, e.g. --versions 6.0,7.1.0-beta --runs 3]
# Env: LABEL_PREFIX (default "vs"), TYPE_PERF_RESULTS_DIR, TS_VERSIONS_DIR
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
pkg="$(cd "$here/../.." && pwd)"
repo="$(git -C "$pkg" rev-parse --show-toplevel)"
rel="${pkg#"$repo"/}"
base="${1:-$(git -C "$repo" merge-base HEAD origin/master)}"
[ $# -gt 0 ] && shift
[ "${1:-}" = "--" ] && shift
extra=("$@")
[ ${#extra[@]} -eq 0 ] && extra=(--versions 6.0,7.1.0-beta)
short="$(git -C "$repo" rev-parse --short "$base")"
prefix="${LABEL_PREFIX:-vs}"
wt="$(mktemp -d "${TMPDIR:-/tmp}/type-perf-base.XXXXXX")"
cleanup() { git -C "$repo" worktree remove --force "$wt" >/dev/null 2>&1 || rm -rf "$wt"; }
trap cleanup EXIT
git -C "$repo" worktree add --detach "$wt" "$base" >/dev/null
mkdir -p "$wt/$rel/bench/types"
cp "$here/gen.mjs" "$here/run.mjs" "$wt/$rel/bench/types/"
# the base needs dependencies only for tsc to resolve imports; reuse the HEAD node_modules via symlinks
for d in "$repo/node_modules" "$pkg/node_modules"; do
  [ -e "$d" ] && ln -s "$d" "$wt/${d#"$repo"/}" 2>/dev/null || true
done
echo "== base $short"
(cd "$wt/$rel" && node bench/types/run.mjs --label "$prefix-base-$short" --set core "${extra[@]}")
echo "== head $(git -C "$repo" rev-parse --short HEAD)"
(cd "$pkg" && node bench/types/run.mjs --label "$prefix-head-$(git -C "$repo" rev-parse --short HEAD)" --set core "${extra[@]}")
echo "== delta (base -> head)"
node "$here/compare.mjs" "$prefix-base-$short" "$prefix-head-$(git -C "$repo" rev-parse --short HEAD)"
