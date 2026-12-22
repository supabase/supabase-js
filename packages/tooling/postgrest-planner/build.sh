#!/usr/bin/env bash
# Builds postgrest-planner.wasm: a WASI reactor over the upstream PostgREST v16.8 library.
#
# Self-contained: the small inputs are vendored under wasm/ (see the README), the large ones are downloaded at pinned
# versions and verified (PostgREST by git commit, Hackage tarballs and the PostgreSQL source by sha256), and the
# toolchain comes from a pinned ghc-wasm-meta flake (needs nix). Output: dist/postgrest-planner.wasm
#
#   ./build.sh [-j N] [cabal build args...]
#
# Overrides: GHC_WASM (a built toolchain, skips nix), CABAL_DIR (cabal store), PLANNER_WORK (work tree).
# REBUILD_SRC=1 re-extracts PostgREST, REBUILD_LIBPQ=1 rebuilds libpq.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
VENDORED=$HERE/wasm

POSTGREST_TAG=v16.8
POSTGREST_COMMIT=c1ea2f684ac2a8c7b7820a3462bc0e2fcef6f11f
POSTGREST_URL=https://github.com/PostgREST/postgrest.git
GHC_WASM_FLAKE='gitlab:haskell-wasm/ghc-wasm-meta/8079eb96bbc63823d99ad8acaff0765532625474?host=gitlab.haskell.org#all_9_10'

export GHC_WASM=${GHC_WASM:-$HERE/.tools/ghc-wasm-9_10}
export CABAL_DIR=${CABAL_DIR:-$HERE/.tools/cabal-wasm}
DIST=$HERE/dist
WORK=${PLANNER_WORK:-$DIST/work}
LIBPQ=$WORK/libpq
mkdir -p "$WORK"

sha256() { shasum -a 256 "$@" | cut -d' ' -f1; }

# 0. Toolchain: wasm GHC, cabal, wasi-sdk clang and binaryen, from the pinned flake.
if [ ! -x "$GHC_WASM/bin/wasm32-wasi-ghc" ]; then
	command -v nix > /dev/null || { echo "no wasm toolchain at $GHC_WASM and no nix to build it" >&2; exit 1; }
	mkdir -p "$(dirname "$GHC_WASM")"
	nix --extra-experimental-features 'nix-command flakes' build "$GHC_WASM_FLAKE" -o "$GHC_WASM"
fi
export PATH="$GHC_WASM/bin:$LIBPQ/bin:$PATH"
# A macOS dev shell exports SDKROOT/CPATH/LIBRARY_PATH for the host SDK, which breaks every wasm C compile.
unset SDKROOT C_INCLUDE_PATH CPLUS_INCLUDE_PATH OBJC_INCLUDE_PATH
# GHC resolves a package's extra-libraries for Template Haskell through LIBRARY_PATH; lib-th holds the empty libpq.so
# the loader needs, while linking keeps picking libpq.a from the package library-dir.
export LIBRARY_PATH="$LIBPQ/lib-th"
# wasi-libc hides the BSD socket, netdb and getrandom surface; the shim headers restore the declarations.
export CPATH="$VENDORED/shim/include"
# postgresql-libpq-configure asks pkg-config before pg_config; restrict it to our libpq so a host one is never picked up.
export PKG_CONFIG_LIBDIR="$LIBPQ/lib/pkgconfig"
unset PKG_CONFIG_PATH

# 1. Client-only libpq; a no-op while its input stamp is unchanged.
GHC_WASM=$GHC_WASM PGSRC_ROOT=$WORK/pgsrc LIBPQ_OUT=$LIBPQ "$VENDORED/libpq/build.sh"

# 2. PostgREST v16.8 sources: the wasi patch (needed so the library compiles for wasi at all), then our export-list
#    patches (patches/*.patch, empty set if none). Git checks the commit hash, so the fetch is verified by its pin.
#    Re-extracted only when the commit or a patch changes (or REBUILD_SRC=1), so unchanged modules are not recompiled.
REPO=$WORK/postgrest.git
if ! git -C "$REPO" cat-file -e "$POSTGREST_COMMIT^{commit}" 2> /dev/null; then
	rm -rf "$REPO"
	git init --quiet --bare "$REPO"
	git -C "$REPO" fetch --quiet --depth 1 "$POSTGREST_URL" "$POSTGREST_COMMIT"
fi
SRC=$WORK/postgrest-src
SRC_STAMP=$({
	echo "$POSTGREST_COMMIT"
	for p in "$VENDORED"/patches/*.patch "$HERE"/patches/*.patch; do
		if [ -e "$p" ]; then sha256 "$p"; fi
	done
} | sha256)
if [ "$(cat "$SRC/.ready" 2> /dev/null)" != "$SRC_STAMP" ] || [ -n "${REBUILD_SRC:-}" ]; then
	rm -rf "$SRC"
	mkdir -p "$SRC"
	git -C "$REPO" archive "$POSTGREST_COMMIT" | tar -x -C "$SRC"
	for p in "$VENDORED"/patches/*.patch "$HERE"/patches/*.patch; do
		[ -e "$p" ] || continue
		patch -d "$SRC" -p1 -s < "$p"
	done
	echo "$SRC_STAMP" > "$SRC/.ready"
fi

# 3. Patched Hackage dependencies, downloaded and checked against SHA256SUMS.
FORKS=$WORK/forks
TARBALLS=$WORK/tarballs
mkdir -p "$FORKS" "$TARBALLS"
{
	cat "$VENDORED/cabal.project.wasi"
	echo "packages: postgrest-src/postgrest.cabal"
	echo "packages: $HERE/haskell"
	# Cabal does not track libpq.a; a changed flag is what makes it relink the reactor against a rebuilt one.
	echo "package postgrest-planner"
	echo "  ghc-options: -optl-Wl,--build-id=0x$(cut -c1-32 "$LIBPQ/.stamp")"
} > "$WORK/cabal.project"
for p in "$VENDORED"/patches/hackage/*.patch; do
	name=$(basename "$p" .patch)
	tarball=$TARBALLS/$name.tar.gz
	sums=$(grep " $name.tar.gz\$" "$VENDORED/patches/hackage/SHA256SUMS")
	stamp=$(printf '%s\n%s\n' "$sums" "$(sha256 "$p")" | sha256)
	if [ "$(cat "$FORKS/$name/.patched" 2> /dev/null)" != "$stamp" ]; then
		rm -rf "${FORKS:?}/$name"
		[ -f "$tarball" ] || curl -fsSL -o "$tarball" "https://hackage.haskell.org/package/$name/$name.tar.gz"
		(cd "$TARBALLS" && echo "$sums" | shasum -a 256 -c -)
		tar -x -C "$FORKS" -f "$tarball"
		patch -d "$FORKS/$name" -p1 -s < "$p"
		echo "$stamp" > "$FORKS/$name/.patched"
	fi
	echo "packages: forks/$name" >> "$WORK/cabal.project"
done

# 4. Build info (upstream tag + commit) compiled into the module, rewritten only when it changes.
BI=$HERE/haskell/src/Planner/BuildInfo.hs
BI_TMP=$(mktemp)
cat > "$BI_TMP" << BUILDINFO
-- Generated by build.sh, do not edit.
module Planner.BuildInfo (pgrstTag, pgrstCommit) where

pgrstTag, pgrstCommit :: String
pgrstTag = "$POSTGREST_TAG"
pgrstCommit = "$POSTGREST_COMMIT"
BUILDINFO
if cmp -s "$BI_TMP" "$BI"; then rm -f "$BI_TMP"; else mv "$BI_TMP" "$BI"; fi

# 5. Build the reactor. A fresh CABAL_DIR has no package index; `update` fetches it (index-state in the project file
#    pins what the build resolves against).
cd "$WORK"
wasm32-wasi-cabal update
wasm32-wasi-cabal build exe:postgrest-planner --keep-going "$@"
BIN=$(wasm32-wasi-cabal list-bin exe:postgrest-planner)
mkdir -p "$DIST"
cp "$BIN" "$DIST/postgrest-planner.raw.wasm"
# -Os roughly halves the module; the feature list is the one wasm32-wasi-ghc emits (all-features would write the
# compact-imports encoding, which wasmtime rejects).
wasm-opt -Os --strip-debug \
	--enable-bulk-memory --enable-bulk-memory-opt --enable-call-indirect-overlong --enable-extended-const \
	--enable-multivalue --enable-mutable-globals --enable-nontrapping-float-to-int \
	--enable-reference-types --enable-sign-ext --enable-simd \
	"$BIN" -o "$DIST/postgrest-planner.wasm"
ls -l "$DIST"/postgrest-planner*.wasm
