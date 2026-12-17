#!/usr/bin/env node
// pnpm fuzz:grouping --seed <n> --cases <n>
//
// Environment: FUZZ_DB_URL (default postgres://postgres:postgres@127.0.0.1:54399/postgres), FUZZ_REST_CONTAINER (the
// PostgREST container that shares the database's network, default pg-fuzz-grouping-rest), FUZZ_OUT (findings
// directory, default test/fuzz/findings), FUZZ_SHRINK_BUDGET (default 120)
const { spawnSync } = require('node:child_process')
const { join } = require('node:path')

const args = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback
}
const seed = Number(arg('seed', '1'))
const cases = Number(arg('cases', '100'))
if (!Number.isInteger(seed) || !Number.isInteger(cases) || cases < 1) {
  console.error('usage: pnpm fuzz:grouping --seed <n> --cases <n>')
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
  ],
  {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, FUZZ_SEED: String(seed), FUZZ_CASES: String(cases) },
  }
)
process.exit(result.status ?? 1)
