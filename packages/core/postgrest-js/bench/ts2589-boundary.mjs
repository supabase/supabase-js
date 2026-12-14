#!/usr/bin/env node
// Finds, per TypeScript version, the smallest N at which a generated select breaks, on two axes:
//   depth:      a TS2589 "excessively deep", TS2321 "excessive stack depth" or TS5114/TS5115
//               "infinitely circular" error in the generated file
//   shape-fail: no depth error, but the terminal field no longer has its expected scalar type
//               (the compiler gave up silently, e.g. the leaf resolved to any/unknown)
//   fields: select of N aliased columns from messages ("f1:id, f2:id, ...")
//   embeds: N nested embeds, messages(users(messages(users(...)))) alternating through the FKs
//   repeated: N identical embeds at one level, "users(username), users(username), ..."
// A tsc run longer than --timeout-s (default 120) counts as a depth failure and is listed: TS 4.7
// runs for minutes on 382+ aliased fields instead of reporting TS2589.
// Any other diagnostic, src/ included, fails the run (exit 1), as does a missing or crashing tsc.
// Usage: node bench/ts2589-boundary.mjs [--versions 4.7,5.5,6.0,7.0.2,7.1.0-beta] [--fields-cap 400] [--embeds-cap 60] [--repeated-cap 400] [--timeout-s 120] [--json out.json]
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = Object.fromEntries(
  process.argv
    .slice(2)
    .reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), [])
)
const versions = (args.versions ?? '4.7,5.5,6.0,7.0.2,7.1.0-beta').split(',')
const caps = {
  fields: Number(args['fields-cap'] ?? 400),
  embeds: Number(args['embeds-cap'] ?? 60),
  repeated: Number(args['repeated-cap'] ?? 400),
}
const timeoutMs = Number(args['timeout-s'] ?? 120) * 1000
const root = process.env.TS_VERSIONS_DIR ?? path.join(os.homedir(), '.cache/ts-versions')

const DEPTH = /TS2589|TS2321|TS5114|TS5115/

const queries = {
  fields: (n) => Array.from({ length: n }, (_, i) => `f${i + 1}:id`).join(', '),
  embeds: (n) => {
    let inner = ''
    for (let level = n; level >= 1; level--) {
      const [rel, field] = level % 2 === 1 ? ['users', 'username'] : ['messages', 'id']
      inner = `${rel}(${field}${inner ? `, ${inner}` : ''})`
    }
    return `id, ${inner}`
  },
  repeated: (n) => Array.from({ length: n }, () => 'users(username)').join(', '),
}

// Path from the first row to the terminal field, and its expected type.
const leaves = {
  fields: (n) => ({ path: `.f${n}`, type: 'number' }),
  embeds: (n) => {
    let p = ''
    for (let level = 1; level <= n; level++) p += level % 2 === 1 ? '.users' : '.messages[0]'
    return n % 2 === 1
      ? { path: `${p}.username`, type: 'string' }
      : { path: `${p}.id`, type: 'number' }
  },
  repeated: () => ({ path: '.users.username', type: 'string' }),
}

function gen(axis, n) {
  const q = queries[axis](n)
  const leaf = leaves[axis](n)
  const lines = [
    `import { PostgrestClient } from '${path.join(pkg, 'src/index')}'`,
    `import type { Database } from '${path.join(pkg, 'test/types.generated')}'`,
    `type TypeEqual<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false`,
    `declare function expectType<T>(v: T): void`,
    `const client = new PostgrestClient<Database>('http://localhost')`,
    `const q = await client.from('messages').select('${q}')`,
    `declare const d: NonNullable<typeof q.data>`,
    `export const probe = d[0]`,
    `const leaf = d[0]${leaf.path}`,
    `expectType<TypeEqual<typeof leaf, ${leaf.type}>>(true)`,
  ]
  // the leaf access (property missing) and the assertion (wrong type) are the shape check
  return { text: lines.join('\n') + '\n', shapeLines: [lines.length - 1, lines.length] }
}

function tsconfig(version, file) {
  const old = Number(version.split('.')[0]) < 5
  return {
    files: [file],
    compilerOptions: {
      noEmit: true,
      strict: true,
      skipLibCheck: true,
      target: 'ES2022',
      lib: ['ES2022', 'DOM'],
      types: [],
      module: 'esnext',
      moduleResolution: old ? 'node' : 'bundler',
      esModuleInterop: true,
      stripInternal: true,
    },
  }
}

const tscPath = (version) => path.join(root, version, 'node_modules/.bin/tsc')

function fail(msg) {
  console.error(`ts2589-boundary: ${msg}`)
  process.exitCode = 1
  throw new Error(msg)
}

function resolveVersion(version) {
  const bin = tscPath(version)
  if (!fs.existsSync(bin)) fail(`tsc for ${version} not found at ${bin}`)
  const r = spawnSync(bin, ['--version'], { encoding: 'utf8' })
  if (r.error || r.status !== 0) fail(`${bin} --version failed: ${r.error ?? r.stderr}`)
  return r.stdout.trim()
}

// Runs tsc once per (version, axis, n); result: { depth, shape, unexpected }
function probe(work, version, axis, n) {
  const dir = path.join(work, `${version}-${axis}`)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'gen.ts')
  const { text, shapeLines } = gen(axis, n)
  fs.writeFileSync(file, text)
  fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify(tsconfig(version, file)))
  const r = spawnSync(tscPath(version), ['-p', dir], {
    encoding: 'utf8',
    maxBuffer: 1 << 26,
    timeout: timeoutMs,
  })
  if (r.error?.code === 'ETIMEDOUT') {
    timeouts.push(`${version} ${axis} N=${n}`)
    return { depth: true, shape: false, unexpected: [] }
  }
  const out = `${r.stdout}${r.stderr}`
  const diags = out.split('\n').filter((l) => /error TS\d+/.test(l))
  if (r.error || r.signal || ![0, 1, 2].includes(r.status) || (r.status !== 0 && !diags.length)) {
    fail(
      `tsc ${version} crashed on ${axis} N=${n} (status ${r.status}, signal ${r.signal}, ${r.error ?? ''}): ${out.slice(0, 400)}`
    )
  }
  const res = { depth: false, shape: false, unexpected: [] }
  for (const l of diags) {
    const m = l.match(/gen\.ts[(:](\d+)/)
    if (m && DEPTH.test(l)) res.depth = true
    else if (m && shapeLines.includes(Number(m[1]))) res.shape = true
    else res.unexpected.push(`${axis} N=${n}: ${l.replace(work, '').slice(0, 240)}`)
  }
  return res
}

// Smallest N <= cap where pred holds (assumes monotone), or null.
function firstN(run, cap, pred) {
  let lo = 0
  let hi = null
  for (let n = 1; n <= cap; n = n * 2 > cap && n < cap ? cap : n * 2) {
    if (pred(run(n))) {
      hi = n
      break
    }
    lo = n
    if (n === cap) break
  }
  if (hi === null) return null
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (pred(run(mid))) hi = mid
    else lo = mid
  }
  return hi
}

const work = fs.mkdtempSync(path.join(pkg, 'bench/.tmp-'))
const results = []
const unexpected = []
const timeouts = []
try {
  for (const v of versions) {
    const tsc = resolveVersion(v)
    for (const axis of ['fields', 'embeds', 'repeated']) {
      const cache = new Map()
      const run = (n) => {
        if (!cache.has(n)) {
          const r = probe(work, v, axis, n)
          unexpected.push(...r.unexpected.map((u) => `${v} ${u}`))
          cache.set(n, r)
        }
        return cache.get(n)
      }
      const cap = caps[axis]
      // a shape failure under a depth error is the depth error's own fallout, not a separate finding
      const depth = firstN(run, cap, (r) => r.depth)
      const shape = firstN(run, cap, (r) => r.shape && !r.depth)
      results.push({ version: v, tsc, axis, cap, depth, shapeFail: shape })
    }
  }
} catch (e) {
  if (process.exitCode !== 1) throw e
} finally {
  fs.rmSync(work, { recursive: true, force: true })
}

const fmt = (x, cap) => (x === null ? `none<=${cap}` : String(x))
console.log('version\ttsc\taxis\tdepth\tshape-fail')
for (const r of results) {
  console.log(
    `${r.version}\t${r.tsc}\t${r.axis}\t${fmt(r.depth, r.cap)}\t${fmt(r.shapeFail, r.cap)}`
  )
}
if (timeouts.length)
  console.log(`\ntimed out after ${timeoutMs / 1000}s (counted as depth): ${timeouts.join(', ')}`)
if (args.json) fs.writeFileSync(args.json, JSON.stringify(results, null, 2))
if (unexpected.length) {
  console.error(`\nunexpected diagnostics (${unexpected.length}):`)
  for (const u of [...new Set(unexpected)].slice(0, 20)) console.error(`  ${u}`)
  process.exitCode = 1
}
