#!/usr/bin/env node
// Prints per-fixture delta % (B vs A) for instantiations, types, memory and check time.
// Refuses to compare lanes whose exact compiler version, checker mode or fixture hash differ, and excludes
// INVALID lanes (nonzero exit, errors, missing metrics, unstable counts) from the deltas, listing them instead.
// Usage: node bench/types/compare.mjs <labelA> <labelB> [--version 6.0]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const [a, b, ...rest] = process.argv.slice(2)
if (!a || !b) {
  console.error('usage: compare.mjs <labelA> <labelB> [--version v]')
  process.exit(2)
}
const vi = rest.indexOf('--version')
const onlyVersion = vi >= 0 ? rest[vi + 1] : null
const root =
  process.env.TYPE_PERF_RESULTS_DIR ?? path.join(os.homedir(), '.cache/type-perf-results')
const load = (l) => JSON.parse(fs.readFileSync(path.join(root, l, 'results.json'), 'utf8')).results
const A = load(a)
const B = load(b)
const pct = (x, y) => (x ? `${(((y - x) / x) * 100).toFixed(1).replace(/^(\d)/, '+$1')}%` : 'n/a')
const rows = []
const invalid = []
const mismatches = []
for (const rb of B) {
  if (onlyVersion && rb.version !== onlyVersion) continue
  const ra = A.find((r) => r.fixture === rb.fixture && r.version === rb.version)
  if (!ra) continue
  const lane = `${rb.version} ${rb.fixture}`
  for (const k of ['tscVersion', 'checkerMode', 'fixtureHash']) {
    if (ra[k] === undefined || rb[k] === undefined)
      mismatches.push(`${lane}: ${k} missing (re-run with the current run.mjs)`)
    else if (ra[k] !== rb[k])
      mismatches.push(`${lane}: ${k} differs (${a}=${ra[k]}, ${b}=${rb[k]})`)
  }
  if (!ra.valid || !rb.valid) {
    for (const [l, r] of [
      [a, ra],
      [b, rb],
    ])
      if (!r.valid)
        invalid.push(
          `${lane} [${l}]: ${r.invalidReasons.join('; ')}${r.firstDiagnostic ? ' | ' + r.firstDiagnostic : ''}`
        )
    rows.push([
      rb.version,
      rb.fixture,
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      `INVALID ${[!ra.valid && 'A', !rb.valid && 'B'].filter(Boolean).join('+')}`,
    ])
    continue
  }
  rows.push([
    rb.version,
    rb.fixture,
    ra.instantiations,
    rb.instantiations,
    pct(ra.instantiations, rb.instantiations),
    pct(ra.types, rb.types),
    pct(ra.memoryK, rb.memoryK),
    `${ra.checkTime.toFixed(2)}s`,
    `${rb.checkTime.toFixed(2)}s`,
    pct(ra.checkTime, rb.checkTime),
    [ra.jitter && 'jitter A', rb.jitter && 'jitter B'].filter(Boolean).join('+'),
  ])
}
if (mismatches.length) {
  console.error(`refusing to compare ${a} vs ${b}: lanes are not comparable`)
  for (const m of mismatches.slice(0, 20)) console.error(`  ${m}`)
  if (mismatches.length > 20) console.error(`  ... ${mismatches.length - 20} more`)
  process.exit(1)
}
const head = [
  'version',
  'fixture',
  `inst ${a}`,
  `inst ${b}`,
  'd inst',
  'd types',
  'd mem',
  'time A',
  'time B',
  'd time',
  'notes',
]
const all = [head, ...rows].map((r) => r.map(String))
const w = head.map((_, i) => Math.max(...all.map((r) => r[i].length)))
for (const r of all)
  console.log(
    r
      .map((c, i) => c.padEnd(w[i]))
      .join('  ')
      .trimEnd()
  )
if (invalid.length) {
  console.log(`\nInvalid lanes (excluded from deltas):`)
  for (const l of invalid) console.log(`  ${l}`)
}
