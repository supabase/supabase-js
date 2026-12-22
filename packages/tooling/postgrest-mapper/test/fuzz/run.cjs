#!/usr/bin/env node
// pnpm fuzz --family grouping|conversions|joins|exotic|embeds|routines|all --seed <n> --cases <n>
// pnpm fuzz --family ... --seed <n> --cases <n> --qualify   (qualification: no shrinking, so nothing is lost in a shrink
//   evaluation; the retained instances are the whole record; nullability families only)
// pnpm fuzz --replay <findings.jsonl> [--replay-seeds <n>,<n>]
//
// A replay runs the counterexamples of every family in the file (all lines are format 1: `family`, `replay`, `control`)
// against the mapper as it is now, each family's runner taking its own lines, and prints SAME, GONE or CHANGED per
// counterexample; CHANGED (or a case that cannot run) fails the run.
//
// The fuzzer only runs against its own containers, and refuses anything else before the first statement: the database
// container `pg-fuzz-db` (FUZZ_DB_CONTAINER) publishing the port of FUZZ_DB_URL on this machine, and `pg-fuzz-rest`
// sharing its network. Each run drops only its own schemas (`fz<family><seed>x<run id>_<n>`).
//
// Environment: FUZZ_DB_URL (default postgres://postgres:postgres@127.0.0.1:54399/postgres), FUZZ_DB_CONTAINER (default
// pg-fuzz-db), FUZZ_REST_CONTAINER (the PostgREST container that shares the database's network, default
// pg-fuzz-rest), FUZZ_CONTROL=1 (embeds and routines: the positive control of the oracle), FUZZ_OUT (findings directory,
// default test/fuzz/findings), FUZZ_SHRINK_BUDGET (default 80), FUZZ_MAX_SHRINKS (default 3), FUZZ_DEBUG (print every
// query and the mapper's verdict)
const { spawnSync } = require('node:child_process')
const { existsSync } = require('node:fs')
const { join, resolve } = require('node:path')

const args = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback
}
const seed = Number(arg('seed', '1'))
const cases = Number(arg('cases', '100'))
const family = arg('family', 'grouping')
const replay = arg('replay', '') ? resolve(arg('replay', '')) : ''
if (
  !Number.isInteger(seed) ||
  !Number.isInteger(cases) ||
  cases < 1 ||
  !['grouping', 'conversions', 'joins', 'exotic', 'embeds', 'routines', 'all'].includes(family)
) {
  console.error(
    'usage: pnpm fuzz --family grouping|conversions|joins|exotic|embeds|routines|all --seed <n> --cases <n> | --replay <jsonl>'
  )
  process.exit(2)
}
if (replay && !existsSync(replay)) {
  console.error(`no such findings file: ${replay}`)
  process.exit(2)
}
const root = join(__dirname, '..', '..')
const result = spawnSync(
  process.execPath,
  [
    join(root, 'node_modules', 'jest', 'bin', 'jest.js'),
    '-c',
    join(__dirname, 'jest.config.js'),
    '--silent=false',
    '--runInBand',
    // the embeds and routines families have a file of their own; `all` runs the three files, one after the other
    // a replay goes to the three runners: each replays the lines of its own family
    family === 'embeds' && !replay
      ? 'embeds\\.fuzz'
      : family === 'routines' && !replay
        ? 'routines\\.fuzz'
        : family === 'all' || replay
          ? 'nullability\\.fuzz|embeds\\.fuzz|routines\\.fuzz'
          : 'nullability\\.fuzz',
  ],
  {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      FUZZ_SEED: String(seed),
      FUZZ_CASES: String(cases),
      FUZZ_FAMILY: family,
      ...(args.includes('--qualify') ? { FUZZ_QUALIFY: '1' } : {}),
      ...(replay ? { FUZZ_REPLAY: replay } : {}),
      ...(arg('replay-seeds', '') ? { FUZZ_REPLAY_SEEDS: arg('replay-seeds', '') } : {}),
    },
  }
)
process.exit(result.status ?? 1)
