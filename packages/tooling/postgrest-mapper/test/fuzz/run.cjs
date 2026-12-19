#!/usr/bin/env node
// pnpm fuzz --family grouping|conversions|joins|exotic|embeds|routines|all --seed <n> --cases <n>
// pnpm fuzz --family ... --seed <n> --cases <n> --qualify   (qualification: no shrinking, so nothing is lost in a shrink
//   evaluation; the retained instances are the whole record; nullability families only)
// pnpm fuzz --replay <findings.jsonl> [--replay-seeds <n>,<n>]
//
// Environment: FUZZ_DB_URL (default postgres://postgres:postgres@127.0.0.1:54399/postgres), FUZZ_REST_CONTAINER (the
// PostgREST container that shares the database's network, default pg-fuzz-rest), FUZZ_OUT (findings directory,
// default test/fuzz/findings), FUZZ_SHRINK_BUDGET (default 80), FUZZ_MAX_SHRINKS (default 3), FUZZ_DEBUG (print every
// query and the mapper's verdict)
const { spawnSync } = require('node:child_process')
const { join } = require('node:path')

const args = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback
}
const seed = Number(arg('seed', '1'))
const cases = Number(arg('cases', '100'))
const family = arg('family', 'grouping')
const replay = arg('replay', '')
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
    family === 'embeds'
      ? 'embeds\\.fuzz'
      : family === 'routines'
        ? 'routines\\.fuzz'
        : family === 'all'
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
