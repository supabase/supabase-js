import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import fc = require('fast-check')
import type { Client } from 'pg'
import { acquireSchema, createGenerator } from '../../src'
import { generateFrom } from '../../src/generate/generate'
import { plannerWasmPath } from '../support/acquired'
import { createTempProject } from '../support/project'
import {
  FORMAT,
  detokenize,
  harnessErrors,
  isHarnessError,
  readEntries,
  summarizeReplay,
  tokenize,
  verdictOf,
  type Entry,
  type EmbedsReplay,
  type Verdict,
} from './findings'
import { SCHEMA_NAME, connectFuzz, dropRunSchemas, schemaPrefix, targetFromEnv } from './guard'
import { describeException, execIn, isInfrastructureError, say } from './harness'
import { PATH_SQL } from './render'
import {
  buildUniverse,
  condition,
  grants,
  item,
  itArb,
  uspecArb,
  type Col,
  type Ctx,
  type It,
  type USpec,
} from './typed'

/**
 * The embeds family: `RETURNS SETOF c` where `c` has two foreign keys to `p` (`a`, NOT NULL, and `b`, nullable), called
 * as `supabase.rpc('f').select('*, p!a(*), q:p!b(*)')`. The body is a tree of set operations over arms that read `c`
 * (alone or joined to `p`), `VALUES` or nothing, with expressions of the numeric group. A composite type does not
 * enforce the NOT NULL of its columns, so the function can return a NULL `a`, or a key that no `p` row has, and the
 * embed is then null. The oracle is the embed PostgREST makes (a left join of the row to `p` on the key, which was
 * checked by hand against a PostgREST server: NULL and unknown keys both give `"p": null`):
 *
 *  - hard-embed: an embed the mapper types non-null is null for some row;
 *  - hard-field: a column of `c` the mapper types non-null is NULL for some row.
 *
 * Embeds typed nullable that never are null are only counted. Run with `pnpm fuzz --family embeds`.
 */

const SEED = Number(process.env['FUZZ_SEED'] ?? 1)
const CASES = Number(process.env['FUZZ_CASES'] ?? 100)
const FAMILY = process.env['FUZZ_FAMILY'] ?? 'embeds'
const TARGET = targetFromEnv()
const DB_URL = TARGET.url
const REPLAY = process.env['FUZZ_REPLAY']
const OUT = resolve(process.env['FUZZ_OUT'] ?? join(__dirname, 'findings'))
const SHRINK_BUDGET = Number(process.env['FUZZ_SHRINK_BUDGET'] ?? 80)
const MAX_SHRINKS = Number(process.env['FUZZ_MAX_SHRINKS'] ?? 3)
const SELECT = '*, p!a(*), q:p!b(*)'
/**
 * Positive control of the oracle (`FUZZ_CONTROL=1`): pretend the mapper typed every column and embed non-null. Findings
 * must then appear for every case where PostgreSQL returns a NULL or an unmatched key.
 */
const CONTROL = process.env['FUZZ_CONTROL'] === '1'
/**
 * The keys of `p`: small ones, and keys above 2^24 whose neighbour a `float4` cannot tell apart (a value changed by the
 * conversion of an arm to `real` is then a key that no `p` row has)
 */
const KEYS = [1, 2, 16777216, 16777217, 33554432, 33554433]

interface PredSpec {
  c: number
  op: number
  v: number
}
type Arm =
  | { k: 'sel'; join: number; plain: boolean; items: It[]; where: PredSpec | null }
  | { k: 'values'; rows: It[][] }
  | { k: 'bare'; items: It[] }
interface EFill {
  p: number[]
  c: { a: number; b: number | null }[]
}
interface Spec {
  u: USpec
  path: number
  arms: Arm[]
  ops: number[]
  wrap: { k: number; where: PredSpec | null }
  vol: number
  fills: [EFill, EFill, EFill]
}

const OPS = ['UNION', 'UNION ALL', 'INTERSECT', 'EXCEPT', 'INTERSECT ALL', 'EXCEPT ALL'] as const
const JOINS = ['', 'JOIN', 'LEFT JOIN', 'RIGHT JOIN', 'FULL JOIN'] as const

const predArb: fc.Arbitrary<PredSpec> = fc.record({ c: fc.nat(5), op: fc.nat(11), v: fc.nat(5) })
/** Expressions, with calls of functions whose result type the mapper does not infer over-represented */
const fnArb: fc.Arbitrary<It> = fc.record({
  t: fc.constant('fn' as const),
  f: fc.nat(4),
  e: itArb,
  ty: fc.nat(3),
})
const exprArb: fc.Arbitrary<It> = fc.oneof(
  { arbitrary: itArb, weight: 2 },
  { arbitrary: fnArb, weight: 3 }
)
const items3 = fc.array(exprArb, { minLength: 3, maxLength: 3 })
/** The key column converted by a function call whose result is a `float4` more often than not */
const fnKeyArb: fc.Arbitrary<It> = fc.record({
  t: fc.constant('fn' as const),
  f: fc.nat(4),
  e: itArb,
  ty: fc.oneof({ arbitrary: fc.constant(3), weight: 3 }, { arbitrary: fc.nat(3), weight: 1 }),
})
const armArb: fc.Arbitrary<Arm> = fc.oneof(
  {
    arbitrary: fc.record({
      k: fc.constant('sel' as const),
      join: fc.nat(4),
      plain: fc.boolean(),
      items: items3,
      where: fc.option(predArb, { nil: null, freq: 3 }),
    }),
    weight: 6,
  },
  {
    arbitrary: fc.record({
      k: fc.constant('values' as const),
      rows: fc.array(items3, { minLength: 1, maxLength: 3 }),
    }),
    weight: 2,
  },
  { arbitrary: fc.record({ k: fc.constant('bare' as const), items: items3 }), weight: 2 },
  {
    arbitrary: fc.record({
      k: fc.constant('bare' as const),
      items: fc.tuple(exprArb, fnKeyArb, exprArb),
    }),
    weight: 4,
  }
)
/** The first arm: the whole table, as it is, in half of the cases */
const firstArb: fc.Arbitrary<Arm> = fc.oneof(
  {
    arbitrary: fc.record({
      k: fc.constant('sel' as const),
      join: fc.constant(0),
      plain: fc.constant(true),
      items: items3,
      where: fc.constant(null),
    }),
    weight: 3,
  },
  { arbitrary: armArb, weight: 2 }
)
const fillArb: fc.Arbitrary<EFill> = fc.record({
  p: fc.subarray([0, 1, 2, 3, 4, 5], { minLength: 1 }),
  c: fc.array(fc.record({ a: fc.nat(5), b: fc.option(fc.nat(5), { nil: null }) }), {
    maxLength: 4,
  }),
})
const specArb: fc.Arbitrary<Spec> = fc.record({
  u: uspecArb,
  path: fc.nat(4),
  arms: fc
    .tuple(firstArb, armArb, fc.option(armArb, { nil: null }))
    .map(([a, b, c]) => (c ? [a, b, c] : [a, b])),
  ops: fc.array(fc.nat(5), { minLength: 2, maxLength: 2 }),
  wrap: fc.record({ k: fc.nat(3), where: fc.option(predArb, { nil: null }) }),
  vol: fc.nat(2),
  fills: fc.tuple(fillArb, fillArb, fillArb),
})

interface Rendered {
  ddl: string[]
  fills: string[][]
  create: string
  body: string
  path: string
}

function render(spec: Spec, s: string): Rendered {
  const u = buildUniverse(s, spec.u, () => undefined)
  const int4 = u.types.find((t) => t.name === 'pg_catalog.int4')!
  const hasPath = spec.path >= 1 && spec.path <= 3
  const ctxOf = (cols: Col[]): Ctx => ({
    u,
    cols,
    params: [],
    mode: 'fn',
    hasPath,
    feat: () => undefined,
  })
  const list = (its: It[], cols: Col[]): string[] => its.map((it) => item(it, 'num', ctxOf(cols)))
  const pred = (p: PredSpec, cols: Col[]): string =>
    condition(cols[p.c % cols.length]!, p.op, p.v, ctxOf(cols))
  const arm = (a: Arm): string => {
    switch (a.k) {
      case 'sel': {
        const x = (n: string, nn: boolean): Col => ({ sql: `x.${n}`, ty: int4, nn })
        const j = JOINS[a.join % JOINS.length]!
        const outerX = j === 'RIGHT JOIN' || j === 'FULL JOIN'
        const outerY = j === 'LEFT JOIN' || j === 'FULL JOIN'
        const cols = [x('id', !outerX), x('a', !outerX), x('b', false)]
        if (j) cols.push({ sql: 'y.id', ty: int4, nn: !outerY })
        const from = j ? `${s}.c x ${j} ${s}.p y ON x.b = y.id` : `${s}.c x`
        const where = a.where ? ` WHERE ${pred(a.where, cols)}` : ''
        const outs = a.plain ? ['x.id', 'x.a', 'x.b'] : list(a.items, cols)
        return `SELECT ${outs.map((e, i) => `${e} AS o${i}`).join(', ')} FROM ${from}${where}`
      }
      case 'bare':
        return `SELECT ${list(a.items, [])
          .map((e, i) => `${e} AS o${i}`)
          .join(', ')}`
      case 'values':
        return `SELECT * FROM (VALUES ${a.rows.map((r) => `(${list(r, []).join(', ')})`).join(', ')}) AS v(o0, o1, o2)`
    }
  }
  let tree = arm(spec.arms[0]!)
  spec.arms.slice(1).forEach((a, i) => {
    tree = `(${tree}) ${OPS[spec.ops[i]! % OPS.length]!} (${arm(a)})`
  })
  const w = spec.wrap
  const wcols: Col[] = [0, 1, 2].map((i) => ({ sql: `w.o${i}`, ty: int4, nn: false }))
  const wwhere = w.where ? ` WHERE ${pred(w.where, wcols)}` : ''
  const body =
    w.k % 4 === 1
      ? `WITH w AS (${tree}) SELECT * FROM w${wwhere}`
      : w.k % 4 === 2
        ? `SELECT * FROM (${tree}) AS w${wwhere}`
        : tree
  const vol = ['STABLE', 'IMMUTABLE', 'VOLATILE'][spec.vol % 3]!
  const path = PATH_SQL(spec.path, s)
  const ints = 'pg_catalog.int4'
  const fills = spec.fills.map((f) => {
    const ids = f.p.map((i) => KEYS[i]!)
    const out = [
      `TRUNCATE ${s}.c, ${s}.p`,
      `INSERT INTO ${s}.p VALUES ${ids.map((i) => `(${i})`).join(', ')}`,
    ]
    if (f.c.length > 0) {
      out.push(
        `INSERT INTO ${s}.c VALUES ${f.c
          .map(
            (r, i) =>
              `(${i + 1}, ${ids[r.a % ids.length]}, ${r.b === null ? 'NULL' : ids[r.b % ids.length]})`
          )
          .join(', ')}`
      )
    }
    return out
  })
  return {
    ddl: [
      ...u.ddl,
      `CREATE TABLE ${s}.p (id ${ints} PRIMARY KEY)`,
      `CREATE TABLE ${s}.c (id ${ints} PRIMARY KEY, a ${ints} NOT NULL REFERENCES ${s}.p, b ${ints} REFERENCES ${s}.p)`,
      ...grants(s),
    ],
    fills,
    create: `CREATE FUNCTION ${s}.f() RETURNS SETOF ${s}.c LANGUAGE sql ${vol} SET search_path = ${path} AS $fz$ ${body} $fz$`,
    body,
    path,
  }
}

type Kind = 'hard-embed' | 'hard-field'
interface Finding {
  kind: Kind
  name: string
  rows: unknown[][]
  fill: number
}
interface Result {
  status: 'ok' | 'generator-error' | 'mapper-issue'
  error?: string
  findings: Finding[]
  r: Rendered
  /** The schema of the case */
  schema: string
  /** embeds typed nullable that were null in no fill */
  overNullable: number
  embeds: number
}

const normalize = (t: string): string => t.replace(SCHEMA_NAME, 'S').replace(/\s+/g, ' ').trim()

let counter = 0

interface CaseOptions {
  /** Pretend the mapper typed everything non-null */
  control: boolean
  /** Replay: the saved case, with its schema token filled in, instead of a rendering of the spec */
  exact?: EmbedsReplay
}

async function runCase(
  client: Client,
  generator: ReturnType<typeof createGenerator>,
  exec: ReturnType<typeof execIn>,
  prefix: string,
  spec: Spec | undefined,
  { control, exact }: CaseOptions
): Promise<Result> {
  const s = `${prefix}_${++counter}`
  const d = (t: string): string => detokenize(t, s)
  const r: Rendered = exact
    ? {
        ddl: exact.ddl.map(d),
        fills: [exact.fill.map(d)],
        create: d(exact.create),
        body: d(exact.body),
        path: d(exact.path),
      }
    : render(spec!, s)
  const err = (stage: string, e: unknown): Result => {
    const message = `${stage}: ${(e as Error).message}`
    if (/ECONNREFUSED|Connection terminated|ECONNRESET/.test(message)) throw e
    return {
      status: 'generator-error',
      error: message,
      findings: [],
      r,
      schema: s,
      overNullable: 0,
      embeds: 0,
    }
  }
  try {
    await client.query(`SET statement_timeout = '8s'`)
    for (const st of r.ddl) {
      try {
        await client.query(st)
      } catch (e) {
        return err(`ddl (${st.slice(0, 50)})`, e)
      }
    }
    try {
      await client.query(r.create)
      await client.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${s} TO anon`)
    } catch (e) {
      return err('function', e)
    }
    // per row: the columns, and whether the left join of the key to p finds a row (the embed is null if not)
    const observed: { fill: number; rows: unknown[][] }[] = []
    for (let i = 0; i < r.fills.length; i++) {
      try {
        for (const st of r.fills[i]!) await client.query(st)
        const rows = (
          await client.query({
            text: `SELECT f.id, f.a, f.b, EXISTS (SELECT 1 FROM ${s}.p WHERE p.id = f.a), EXISTS (SELECT 1 FROM ${s}.p WHERE p.id = f.b) FROM ${s}.f() f`,
            rowMode: 'array',
          })
        ).rows as unknown[][]
        observed.push({ fill: i, rows })
      } catch (e) {
        return err(`fill ${i}`, e)
      }
    }
    const acquired = await acquireSchema(
      {
        source: 'postgrest',
        dbUrl: DB_URL,
        config: { 'db-schemas': s, 'db-extra-search-path': 'extensions', 'db-anon-role': 'anon' },
      },
      { exec }
    )
    const project = await createTempProject(acquired, {
      'src/app.ts': `supabase.rpc('f').select('${SELECT}')\n`,
    })
    let section = ''
    try {
      const result = await generateFrom(generator, {
        configFileName: project.configFileName,
        options: { ...project.options, defaultSchema: s, unplanned: 'error' },
      })
      for (const d of result.diagnostics) {
        return {
          status: 'mapper-issue',
          error: String(d.messageText),
          findings: [],
          r,
          schema: s,
          overNullable: 0,
          embeds: 0,
        }
      }
      const start = result.text.indexOf(`'f|${s}|f|${SELECT}'`)
      section = result.text.slice(start, result.text.indexOf('\n    }', start))
      if (start < 0) {
        return {
          status: 'mapper-issue',
          error: 'select not found',
          findings: [],
          r,
          schema: s,
          overNullable: 0,
          embeds: 0,
        }
      }
    } finally {
      project.remove()
    }
    const row = /row: PgrstObject<\{ (.*?) \}>\n/.exec(section)?.[1] ?? ''
    const nullable = (name: string): boolean | null => {
      const m = new RegExp(`(?:^|; )${name}: (.*?)(?:; [a-z]+: |$)`).exec(row)
      return m ? / \| null$/.test(m[1]!) : null
    }
    const findings: Finding[] = []
    let overNullable = 0
    let embeds = 0
    const checks: { name: string; kind: Kind; isNull: (r: unknown[]) => boolean }[] = [
      { name: 'id', kind: 'hard-field', isNull: (x) => x[0] === null },
      { name: 'a', kind: 'hard-field', isNull: (x) => x[1] === null },
      { name: 'b', kind: 'hard-field', isNull: (x) => x[2] === null },
      { name: 'p', kind: 'hard-embed', isNull: (x) => x[3] === false },
      { name: 'q', kind: 'hard-embed', isNull: (x) => x[4] === false },
    ]
    for (const c of checks) {
      const typed = control ? false : nullable(c.name)
      if (typed === null) {
        return {
          status: 'mapper-issue',
          error: `no ${c.name} in ${row}`,
          findings: [],
          r,
          schema: s,
          overNullable: 0,
          embeds: 0,
        }
      }
      const hit = observed.find((o) => o.rows.some(c.isNull))
      if (c.kind === 'hard-embed') embeds++
      if (!typed && hit)
        findings.push({ kind: c.kind, name: c.name, rows: hit.rows, fill: hit.fill })
      else if (typed && !hit && c.kind === 'hard-embed') overNullable++
    }
    return { status: 'ok', findings, r, schema: s, overNullable, embeds }
  } catch (e) {
    return err('run', e)
  } finally {
    await client.query(`DROP SCHEMA IF EXISTS ${s} CASCADE`).catch(() => undefined)
  }
}

/** Replays the embeds counterexamples of a findings file (the other families' lines are left to their runners) */
async function replayAll(
  file: string,
  client: Client,
  generator: ReturnType<typeof createGenerator>,
  exec: ReturnType<typeof execIn>,
  prefix: string
): Promise<void> {
  const seeds = process.env['FUZZ_REPLAY_SEEDS']
  const only = seeds ? new Set(seeds.split(',').map(Number)) : null
  const verdicts: Verdict[] = []
  for (const e of readEntries(file, 'embeds') as Entry<'embeds'>[]) {
    if (only && !only.has(e.seed)) continue
    const res = await runCase(client, generator, exec, prefix, undefined, {
      control: e.control,
      exact: e.replay,
    })
    const verdict: Verdict =
      res.status === 'ok'
        ? verdictOf(
            e,
            res.findings.map((f) => ({ oracle: f.kind, column: f.name }))
          )
        : 'ERROR'
    say(
      `replay seed ${e.seed} (${e.oracle} on ${e.column}${e.control ? ', control' : ''}): ${verdict}${res.status === 'ok' ? '' : ` [${res.status}: ${res.error}]`}`
    )
    verdicts.push(verdict)
  }
  summarizeReplay('embeds', verdicts)
}

describe('embeds fuzz', () => {
  it(
    REPLAY ? `embeds replay ${REPLAY}` : `embeds: seed ${SEED}, ${CASES} cases`,
    async () => {
      if (REPLAY) {
        if (readEntries(REPLAY, 'embeds').length === 0) return
      } else if (FAMILY !== 'embeds' && FAMILY !== 'all') return
      const prefix = schemaPrefix('e', SEED)
      mkdirSync(OUT, { recursive: true })
      const client = await connectFuzz(TARGET)
      const generator = createGenerator({ wasmPath: plannerWasmPath(), cacheDirectory: false })
      const exec = execIn(TARGET.rest)
      const harness = harnessErrors(OUT)
      await dropRunSchemas(client, prefix)
      const started = Date.now()
      const seen = new Set<string>()
      const shrunk = new Map<string, number>()
      const gen = new Map<string, number>()
      const stats = {
        attempted: 0,
        cases: 0,
        ok: 0,
        gen: 0,
        issues: 0,
        exceptions: 0,
        shrinkExceptions: 0,
        raw: 0,
        over: 0,
        embeds: 0,
      }
      /** An exception of the infrastructure aborts the run after the case that met it is accounted for */
      let fatal: unknown = null
      const exceptionSamples = new Map<string, number>()
      /** An unexpected exception of the property: `fc.check` would capture it silently; it is a counted mapper issue */
      const exception = (e: unknown, caseSeed: number, phase: string): void => {
        stats.exceptions++
        const error = `property exception: ${describeException(e)}`
        const k = normalize(error).slice(0, 150)
        exceptionSamples.set(k, (exceptionSamples.get(k) ?? 0) + 1)
        appendFileSync(
          join(OUT, 'embeds-mapper-issues.jsonl'),
          `${JSON.stringify({ seed: caseSeed, error, phase })}\n`
        )
        if (isInfrastructureError(e)) fatal = e
      }
      const unique: string[] = []
      try {
        if (REPLAY) {
          await replayAll(REPLAY, client, generator, exec, prefix)
          return
        }
        for (let i = 0; i < CASES && fatal === null; i++) {
          const caseSeed = (SEED * 1_000_003 + i) % 2_147_483_647
          stats.attempted++
          let first = true
          let target: string | null = null
          let evals = 0
          const property = fc.asyncProperty(specArb, async (spec) => {
            try {
              if (target !== null && ++evals > SHRINK_BUDGET) return true
              const res = await runCase(client, generator, exec, prefix, spec, {
                control: CONTROL,
              })
              if (first) {
                first = false
                stats.cases++
                if (res.status === 'ok') {
                  stats.ok++
                  stats.over += res.overNullable
                  stats.embeds += res.embeds
                } else if (res.status === 'generator-error') {
                  stats.gen++
                  const k = normalize(res.error ?? '').slice(0, 150)
                  gen.set(k, (gen.get(k) ?? 0) + 1)
                } else {
                  stats.issues++
                  appendFileSync(
                    join(OUT, 'embeds-mapper-issues.jsonl'),
                    `${JSON.stringify({ seed: caseSeed, error: res.error, body: res.r.body })}\n`
                  )
                }
                const f = res.findings.find(
                  (x) => !seen.has(`${x.kind}|${x.name}|${normalize(res.r.body)}`)
                )
                stats.raw += res.findings.length
                if (f && (shrunk.get(f.kind) ?? 0) < MAX_SHRINKS) {
                  target = `${f.kind}|${f.name}`
                  return false
                }
                return true
              }
              return !res.findings.some((x) => `${x.kind}|${x.name}` === target)
            } catch (e) {
              exception(e, caseSeed, first ? 'first evaluation' : 'shrinking')
              if (first) {
                first = false
                stats.cases++
                stats.issues++
              } else stats.shrinkExceptions++
              return true
            }
          })
          const out = await fc.check(property, { seed: caseSeed, numRuns: 1, endOnFailure: false })
          // an exception of the harness (a failure with no oracle behind it) is reported, not dropped
          if (isHarnessError(out, target !== null)) {
            harness.record('embeds', caseSeed, out)
            say(`  harness error in embeds, seed ${caseSeed}: ${String(out.errorInstance)}`)
          } else if (out.failed && target !== null && fatal === null) {
            const [kind, name] = (target as string).split('|') as [Kind, string]
            shrunk.set(kind, (shrunk.get(kind) ?? 0) + 1)
            const spec = out.counterexample![0] as Spec
            let res: Result
            try {
              res = await runCase(client, generator, exec, prefix, spec, { control: CONTROL })
            } catch (e) {
              stats.shrinkExceptions++
              exception(e, caseSeed, 'counterexample rerun')
              continue
            }
            const f = res.findings.find((x) => x.kind === kind && x.name === name)
            if (f) {
              seen.add(`${kind}|${name}|${normalize(res.r.body)}`)
              const fill = res.r.fills[f.fill]!
              const check = `SELECT f.*, EXISTS (SELECT 1 FROM S.p WHERE p.id = f.a) AS p_found, EXISTS (SELECT 1 FROM S.p WHERE p.id = f.b) AS q_found FROM S.f() f;`
              const repro = [...res.r.ddl, res.r.create, ...fill, check]
                .map((l) => l.replace(SCHEMA_NAME, 'S'))
                .join(';\n')
              const schema = res.schema
              const tok = (t: string): string => tokenize(t, schema)
              unique.push(
                `### ${kind} on \`${name}\` (seed ${caseSeed})\n\nThe mapper types \`${name}\` non-null; PostgREST's embed (left join of \`c\` to \`p\`) / the column is NULL in a row: ${JSON.stringify(f.rows)} (columns id, a, b, p found, q found).\n\n\`\`\`sql\n${repro};\n\`\`\`\n`
              )
              const entry: Entry<'embeds'> & { subfamily: string; body: string } = {
                format: FORMAT,
                family: 'embeds',
                subfamily: 'embeds',
                oracle: kind,
                column: name,
                seed: caseSeed,
                control: CONTROL,
                key: `${kind}|${name}|${normalize(res.r.body)}`,
                body: res.r.body,
                repro,
                observedCall: check,
                observedRows: f.rows.slice(0, 12),
                replay: {
                  ddl: res.r.ddl.map(tok),
                  create: tok(res.r.create),
                  fill: fill.map(tok),
                  body: tok(res.r.body),
                  path: tok(res.r.path),
                },
              }
              appendFileSync(join(OUT, 'embeds.jsonl'), `${JSON.stringify(entry)}\n`)
            }
          }
          if ((i + 1) % 25 === 0)
            say(`  embeds ${i + 1}/${CASES} cases, ${stats.gen} generator errors`)
        }
      } finally {
        await dropRunSchemas(client, prefix)
        await client.end()
        await generator.close?.()
      }
      const secs = (Date.now() - started) / 1000
      const reconciled =
        stats.attempted === CASES &&
        stats.cases === CASES &&
        stats.cases === stats.ok + stats.gen + stats.issues
      say(`\nembeds: seed ${SEED}, ${CASES} cases in ${secs.toFixed(1)}s`)
      say(
        `accounting: requested ${CASES}, attempted ${stats.attempted}, counted ${stats.cases} = ok ${stats.ok} + generator errors ${stats.gen} + mapper-issue cases ${stats.issues}; property exceptions ${stats.exceptions} (${stats.shrinkExceptions} while shrinking; each is recorded as a mapper issue): ${reconciled ? 'RECONCILED' : 'MISMATCH'}`
      )
      say(
        `generator errors: ${stats.gen}/${stats.cases} (${((100 * stats.gen) / Math.max(stats.cases, 1)).toFixed(1)}%), mapper issues: ${stats.issues + stats.shrinkExceptions}`
      )
      for (const [k, n] of gen) say(`  generator error ${n}x ${k}`)
      for (const [k, n] of exceptionSamples) say(`  mapper issue ${n}x ${k}`)
      say(
        `embeds typed non-null or nullable: ${stats.embeds} evaluated; typed nullable but never null: ${stats.over}`
      )
      say(`findings (raw / unique shrunk): ${stats.raw} / ${unique.length}`)
      writeFileSync(
        join(OUT, 'embeds.md'),
        `# embeds, seed ${SEED}, ${CASES} cases\n\n${unique.join('\n') || 'no findings\n'}`
      )
      say(`coverage line: cases ${stats.cases}, ok ${stats.ok}`)
      say(`findings: ${OUT}/embeds.md`)
      if (fatal !== null) throw fatal
      if (!reconciled) {
        throw new Error(
          `embeds accounting does not reconcile: requested ${CASES}, attempted ${stats.attempted}, counted ${stats.cases}, ok ${stats.ok} + generator errors ${stats.gen} + mapper-issue cases ${stats.issues}`
        )
      }
      if (harness.count() > 0) {
        throw new Error(
          `${harness.count()} harness errors (see ${OUT}/embeds-harness-errors.jsonl): the run is not trustworthy`
        )
      }
    },
    86_400_000
  )
})
