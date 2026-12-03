#!/usr/bin/env node
// Summarizes a --generateTrace output dir. Two views, with different meaning:
//  1. Type objects created per declaration (types*.json). This counts type objects, NOT time.
//  2. Relation checks (trace.json): wall time of the structuredTypeRelatedTo events the compiler recorded, grouped
//     by the target type, plus the slowest checkExpression events. Time is real, but the trace only keeps events above
//     its minimum duration, so sums are lower bounds. Instantiation time is never traced: there is no per-instantiation
//     time ranking, and "instantiation-ish" here means relation-check time.
// Usage: node bench/types/trace-hot.mjs <trace-dir> [N=10]
import fs from 'node:fs'
import path from 'node:path'

const dir = process.argv[2]
const n = Number(process.argv[3] ?? 10)
const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))
const files = fs.readdirSync(dir).filter((f) => /^types(_\d+)?\.json$/.test(f))
const types = files.flatMap(read)
const short = (p) => p.replace(/^.*\/(src|generated)\//, '$1/')
const byId = new Map(types.map((t) => [t.id, t]))
const describe = (id) => {
  const t = byId.get(id)
  if (!t) return `#${id}`
  const decl = t.firstDeclaration
    ? ` @ ${short(t.firstDeclaration.path)}:${t.firstDeclaration.start.line}`
    : ''
  return `${(t.symbolName ?? t.display ?? (t.flags ?? []).join('|')).slice(0, 110)}${decl}`
}

const byDecl = new Map()
const kinds = {}
for (const t of types) {
  for (const k of [
    'conditionalCheckType',
    'unionTypes',
    'intersectionTypes',
    'indexedAccessObjectType',
    'instantiatedType',
    'aliasTypeArguments',
  ])
    if (t[k] !== undefined) kinds[k] = (kinds[k] ?? 0) + 1
  if (t.flags?.includes('TypeParameter') || !t.firstDeclaration) continue
  const key = `${t.symbolName ?? '(anon)'} @ ${short(t.firstDeclaration.path)}:${t.firstDeclaration.start.line}`
  byDecl.set(key, (byDecl.get(key) ?? 0) + 1)
}
console.log('== type objects created by declaration (counts of type objects, not time) ==')
console.log(
  `total types: ${types.length}; ${Object.entries(kinds)
    .map(([k, v]) => `${k}=${v}`)
    .join(' ')}`
)
for (const [k, v] of [...byDecl].sort((a, b) => b[1] - a[1]).slice(0, n))
  console.log(String(v).padStart(7), k)

let events = []
try {
  events = read('trace.json')
} catch {}
const rel = events.filter(
  (e) =>
    e.ph === 'X' &&
    /^(structuredTypeRelatedTo|checkTypeRelatedTo)$/.test(e.name) &&
    e.args?.targetId !== undefined
)
console.log(
  '\n== relation checks from trace.json (wall time, lower bound: only events above the trace threshold) =='
)
if (!rel.length) {
  console.log(
    'no structuredTypeRelatedTo/checkTypeRelatedTo events in this trace; no time ranking available'
  )
} else {
  const total = rel.reduce((s, e) => s + e.dur, 0) / 1000
  console.log(`${rel.length} recorded relation checks, ${total.toFixed(1)}ms total`)
  const byTarget = new Map()
  for (const e of rel) {
    const k = describe(e.args.targetId)
    const cur = byTarget.get(k) ?? { ms: 0, count: 0 }
    cur.ms += e.dur / 1000
    cur.count++
    byTarget.set(k, cur)
  }
  console.log('top targets by summed time:')
  for (const [k, v] of [...byTarget].sort((a, b) => b[1].ms - a[1].ms).slice(0, n))
    console.log(`${v.ms.toFixed(1).padStart(8)}ms x${String(v.count).padStart(4)}  ${k}`)
  console.log('slowest single checks (source -> target):')
  for (const e of [...rel].sort((a, b) => b.dur - a.dur).slice(0, Math.min(n, 5)))
    console.log(
      `${(e.dur / 1000).toFixed(1).padStart(8)}ms  ${describe(e.args.sourceId)}  ->  ${describe(e.args.targetId)}`
    )
}
const exprs = events.filter((e) => e.ph === 'X' && e.name === 'checkExpression' && e.args?.path)
if (exprs.length) {
  console.log('\nslowest checkExpression events (includes nested work):')
  for (const e of [...exprs].sort((a, b) => b.dur - a.dur).slice(0, 5))
    console.log(`${(e.dur / 1000).toFixed(1).padStart(8)}ms  ${short(e.args.path)}@${e.args.pos}`)
}
