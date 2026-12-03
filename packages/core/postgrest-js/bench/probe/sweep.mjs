// Compares the inferred select() result types of two revisions of src/ over a generated set of
// probe programs, on every pinned TypeScript version.
//
// node bench/probe/sweep.mjs <outdir> [--versions 4.7,5.5,6.0,7.0.2,7.1.0-beta] [--base origin/fix/postgrest-cast-parser-limits]
//   [--head WORKTREE|<rev>] [--sets flat,nested,spread,union,leaf,repro] [--filter regex] [--list]
//   [--check probe|all]   (TS < 7: check only p.ts, or src too as tsc -p does; TS 7 always runs tsc -b)
//
// Each probe is one program of one or more queries, evaluated in order (earlier queries create the
// types that decide later union orders, so a probe is never merged with another). Per probe:
// - base/p.ts and head/p.ts each print every result through a `'PROBEk'` sentinel; the printed types
//   must be identical.
// - cross/p.ts imports both revisions, evaluates the base queries and then the head queries in the same
//   order, and asserts TypeEqual for each pair. A printed difference that passes TypeEqual is reported
//   as printed-only; it still counts as a mismatch.
// The sweep exits 1 on any mismatch, and also when a compiler is missing or fails to launch, a probe
// reports a diagnostic other than its sentinels, or a revision did not report every probe.
import { mkdirSync, writeFileSync, existsSync, rmSync, cpSync, readdirSync } from 'node:fs'
import { execFile, execFileSync } from 'node:child_process'
import { join, dirname, resolve } from 'node:path'
import os from 'node:os'
import { Worker } from 'node:worker_threads'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const pkg = join(here, '../..')
const argv = process.argv.slice(2)
const opt = (n, d) => {
  const i = argv.indexOf(`--${n}`)
  return i >= 0 ? argv[i + 1] : d
}
const out = argv[0] && resolve(argv[0])
if (!out || argv[0].startsWith('--')) {
  console.error('usage: sweep.mjs <outdir> [--versions ...] [--base rev] [--head WORKTREE|rev]')
  process.exit(2)
}
const versions = opt('versions', '4.7,5.5,6.0,7.0.2,7.1.0-beta').split(',')
const baseRev = opt('base', 'origin/fix/postgrest-cast-parser-limits')
const headRev = opt('head', 'WORKTREE')
const sets = opt('sets', 'flat,nested,spread,union,leaf,repro').split(',')
const check = opt('check', 'probe')
const filt = opt('filter') ? new RegExp(opt('filter')) : null
const tsRoot = process.env.TS_VERSIONS_DIR ?? join(os.homedir(), '.cache/ts-versions')

// ---- probes -------------------------------------------------------------------------------------
// Schema: messages.col1 and messages.col2 reference users (messages_col1_fkey, messages_col2_fkey),
// messages.col3 references rooms. A probe query is [root, query]; root is m(essages), r(ooms), u(sers).
function perms(arr, k) {
  if (k === 0) return [[]]
  const r = []
  arr.forEach((a, i) => {
    for (const p of perms(
      arr.filter((_, j) => j !== i),
      k - 1
    ))
      r.push([a, ...p])
  })
  return r
}
const probes = []
const add = (set, queries) => probes.push({ set, queries })
const DUP_PRIME = 'x:col1(id), x:col2(id)'

if (sets.includes('flat')) {
  const E = [
    'col1(id)',
    'col2(id)',
    'x:col1(id)',
    'x:col2(id)',
    'y:col1(id)',
    '...col1(id)',
    '...col2(id)',
    'users!col1(id)',
    'x:users!col2(id)',
    'users!messages_col1_fkey(id)',
    'x:users!messages_col2_fkey(id)',
    'users!inner(id)',
    'id',
    'col1',
  ]
  for (const p of perms(E, 3))
    for (const pr of ['', DUP_PRIME]) add('flat', [...(pr ? [['m', pr]] : []), ['m', p.join(', ')]])
  const core = ['col1(id)', 'x:col1(id)', 'x:col2(id)', '...col1(id)', 'col2(id)', 'y:col2(id)']
  const primes = [
    '',
    DUP_PRIME,
    'x:col2(id), x:col1(id)',
    'col1(id), x:col2(id)',
    'x:col1(id), col1(id)',
  ]
  for (const p of perms(core, 4))
    for (const pr of primes) add('flat', [...(pr ? [['m', pr]] : []), ['m', p.join(', ')]])
}

// The same inner list one, two and three levels down, behind embeds and spreads.
if (sets.includes('nested')) {
  const inner = [
    'col1(id)',
    'x:col1(id)',
    'x:col2(id)',
    'y:col1(id)',
    'id',
    'col3(id)',
    '...col1(id)',
  ]
  const wrap = [
    ['r', (s) => `messages(${s})`],
    ['r', (s) => `x:messages(${s})`],
    ['m', (s) => `col3(messages(${s}))`],
    ['m', (s) => `...col3(messages(${s}))`],
    ['m', (s) => `col3(id, messages(${s}))`],
    ['m', (s) => `id, col3(messages(${s}))`],
    ['m', (s) => `col1(messages_col1_fkey(${s}))`],
    ['m', (s) => `...col1(messages_col1_fkey(${s}))`],
    ['r', (s) => `messages(col3(messages(${s})))`],
    ['m', (s) => `col3(messages(col3(messages(${s}))))`],
  ]
  for (const [root, w] of wrap)
    for (const p of perms(inner, 3))
      for (const pr of ['', DUP_PRIME])
        add('nested', [...(pr ? [[root, w(pr)]] : []), [root, w(p.join(', '))]])
}

// Spreads that hold embeds, next to other spreads of the same column.
if (sets.includes('spread')) {
  const inner = perms(['x:col1(id)', 'col1(id)', 'x:col2(id)', 'y:col1(id)'], 3).map((p) =>
    p.join(', ')
  )
  const outer = [
    (s) => `...col1(id), ...col1(messages_col1_fkey(${s}))`,
    (s) => `...col1(messages_col1_fkey(${s})), ...col1(id)`,
    (s) => `...col1(), ...col1(messages_col1_fkey(${s}))`,
    (s) => `...col1(messages_col1_fkey(${s}))`,
    (s) => `col1(messages_col1_fkey(${s})), ...col1(id)`,
    (s) => `...col2(messages_col2_fkey(${s})), ...col1(id)`,
    (s) => `...col1(id, messages_col1_fkey(${s}))`,
    (s) => `x:col1(id), ...col1(messages_col1_fkey(${s}))`,
  ]
  for (const o of outer)
    for (const s of inner) {
      add('spread', [['m', o(s)]])
      add('spread', [
        ['m', o(DUP_PRIME)],
        ['m', o(s)],
      ])
      add('spread', [['r', `messages(${o(s)})`]])
      add('spread', [
        ['r', `x:messages(${o(s)})' | 'x:messages(id)`],
        ['r', `messages(${o(s)})`],
      ])
    }
}

// Union query strings: valid arms, failing arms, and both.
if (sets.includes('union')) {
  const arms = [
    'id',
    'n:count()',
    'id::text',
    'id::',
    'col1(',
    'x:',
    'col1(id)',
    DUP_PRIME,
    'col1(id), x:col1(id), x:col2(id)',
    'count(), id',
  ]
  for (const [a, b] of perms(arms, 2)) {
    add('union', [['m', `${a}' | '${b}`]])
    add('union', [
      ['m', DUP_PRIME],
      ['m', `${a}' | '${b}`],
    ])
    add('union', [['r', `messages(${a})' | 'messages(${b})`]])
  }
  for (const p of perms(['id', 'id::', 'col1(id)', 'x:col1(id), col1(id), x:col2(id)'], 3))
    add('union', [['m', p.join("' | '")]])
}

// Leaf nodes (casts, aggregates, json paths) next to embeds.
if (sets.includes('leaf')) {
  const L = [
    'id::text',
    'count()',
    'n:count()',
    'id.sum()',
    'id.max()::text',
    'count()::text',
    'col1(id)',
    'x:col1(id)',
    'x:col2(id)',
  ]
  for (const p of perms(L, 3)) add('leaf', [['m', p.join(', ')]])
}

// Known regression repros from earlier variants, verbatim.
if (sets.includes('repro')) {
  for (const q of [
    'col3(messages(id, x:col1(id), x:col2(id)))',
    'col3(messages(y:col1(id), x:col1(id), x:col2(id)))',
    'col3(messages(col1(id), x:col1(id), x:col2(id)))',
    '...col3(messages(id, x:col1(id), x:col2(id)))',
    'col3(messages(col3(id), x:col1(id), x:col2(id)))',
    'col3(messages(x:col1(id), id, x:col2(id)))',
    '...col1(id), ...col1(messages_col1_fkey(x:col1(id), col1(id), x:col2(id)))',
  ])
    add('repro', [['m', q]])
  add('repro', [
    [
      'r',
      "x:messages(col1(messages_col1_fkey(x:col1(id), col1(id), x:col2(id))))' | 'x:messages(id)",
    ],
    ['r', 'messages(...col1(), ...col1(messages_col1_fkey(x:col1(id), col1(id), x:col2(id))))'],
  ])
  add('repro', [
    ['r', 'messages(...col1(), ...col1(messages_col1_fkey(x:col1(id), col1(id), x:col2(id))))'],
  ])
  add('repro', [['u', 'rooms(messages(col1(id), x:col1(id), x:col2(id)))']])
}

const list = probes
  .map((p, i) => ({ ...p, i }))
  .filter((p) => !filt || filt.test(JSON.stringify(p)))
if (argv.includes('--list')) {
  const by = {}
  for (const p of list) by[p.set] = (by[p.set] ?? 0) + 1
  console.log(list.length, by)
  process.exit(0)
}

// ---- programs -----------------------------------------------------------------------------------
// The output directory is wiped, so only accept a new or empty one.
if (existsSync(out) && readdirSync(out).length > 0) {
  console.error(`refusing to use non-empty output directory: ${out}`)
  process.exit(2)
}
mkdirSync(out, { recursive: true })
const srcOf = { base: join(out, 'src-base'), head: join(out, 'src-head') }
for (const [side, rev] of [
  ['base', baseRev],
  ['head', headRev],
]) {
  mkdirSync(srcOf[side], { recursive: true })
  if (rev === 'WORKTREE') {
    const files = execFileSync('git', ['ls-files', 'src'], { cwd: pkg, encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
    for (const f of files) cpSync(join(pkg, f), join(srcOf[side], f.slice('src/'.length)))
  } else {
    const files = execFileSync('git', ['ls-tree', '-r', '--name-only', rev, 'src'], {
      cwd: pkg,
      encoding: 'utf8',
    })
      .split('\n')
      .filter(Boolean)
    if (!files.length) throw new Error(`no src files at ${rev}`)
    for (const f of files) {
      const dest = join(srcOf[side], f.slice('src/'.length))
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(
        dest,
        execFileSync('git', ['show', `${rev}:./${f}`], { cwd: pkg, maxBuffer: 1 << 28 })
      )
    }
  }
}
const schema = `type FK<N extends string, C extends string, T extends string = 'users'> = {
  foreignKeyName: N
  columns: [C]
  isOneToOne: false
  referencedRelation: T
  referencedColumns: ['id']
}
type S = {
  Tables: {
    users: { Row: { id: number }; Insert: {}; Update: {}; Relationships: [] }
    rooms: { Row: { id: number }; Insert: {}; Update: {}; Relationships: [] }
    messages: {
      Row: { id: number; col1: number; col2: number; col3: number }
      Insert: {}
      Update: {}
      Relationships: [FK<'messages_col1_fkey', 'col1'>, FK<'messages_col2_fkey', 'col2'>, FK<'messages_col3_fkey', 'col3', 'rooms'>]
    }
  }
  Views: {}
  Functions: {}
}
type Tbl<T extends keyof S['Tables']> = S['Tables'][T]
type TypeEqual<Target, Value> =
  (<T>() => T extends Target ? 1 : 2) extends <T>() => T extends Value ? 1 : 2 ? true : false
`
const roots = { m: 'messages', r: 'rooms', u: 'users' }
const getter = (side) =>
  `type Get_${side}<T extends keyof S['Tables'], Q extends string> = GetResult_${side}<S, Tbl<T>['Row'], T, Tbl<T>['Relationships'], Q, {}>\n`
const call = (side, [root, q]) => `Get_${side}<'${roots[root]}', '${q}'>`
const tsconfig = JSON.stringify({
  files: ['p.ts'],
  compilerOptions: {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    noErrorTruncation: true,
    target: 'ES2022',
    lib: ['ES2022', 'DOM'],
    types: [],
  },
})
const kinds = ['base', 'head', 'cross']
const imp = (side) =>
  `import type { GetResult as GetResult_${side} } from '${srcOf[side]}/select-query-parser/result'\n`
for (const p of list) {
  const progs = {}
  for (const side of ['base', 'head'])
    progs[side] =
      imp(side) +
      schema +
      getter(side) +
      p.queries
        .map((q, k) => `declare const r${k}: ${call(side, q)}\nconst e${k}: 'PROBE${k}' = r${k}\n`)
        .join('')
  progs.cross =
    imp('base') +
    imp('head') +
    schema +
    getter('base') +
    getter('head') +
    p.queries.map((q, k) => `declare const b${k}: ${call('base', q)}\n`).join('') +
    p.queries.map((q, k) => `declare const h${k}: ${call('head', q)}\n`).join('') +
    p.queries
      .map(
        (_, k) =>
          `const q${k}: 'EQ${k}' = null! as TypeEqual<typeof b${k}, typeof h${k}> extends true ? 'EQ${k}' : 'NE${k}'\n`
      )
      .join('')
  for (const kind of kinds) {
    const d = join(out, kind, String(p.i))
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'p.ts'), progs[kind])
    writeFileSync(join(d, 'tsconfig.json'), tsconfig)
  }
}

// ---- compile ------------------------------------------------------------------------------------
const fatal = []
const res = {}
const probeRe = /error TS2322: Type '(.*)' is not assignable to type '"PROBE(\d+)"'/
const eqRe = /error TS2322: Type '"NE(\d+)"' is not assignable to type '"EQ\d+"'/
const record = (v, kind, i, lines) => {
  const p = list.find((x) => x.i === i)
  const errs = lines.filter((l) => /error TS\d+/.test(l))
  const r = { printed: [], ne: [] }
  for (const l of errs) {
    let m
    if (kind !== 'cross' && (m = l.match(probeRe))) r.printed[Number(m[2])] = m[1]
    else if (kind === 'cross' && (m = l.match(eqRe))) r.ne.push(Number(m[1]))
    else fatal.push(`${v} ${kind} #${i}: unexpected diagnostic: ${l.slice(0, 400)}`)
  }
  if (kind !== 'cross') {
    const got = r.printed.filter((x) => x !== undefined).length
    if (got !== p.queries.length)
      fatal.push(`${v} ${kind} #${i}: ${got} of ${p.queries.length} probe results reported`)
  }
  ;((res[v] ??= {})[i] ??= {})[kind] = r
}
const N = os.cpus().length
for (const v of versions) {
  const t0 = Date.now()
  const jobs = []
  for (const kind of kinds)
    for (const p of list) jobs.push({ kind, i: p.i, dir: join(out, kind, String(p.i)) })
  if (Number(v.split('.')[0]) < 7) {
    const tsLib = join(tsRoot, v, 'node_modules/typescript/lib/typescript.js')
    if (!existsSync(tsLib)) {
      console.error(`missing compiler: ${tsLib}`)
      process.exit(1)
    }
    // In-process: one worker per CPU, each keeps the parsed lib and src files across programs.
    const chunks = Array.from({ length: N }, () => [])
    jobs.forEach((j, k) => chunks[k % N].push(j))
    await Promise.all(
      chunks.map(
        (chunk) =>
          new Promise((resolve, reject) => {
            const w = new Worker(join(here, 'worker.cjs'), {
              workerData: { ts: tsLib, jobs: chunk, check },
            })
            let done = false
            w.on('message', (m) => {
              for (const r of m) record(v, r.kind, r.i, r.lines)
              done = true
            })
            w.on('error', reject)
            w.on('exit', (code) =>
              done && code === 0 ? resolve() : reject(new Error(`worker for ${v} exited ${code}`))
            )
          })
      )
    )
  } else {
    // tsc -b over a solution of the probe projects: one process checks many projects, each in its own
    // program and checker, so probes stay isolated.
    const tsc = join(tsRoot, v, 'node_modules/.bin/tsc')
    if (!existsSync(tsc)) {
      console.error(`missing compiler: ${tsc}`)
      process.exit(1)
    }
    const B = 200
    const batches = []
    for (let k = 0; k < jobs.length; k += B) batches.push(jobs.slice(k, k + B))
    let idx = 0
    await Promise.all(
      Array.from({ length: N }, async () => {
        while (idx < batches.length) {
          const b = batches[idx]
          const sol = join(out, `sol-${v}-${idx++}.json`)
          writeFileSync(
            sol,
            JSON.stringify({ files: [], references: b.map((j) => ({ path: j.dir })) })
          )
          const txt = await new Promise((resolve, reject) =>
            execFile(tsc, ['-b', sol], { maxBuffer: 1 << 28 }, (e, so, se) => {
              // A diagnostic exit is a number; a launch failure (ENOENT, EACCES) or a signal is not.
              if (e && (typeof e.code !== 'number' || e.signal)) reject(e)
              else resolve(so + se)
            })
          )
          const byDir = new Map(b.map((j) => [join(j.dir, 'p.ts'), []]))
          for (const l of txt.split('\n').filter(Boolean)) {
            const m = l.match(/^(.*?p\.ts)\(\d+,\d+\): /)
            const abs = m && (m[1].startsWith('/') ? m[1] : join(process.cwd(), m[1]))
            if (abs && byDir.has(abs)) byDir.get(abs).push(l)
            // Indented lines continue the diagnostic above; anything else is not a probe's output.
            else if (!/^\s/.test(l)) fatal.push(`${v} batch: unexpected output: ${l.slice(0, 400)}`)
          }
          for (const j of b) record(v, j.kind, j.i, byDir.get(join(j.dir, 'p.ts')))
        }
      })
    )
  }
  console.log(`${v}: ${jobs.length} programs in ${(Date.now() - t0) / 1000}s`)
}

// ---- compare ------------------------------------------------------------------------------------
const summary = {}
const rows = []
for (const v of versions) {
  const s = (summary[v] = { probes: 0, printed: 0, typeEqual: 0, printedOnly: 0 })
  for (const p of list) {
    const r = res[v]?.[p.i]
    if (!r || kinds.some((k) => !r[k])) {
      fatal.push(`${v} #${p.i}: missing result`)
      continue
    }
    s.probes++
    const printedDiff = p.queries.some((_, k) => r.base.printed[k] !== r.head.printed[k])
    const ne = r.cross.ne.length > 0
    if (printedDiff) s.printed++
    if (ne) s.typeEqual++
    if (printedDiff && !ne) s.printedOnly++
    if (printedDiff || ne)
      rows.push({
        v,
        i: p.i,
        set: p.set,
        queries: p.queries,
        ne: r.cross.ne,
        base: r.base.printed,
        head: r.head.printed,
      })
  }
}
writeFileSync(join(out, 'mismatches.json'), JSON.stringify(rows, null, 1))
writeFileSync(join(out, 'fatal.txt'), fatal.join('\n'))
writeFileSync(
  join(out, 'base-results.json'),
  JSON.stringify(
    list.map((p) => ({
      ...p,
      base: Object.fromEntries(versions.map((v) => [v, res[v]?.[p.i]?.base?.printed])),
    }))
  )
)
const bySet = {}
for (const p of list) bySet[p.set] = (bySet[p.set] ?? 0) + 1
console.log(
  `probes: ${list.length} programs ${JSON.stringify(bySet)} x ${versions.length} versions x ${kinds.length} programs (base ${baseRev}, head ${headRev})`
)
console.log(JSON.stringify(summary))
if (fatal.length) {
  console.error(`${fatal.length} fatal problems, first 20 (all in ${join(out, 'fatal.txt')}):`)
  console.error(fatal.slice(0, 20).join('\n'))
}
if (fatal.length || rows.length) process.exit(1)
