# Type-performance tooling

Scripts that measure how expensive `select()` result inference is, and where it stops working.
Nothing here runs in CI or ships in the package.

TypeScript versions live outside the repo, one per directory:

```sh
npm i typescript@7.0.2 --prefix ~/.cache/ts-versions/7.0.2
```

Set `TS_VERSIONS_DIR` to use another location. The scripts expect `4.7`, `5.5`, `6.0`, `7.0.2` and
`7.1.0-beta` by default.

## TS 7 lane

`tsconfig.ts7.json` type-checks `src` and `test` with plain `tsc` (TS 7 has no tstyche target).
`relationship-order-contract.test-d.ts` is excluded because it pins a foreign key choice that follows
type creation order, and TS 7 does not follow it.

```sh
pnpm --filter @supabase/postgrest-js test:types:ts7
# or one version:
~/.cache/ts-versions/7.0.2/node_modules/.bin/tsc -p tsconfig.ts7.json --noEmit --checkers 1
```

## Instantiation benchmark (`bench/types`)

`gen.mjs` writes fixtures (long selects, hub fan-in, aggregates and casts, and more) and `run.mjs`
compiles them with `tsc --extendedDiagnostics`. It reports instantiations, types, memory and check
time (median of `--runs`).

```sh
node bench/types/run.mjs --label mine --versions 5.5,6.0 --set core
node bench/types/run.mjs --label mine --validate     # exact result-type assertions, untimed
node bench/types/compare.mjs <labelA> <labelB>       # per-fixture delta in %
bench/types/vs-base.sh [base-ref]                    # base vs HEAD in a temporary worktree
bench/types/trace.sh / trace-hot.mjs                 # find the hot types in a --generateTrace output
```

Results go to `~/.cache/type-perf-results/<label>/`. Instantiation counts are exact on TS 4.7 to 6.0.
On TS 7 they jitter by a few percent; run with `--checkers 1`.

## TS2589 boundary

`bench/ts2589-boundary.mjs` finds, per TypeScript version, the smallest N at which a generated select
fails, for N aliased fields, N nested embeds and N identical embeds at one level. It fails on any other
diagnostic.

```sh
node bench/ts2589-boundary.mjs --versions 5.5,6.0
```

## Probe sweep

`bench/probe/sweep.mjs` compares the inferred types of two revisions of `src/` over a generated set
of select queries (flat, nested, spread, unions, duplicate embeds) on each TypeScript version. Use it
to show that a type-level refactor changes no result type.

```sh
node bench/probe/sweep.mjs /tmp/sweep --base origin/master --versions 5.5,7.0.2
```
