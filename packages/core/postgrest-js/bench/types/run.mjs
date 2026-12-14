#!/usr/bin/env node
// Runs every fixture x TS version with `tsc --extendedDiagnostics` (clean, non-incremental) and records
// Instantiations, Types, Memory used and Check time. Time = median of --runs; counts must match across runs.
// A lane (fixture x version) is INVALID when any sample exits nonzero, reports an error (fixture or src), lacks a
// metric, or the counts differ between samples; the first diagnostic is kept and invalid lanes never feed a delta.
// Exception: TS 7.0.x counts vary between identical runs (compiler nondeterminism, gone in 7.1), so a 7.0.x lane
// whose counts differ by at most max(150, 0.25%) is valid, marked "jitter", and reports the median counts.
// --validate is a separate untimed pass: it compiles validate.ts (the same queries plus exact
// expectType<TypeEqual<...>> assertions) once per lane, so a silent fallback to error/any/intersection fails.
// Usage: node bench/types/run.mjs --label <name> [--versions 4.7,5.5,6.0,7.0.2,7.1.0-beta] [--set core,pr2990,stage[,ab]]
//        [--only a,b] [--runs 3] [--checkers 1|default] [--parallel-info] [--no-gen] [--validate]
// Results: ~/.cache/type-perf-results/<label>/results.{json,md} (or validate.{json,md})
//          (override root with TYPE_PERF_RESULTS_DIR)
// TS installs: ${TS_VERSIONS_DIR:-~/.cache/ts-versions}/<version>/node_modules/.bin/tsc
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const argv = process.argv.slice(2)
const flag = (n) => argv.includes(`--${n}`)
const opt = (n, d) => {
  const i = argv.indexOf(`--${n}`)
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d
}
const label = opt('label')
if (!label) {
  console.error('missing --label')
  process.exit(2)
}
const validate = flag('validate')
const versions = opt('versions', '4.7,5.5,6.0,7.0.2,7.1.0-beta').split(',')
const sets = opt('set', 'core,pr2990,stage')
const only = opt('only')
const runs = Number(opt('runs', '3'))
const checkers = opt('checkers', '1')
const tsRoot = process.env.TS_VERSIONS_DIR ?? path.join(os.homedir(), '.cache/ts-versions')
const outRoot =
  process.env.TYPE_PERF_RESULTS_DIR ?? path.join(os.homedir(), '.cache/type-perf-results')
const outDir = path.join(outRoot, label)
fs.mkdirSync(outDir, { recursive: true })

if (!flag('no-gen')) {
  const g = spawnSync(
    'node',
    [path.join(here, 'gen.mjs'), '--set', sets, ...(only ? ['--only', only] : [])],
    { stdio: 'inherit' }
  )
  if (g.status !== 0) process.exit(1)
}
const genDir = path.join(here, 'generated')
const manifest = JSON.parse(fs.readFileSync(path.join(genDir, 'manifest.json'), 'utf8'))
const major = (v) => Number(v.split('.')[0])
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const sha = (...files) => {
  const h = crypto.createHash('sha256')
  for (const f of files) h.update(fs.readFileSync(f))
  return h.digest('hex').slice(0, 12)
}
const isFixtureFile = (l) => /(^|\/)(fixture|validate)\.ts\(/.test(l)
const shorten = (l) => l.replace(/^.*generated\//, '').slice(0, 260)

function once(tsc, version, dir, tsconfigName, extra, diagnostics) {
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, tsconfigName), 'utf8'))
  if (major(version) < 5) cfg.compilerOptions.moduleResolution = 'node'
  const cfgPath = path.join(dir, `tsconfig.v${version}.json`)
  fs.writeFileSync(cfgPath, JSON.stringify(cfg))
  const t0 = Date.now()
  const r = spawnSync(
    tsc,
    ['-p', cfgPath, ...(diagnostics ? ['--extendedDiagnostics'] : []), ...extra],
    {
      encoding: 'utf8',
      maxBuffer: 1 << 28,
    }
  )
  const wall = (Date.now() - t0) / 1000
  const out = r.stdout + r.stderr
  const num = (re) => Number((out.match(re) ?? [])[1])
  const errors = out.split('\n').filter((l) => /error TS\d+/.test(l))
  return {
    instantiations: num(/Instantiations:\s+(\d+)/),
    types: num(/Types:\s+(\d+)/),
    memoryK: num(/Memory used:\s+(\d+)K/),
    checkTime: num(/Check time:\s+([\d.]+)s/),
    wall,
    exit: r.status,
    errors: errors.map(shorten),
    fixtureErrors: errors.filter(isFixtureFile).length,
    srcErrors: errors.filter((l) => !isFixtureFile(l)).length,
  }
}

const tscVersion = (tsc) =>
  (spawnSync(tsc, ['-v'], { encoding: 'utf8' }).stdout.match(/Version\s+(\S+)/) ?? [])[1] ??
  'unknown'
let head = 'unknown'
try {
  head =
    spawnSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: here,
      encoding: 'utf8',
    }).stdout.trim() || head
} catch {}
const meta = { node: process.version, platform: `${os.platform()}-${os.arch()}`, head }
const cleanup = (dir) => {
  for (const e of fs.readdirSync(dir).filter((x) => /^tsconfig\.v\d.*\.json$/.test(x)))
    fs.rmSync(path.join(dir, e))
}

const results = []
for (const version of versions) {
  const tsc = path.join(tsRoot, version, 'node_modules/.bin/tsc')
  if (!fs.existsSync(tsc)) {
    console.error(`missing ${tsc}`)
    continue
  }
  const exact = tscVersion(tsc)
  const multi = major(version) >= 7
  const extra = multi && checkers !== 'default' ? ['--checkers', checkers] : []
  // single-threaded checker before TS 7; for TS 7 the explicit --checkers value or `default` (parallel)
  const checkerMode = multi
    ? checkers === 'default'
      ? 'default'
      : `checkers=${checkers}`
    : 'single'
  for (const f of manifest) {
    const dir = path.join(genDir, f.name)
    if (validate) {
      const r = once(tsc, version, dir, 'tsconfig.validate.json', [], false)
      const res = {
        fixture: f.name,
        set: f.set,
        version,
        tscVersion: exact,
        pass: r.exit === 0 && r.errors.length === 0,
        errors: r.errors.length,
        firstDiagnostic: r.errors[0] ?? null,
        srcErrors: r.srcErrors,
      }
      results.push(res)
      console.log(
        `${version} ${f.name}: ${res.pass ? 'PASS' : 'FAIL ' + (res.firstDiagnostic ?? `exit ${r.exit}`)}`
      )
      cleanup(dir)
      continue
    }
    const rs = Array.from({ length: runs }, () =>
      once(tsc, version, dir, 'tsconfig.json', extra, true)
    )
    const counts = new Set(rs.map((r) => `${r.instantiations}/${r.types}`))
    // tsgo 7.0.x orders some unions nondeterministically (fixed in 7.1); observed spread is 27-120.
    const withinJitter = (xs) =>
      Math.max(...xs) - Math.min(...xs) <= Math.max(150, 0.0025 * Math.min(...xs))
    const jitter =
      counts.size !== 1 &&
      exact.startsWith('7.0.') &&
      withinJitter(rs.map((r) => r.instantiations)) &&
      withinJitter(rs.map((r) => r.types))
    const reasons = []
    if (rs.some((r) => r.exit !== 0))
      reasons.push(`exit ${[...new Set(rs.map((r) => r.exit))].join('/')}`)
    if (rs.some((r) => r.srcErrors)) reasons.push('src errors')
    if (rs.some((r) => r.fixtureErrors)) reasons.push('fixture errors')
    if (
      rs.some((r) =>
        [r.instantiations, r.types, r.memoryK, r.checkTime].some((x) => !Number.isFinite(x))
      )
    )
      reasons.push('missing metrics')
    if (counts.size !== 1 && !jitter) reasons.push(`unstable counts ${[...counts].join(' | ')}`)
    const firstDiagnostic = rs.flatMap((r) => r.errors)[0] ?? null
    const res = {
      fixture: f.name,
      set: f.set,
      version,
      tscVersion: exact,
      checkerMode,
      fixtureHash: sha(path.join(dir, 'fixture.ts'), path.join(dir, 'tsconfig.json')),
      instantiations: median(rs.map((r) => r.instantiations)),
      types: median(rs.map((r) => r.types)),
      jitter,
      memoryK: median(rs.map((r) => r.memoryK)),
      checkTime: median(rs.map((r) => r.checkTime)),
      wall: median(rs.map((r) => r.wall)),
      valid: reasons.length === 0,
      invalidReasons: reasons,
      firstDiagnostic,
      countsSeen: [...counts],
      srcErrors: rs[0].srcErrors,
      fixtureErrors: rs[0].fixtureErrors,
      exit: rs[0].exit,
    }
    if (flag('parallel-info') && multi)
      res.parallelCheckTime = once(tsc, version, dir, 'tsconfig.json', [], true).checkTime
    results.push(res)
    console.log(
      `${version} ${f.name}: ${res.valid ? `inst=${res.instantiations} check=${res.checkTime}s${jitter ? ` jitter (${[...counts].join(' | ')})` : ''}` : `INVALID (${reasons.join('; ')}) ${firstDiagnostic ?? ''}`}`
    )
    cleanup(dir)
  }
}

const fixtures = [...new Set(results.map((r) => r.fixture))]
const vs = [...new Set(results.map((r) => r.version))]
const lookup = (f, v) => results.find((r) => r.fixture === f && r.version === v)
if (validate) {
  fs.writeFileSync(
    path.join(outDir, 'validate.json'),
    JSON.stringify({ label, meta, results }, null, 2)
  )
  let md = `# ${label} validation (untimed)\n\nEach lane compiles validate.ts: the fixture's queries plus exact expectType<TypeEqual<...>> assertions.\n\n| fixture | ${vs.join(' | ')} |\n|---|${vs.map(() => '---').join('|')}|\n`
  for (const f of fixtures)
    md += `| ${f} | ${vs
      .map((v) => {
        const r = lookup(f, v)
        return !r ? '-' : r.pass ? 'PASS' : 'FAIL'
      })
      .join(' | ')} |\n`
  const bad = results.filter((r) => !r.pass)
  if (bad.length) {
    md += `\n## Failing lanes (first diagnostic)\n`
    for (const r of bad)
      md += `- ${r.version} ${r.fixture}: ${r.firstDiagnostic ?? 'nonzero exit'}\n`
  }
  fs.writeFileSync(path.join(outDir, 'validate.md'), md)
  console.log(
    `\nvalidation: ${results.length - bad.length}/${results.length} lanes pass; wrote ${outDir}/validate.{json,md}`
  )
  process.exit(0)
}

fs.writeFileSync(
  path.join(outDir, 'results.json'),
  JSON.stringify({ label, runs, checkers, meta, results }, null, 2)
)
const cell = (r) =>
  !r
    ? '-'
    : !r.valid
      ? 'INVALID'
      : `${r.instantiations.toLocaleString('en')} / ${r.checkTime.toFixed(2)}s${r.jitter ? ' (jitter)' : ''}`
let md = `# ${label}\n\nCells: instantiations / check time (median of ${runs}). 7.x uses --checkers ${checkers}. INVALID = the lane failed (see below) and is excluded from deltas. jitter = TS 7.0.x counts differed by at most max(150, 0.25%) between runs (median shown).\n\n| fixture | ${vs.join(' | ')} |\n|---|${vs.map(() => '---').join('|')}|\n`
for (const f of fixtures) md += `| ${f} | ${vs.map((v) => cell(lookup(f, v))).join(' | ')} |\n`
const bad = results.filter((r) => !r.valid)
if (bad.length) {
  md += `\n## Invalid lanes (first diagnostic)\n`
  for (const r of bad)
    md += `- ${r.version} ${r.fixture}: ${r.invalidReasons.join('; ')}${r.firstDiagnostic ? ' | ' + r.firstDiagnostic : ''}\n`
}
const jittered = results.filter((r) => r.jitter)
if (jittered.length) {
  md += `\n## Jitter lanes (counts seen)\n`
  for (const r of jittered) md += `- ${r.version} ${r.fixture}: ${r.countsSeen.join(' | ')}\n`
}
fs.writeFileSync(path.join(outDir, 'results.md'), md)
console.log(
  `\n${results.length - bad.length}/${results.length} lanes valid; wrote ${outDir}/results.{json,md}`
)
