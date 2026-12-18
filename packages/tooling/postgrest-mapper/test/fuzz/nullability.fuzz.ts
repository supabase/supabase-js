import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import fc = require('fast-check')
import type { Client } from 'pg'
import { acquireSchema, createGenerator } from '../../src'
import { DiagnosticCode } from '../../src/content-mapper/options'
import { generateFrom } from '../../src/generate/generate'
import { plannerWasmPath } from '../support/acquired'
import { createTempProject } from '../support/project'
import {
  detokenize,
  harnessErrors,
  isHarnessError,
  readEntries,
  summarizeReplay,
  tokenize,
  verdictOf,
  FORMAT,
  type Entry,
  type NullabilityReplay,
  type Verdict,
} from './findings'
import { groupingFamily } from './grouping'
import { SCHEMA_NAME, connectFuzz, dropRunSchemas, schemaPrefix, targetFromEnv } from './guard'
import { execIn, say } from './harness'
import { exoticFamily } from './exotic'
import { joinsFamily } from './joins'
import type { Family, Plan } from './plan'
import { setsFamily } from './sets'

/**
 * A seeded differential fuzzer for the nullability the mapper types a SQL function with. Each case is a small random
 * schema and one `LANGUAGE sql` function whose body is a query of a family (`grouping`, `conversions`, `joins`); the
 * mapper's verdicts on its output columns, every one declared `nullable: false`, are checked against what PostgreSQL
 * returns for three fills of the tables (and, with parameters, for a call with values and one with NULLs):
 *
 *  - hard: a column the mapper proves non-null (the declaration only warns that it says what is already proven) is
 *    NULL in some fill. On a query with GROUPING SETS, ROLLUP or CUBE, an opaque boundary, it is a real bug too;
 *  - wrong-refusal-grouping: any refusal of a column of a query with grouping sets (the boundary is never refused);
 *  - grouping-proof: a column of such a query that the mapper proves non-null although no NULL was seen (the
 *    boundary says every output column is nullable, so a proof is a departure from it, not yet a wrong type);
 *  - suspect-refusal: a refusal of a column that is NULL in no fill. It is not a bug by itself (a refusal is right
 *    for a column PostgreSQL can make NULL on other data); the findings group them by reason.
 *
 * Missed refusals are not checked. Fill 0 has no NULL in the tables, so a NULL there is the query's own. It runs
 * under jest only for its TypeScript and module support (`run.cjs`); the configuration matches `*.fuzz.ts`, which the
 * default one does not.
 */

const SEED = Number(process.env['FUZZ_SEED'] ?? 1)
const CASES = Number(process.env['FUZZ_CASES'] ?? 100)
const FAMILY = process.env['FUZZ_FAMILY'] ?? 'grouping'
const REPLAY = process.env['FUZZ_REPLAY']
const TARGET = targetFromEnv()
const DB_URL = TARGET.url
const OUT = resolve(process.env['FUZZ_OUT'] ?? join(__dirname, 'findings'))
/** Evaluations a shrink may spend before it stops with what it has */
const SHRINK_BUDGET = Number(process.env['FUZZ_SHRINK_BUDGET'] ?? 80)
/** Failures of one kind (oracle and reason) shrunk per run: the rest are only counted */
const MAX_SHRINKS = Number(process.env['FUZZ_MAX_SHRINKS'] ?? 3)
const OVERRIDES = 'src/supabase.overrides.ts'

const FAMILIES: Family<never>[] = [
  groupingFamily,
  setsFamily,
  joinsFamily,
  exoticFamily,
] as Family<never>[]

const exec = execIn(TARGET.rest)

type Oracle = 'hard' | 'wrong-refusal-grouping' | 'grouping-proof' | 'suspect-refusal'
const ORACLES: Oracle[] = ['hard', 'wrong-refusal-grouping', 'grouping-proof', 'suspect-refusal']
interface Failure {
  oracle: Oracle
  column: string
  reason: string
  /** What shrinking keeps constant */
  target: string
  /** What deduplicates findings: the oracle, the reason and the column's expression and query shape, normalized */
  key: string
  /** The query type of the column, as the database reports it, and the type it is declared with */
  type: string
  declared: string
  rows: unknown[][]
  call: string
  /** The fill the rows and the call were observed in */
  fill: number
  refusal?: string
}
interface CaseResult {
  status: 'ok' | 'generator-error' | 'mapper-issue'
  error?: string
  failures: Failure[]
  plan?: Plan
  /** Only with `details`: the row type the mapper prints, the diagnostics and, per failure, its repro and replay */
  detail?: {
    rowType: string
    verdict: string[]
    make(f: Failure): { repro: string; replay: NullabilityReplay }
  }
}

const normalize = (s: string): string =>
  s
    .replace(SCHEMA_NAME, 'S')
    .replace(/'[^']*'/g, 'L')
    .replace(/\d+/g, 'N')
    .replace(/\s+/g, ' ')

const newStats = (features: readonly string[]) => ({
  cases: 0,
  ok: 0,
  generatorErrors: 0,
  mapperIssues: 0,
  raw: Object.fromEntries(ORACLES.map((o) => [o, 0])) as Record<Oracle, number>,
  unique: Object.fromEntries(ORACLES.map((o) => [o, 0])) as Record<Oracle, number>,
  features: Object.fromEntries(features.map((f) => [f, 0])) as Record<string, number>,
  generatorErrorSamples: new Map<string, number>(),
  mapperIssueSamples: new Map<string, number>(),
  /** Refusals by reason: the count and one example, of the cases that were not shrunk too */
  reasons: new Map<string, { n: number; example: string }>(),
  evalMs: 0,
  shrinkMs: 0,
  columns: { proven: 0, refused: 0, open: 0 },
  declaredDiffers: 0,
  paramCases: 0,
})
type Stats = ReturnType<typeof newStats>

let counter = 0
const shrunk = new Map<string, number>()
const prefix = schemaPrefix('', SEED)
const nextSchema = (): string => `${prefix}_${++counter}`

interface Deps {
  client: Client
  generator: ReturnType<typeof createGenerator>
  stats: Stats
  /** The schema the plan was rendered for (replay), instead of a new numbered one */
  fixedSchema?: string
}

const NOT_NULL_NOTE = /nullable: false for '(\w+)' says what the generator already proves/
const REFUSAL = /makes '(\w+)' NULL whatever the data holds \((.*)\)\s*$/s

/** The types a column of the type `typid` may be declared with, the type itself first (assignment coercions only) */
async function candidates(client: Client, typid: number, schema: string): Promise<string[]> {
  const q = async (text: string, values: unknown[]): Promise<string[]> =>
    (await client.query(text, values)).rows.map((r) => String(r['t']))
  const self = await q(`select pg_catalog.format_type($1::oid, null) as t`, [typid])
  const baseId = Number(
    (
      await client.query(
        `select case when typtype = 'd' then typbasetype else oid end as b from pg_type where oid = $1`,
        [typid]
      )
    ).rows[0]!['b']
  )
  const base =
    baseId === typid ? [] : await q(`select pg_catalog.format_type($1::oid, null) as t`, [baseId])
  const domains = await q(
    `select pg_catalog.format_type(t.oid, null) as t from pg_type t join pg_namespace n on n.oid = t.typnamespace
      where t.typtype = 'd' and t.typbasetype = $1 and n.nspname = $2 and t.oid <> $3 order by t.typname`,
    [baseId, schema, typid]
  )
  const casts = await q(
    `select pg_catalog.format_type(c.casttarget, null) as t
       from pg_cast c join pg_type t on t.oid = c.casttarget join pg_namespace n on n.oid = t.typnamespace
      where c.castsource = $1 and c.castcontext in ('i', 'a') and c.casttarget <> $1
        and (n.nspname = $2 or t.typname in ('int2','int4','int8','numeric','float4','float8','text','varchar','bpchar','bool'))
      order by c.casttarget`,
    [baseId, schema]
  )
  // any type reaches a string type by its I/O functions in an assignment
  const io = await q(
    `select pg_catalog.format_type(oid, null) as t from pg_type where oid = 'pg_catalog.text'::regtype`,
    []
  )
  const seen = new Set<string>()
  return [...self, ...base, ...domains, ...casts, ...io].filter((t) => !seen.has(t) && seen.add(t))
}

/**
 * The statements of a repro the function does not need: the types and tables it never names, their data, and the user
 * casts that lead to a type that is gone. A cast the function does not use but whose two types stay is kept.
 */
function prune(statements: string[], create: string): string[] {
  const escape = (n: string): string => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const mentions = (text: string, name: string): boolean =>
    new RegExp(`${escape(name)}(?![\\w])`).test(text)
  const defines = (st: string): string | null =>
    /^CREATE (?:TYPE|DOMAIN|TABLE) (\S+) /.exec(st)?.[1] ?? null
  const dataOf = (st: string): string | null => /^INSERT INTO (\S+) /.exec(st)?.[1] ?? null
  let kept = statements.filter((st) => !st.startsWith('TRUNCATE'))
  for (;;) {
    const next = kept.filter((st, i) => {
      const name = defines(st)
      if (name !== null) {
        const users = [
          create,
          ...kept.filter((o, j) => j !== i && !/^(INSERT|CREATE CAST|CREATE FUNCTION)/.test(o)),
        ]
        return users.some((u) => mentions(u, name))
      }
      const table = dataOf(st)
      if (table !== null) return kept.some((o) => defines(o) === table)
      const cast = /^CREATE CAST \((\S+) AS (\S+?)\)/.exec(st)
      if (cast) {
        return [cast[1]!, cast[2]!].every(
          (t) => !/^fz\w*\./.test(t) || kept.some((o) => defines(o) === t.replace(/\[\]$/, ''))
        )
      }
      const fn = /^CREATE FUNCTION (\S+?)\(/.exec(st)
      if (fn && /\.cx\d+$/.test(fn[1]!))
        return kept.some((o) => o.startsWith('CREATE CAST') && mentions(o, fn[1]!))
      return true
    })
    if (next.length === kept.length) break
    kept = next
  }
  return kept
}

async function runCase(
  spec: unknown,
  family: Family<never>,
  deps: Deps,
  details: boolean,
  plan0?: Plan
): Promise<CaseResult> {
  const { client, generator, stats } = deps
  const schema = deps.fixedSchema ?? nextSchema()
  const plan = plan0 ?? family.render(spec as never, schema)
  const generatorError = (stage: string, e: unknown): CaseResult => {
    const message = `${stage}: ${(e as Error).message}`
    if (/ECONNREFUSED|Connection terminated|ECONNRESET/.test(message)) throw e
    return { status: 'generator-error', error: message, failures: [], plan }
  }
  try {
    await client.query(`SET statement_timeout = '8s'`)
    // ---- schema, and the type of each output column, read from a view of the query under the function's path
    for (const s of plan.ddl) {
      try {
        await client.query(s)
      } catch (e) {
        return generatorError(`ddl (${s.slice(0, 60)})`, e)
      }
    }
    let columns: { name: string; typid: number; type: string }[] = []
    // the type each column is declared with in RETURNS TABLE: the query's own or one it is assigned to
    const declared: string[] = []
    if (plan.exact) {
      // replay: the function is created as it was saved
      columns = plan.exact.columns.map((c) => ({ ...c, typid: 0 }))
      declared.push(...plan.exact.declared)
    } else {
      try {
        await client.query(`SET search_path = ${plan.path}`)
        try {
          await client.query(`CREATE VIEW ${schema}.pv AS ${plan.body('view')}`)
        } finally {
          await client.query(`RESET search_path`)
        }
        columns = (
          await client.query(
            `select a.attname as name, a.atttypid::int as typid, pg_catalog.format_type(a.atttypid, a.atttypmod) as type
             from pg_attribute a where a.attrelid = '${schema}.pv'::regclass and a.attnum > 0 and not a.attisdropped
            order by a.attnum`
          )
        ).rows
        await client.query(`DROP VIEW ${schema}.pv`)
      } catch (e) {
        return generatorError('query', e)
      }
      try {
        for (let j = 0; j < columns.length; j++) {
          const pick = (plan.declare[j] ?? 0) % 7
          if (pick === 0) {
            declared.push(columns[j]!.type)
            continue
          }
          const cands = await candidates(client, columns[j]!.typid, schema)
          declared.push(
            cands.length > 1 ? cands[1 + ((pick - 1) % (cands.length - 1))]! : columns[j]!.type
          )
        }
      } catch (e) {
        return generatorError('declared types', e)
      }
    }
    const typesDiffer = declared.some((d, j) => d !== columns[j]!.type)
    const paramList = plan.params.map((p) => `${p.name} ${p.type}`).join(', ')
    const create = `CREATE FUNCTION ${schema}.f(${paramList}) RETURNS TABLE(${columns
      .map((c, j) => `${c.name} ${declared[j]}`)
      .join(
        ', '
      )}) LANGUAGE sql ${plan.strict ? 'STRICT ' : ''}STABLE SET search_path = ${plan.path} AS $fz$ ${plan.body('fn')} $fz$`
    try {
      await client.query(create)
    } catch (e) {
      return generatorError('function', e)
    }
    const signature = (
      await client.query(
        `select string_agg(pg_catalog.format_type(u.t, null), ',' order by u.o) as s
           from pg_proc p, unnest(p.proargtypes::oid[]) with ordinality as u(t, o)
          where p.pronamespace = '${schema}'::regnamespace and p.proname = 'f'`
      )
    ).rows[0]?.['s'] as string | null | undefined
    const overloadKey = `${schema}.f(${signature ?? ''})`

    // ---- what PostgreSQL returns: the function, per fill and per argument list
    const names = columns.map((c) => c.name)
    type Observed = { rows: unknown[][]; call: string; fill: number }
    const observed: Observed[] = []
    for (let i = 0; i < plan.fills.length; i++) {
      try {
        for (const s of plan.fills[i]!) await client.query(s)
        for (const a of plan.args) {
          const call = `SELECT * FROM ${schema}.f(${a.join(', ')})`
          observed.push({
            rows: (await client.query({ text: call, rowMode: 'array' })).rows,
            call,
            fill: i,
          })
        }
      } catch (e) {
        return generatorError(`fill ${i}`, e)
      }
    }

    // ---- the mapper, with every output column declared `nullable: false`
    const declare = names.map((n) => `${n}: { nullable: false }`).join(', ')
    const overrides = (fields: string): string =>
      `export type Overrides = {\n  functions: {\n    '${overloadKey}': { returns: { fields: { ${fields} } }, reason: 'fuzz' },\n  }\n}\n`
    const callArgs =
      plan.params.length === 0
        ? ''
        : `, { ${plan.params.map((p) => `${p.name}: null as never`).join(', ')} }`
    const acquired = await acquireSchema(
      {
        source: 'postgrest',
        dbUrl: DB_URL,
        config: {
          'db-schemas': schema,
          'db-extra-search-path': 'extensions',
          'db-anon-role': 'anon',
        },
      },
      { exec }
    )
    const project = await createTempProject(acquired, {
      'src/app.ts': `supabase.rpc('f'${callArgs})\n`,
      [OVERRIDES]: overrides(declare),
    })
    const options = (): Parameters<typeof generateFrom>[1] => ({
      configFileName: project.configFileName,
      options: {
        ...project.options,
        defaultSchema: schema,
        unplanned: 'error',
        overrides: OVERRIDES,
      },
    })
    const proven = new Set<string>()
    const refused = new Map<string, string>()
    const verdict: string[] = []
    let rowType = ''
    try {
      const result = await generateFrom(generator, options())
      for (const d of result.diagnostics) {
        const text = String(d.messageText)
        verdict.push(text)
        if (d.code === DiagnosticCode.OverridesConflict) {
          const m = REFUSAL.exec(text)
          if (m) refused.set(m[1]!, m[2]!)
          else return { status: 'mapper-issue', error: text, failures: [], plan }
        } else {
          return { status: 'mapper-issue', error: text, failures: [], plan }
        }
      }
      // a declaration that says what the generator already proves is a warning of the run, not a diagnostic
      for (const w of [...result.warnings, ...(result.overrides?.warnings ?? [])]) {
        verdict.push(w)
        const m = NOT_NULL_NOTE.exec(w)
        if (m) proven.add(m[1]!)
        else if (/declares? .*not found|no overload|unplanned/i.test(w))
          return { status: 'mapper-issue', error: w, failures: [], plan }
      }
      if (details) {
        project.write(OVERRIDES, 'export type Overrides = {}\n')
        const plain = await generateFrom(generator, options())
        const start = plain.text.indexOf(`'f|${schema}|f|`)
        const m = /row: PgrstObject<\{ (.*?) \}>/.exec(
          plain.text.slice(start, plain.text.indexOf('\n    }', start))
        )
        rowType = m ? m[1]! : '(not found)'
      }
    } finally {
      project.remove()
    }
    if (process.env['FUZZ_DEBUG']) {
      say(`-- ${plan.body('fn')}\n${verdict.map((v) => `   ${v}`).join('\n')}`)
    }
    stats.columns.proven += proven.size
    stats.columns.refused += refused.size
    stats.columns.open += names.length - proven.size - refused.size
    if (typesDiffer) stats.declaredDiffers++
    if (plan.params.length > 0) stats.paramCases++

    // ---- the oracles
    const failures: Failure[] = []
    const at = (name: string): number => names.indexOf(name)
    const shape = (name: string): string =>
      plan.shape
        ? `${name.replace(/\d+/g, 'N')}|${normalize(plan.shape(name))}`
        : normalize(plan.body('view'))
    const base = (oracle: Oracle, name: string, reason: string, o: Observed): Failure => ({
      oracle,
      column: name,
      reason,
      target: `${oracle}|${normalize(reason)}`,
      key: `${oracle}|${normalize(reason)}|${shape(name)}`,
      type: columns[at(name)]!.type,
      declared: declared[at(name)]!,
      rows: o.rows,
      call: o.call,
      fill: o.fill,
    })
    for (const name of proven) {
      const j = at(name)
      const hit = observed.find((o) => o.rows.some((r) => r[j] === null))
      if (hit) {
        failures.push({
          ...base('hard', name, 'proven non-null', hit),
          target: 'hard',
        })
      } else if (plan.grouping) {
        failures.push({
          ...base('grouping-proof', name, 'proven non-null on the opaque boundary', observed[0]!),
          target: 'grouping-proof',
        })
      }
    }
    for (const [name, reason] of refused) {
      const j = at(name)
      const everNull = observed.some((o) => o.rows.some((r) => r[j] === null))
      if (plan.grouping) {
        failures.push({
          ...base('wrong-refusal-grouping', name, reason, observed[0]!),
          refusal: reason,
          target: 'wrong-refusal-grouping',
        })
      } else if (!everNull) {
        failures.push({
          ...base('suspect-refusal', name, reason, observed[0]!),
          refusal: reason,
        })
      }
    }
    const out: CaseResult = { status: 'ok', failures, plan }
    if (details) {
      const make = (f: Failure): { repro: string; replay: NullabilityReplay } => {
        const fill = plan.fills[f.fill] ?? []
        const repro = [
          ...prune([...plan.ddl.filter((s) => !s.startsWith('GRANT')), ...fill], create),
          create,
          ...plan.args.map((a) => `SELECT * FROM ${schema}.f(${a.join(', ')})`),
        ]
          .map((s) => (s.endsWith(';') || s.startsWith('--') ? s : `${s};`))
          .join('\n')
          .replace(new RegExp(schema, 'g'), 'fz')
        const tok = (t: string): string => tokenize(t, schema)
        return {
          repro,
          replay: {
            ddl: plan.ddl.map(tok),
            path: tok(plan.path),
            fill: fill.map(tok),
            params: plan.params.map((p) => ({ name: p.name, type: tok(p.type) })),
            strict: plan.strict,
            bodyFn: tok(plan.body('fn')),
            bodyView: tok(plan.body('view')),
            columns: columns.map((c) => ({ name: c.name, type: tok(c.type) })),
            declared: declared.map(tok),
            args: plan.args.map((a) => a.map(tok)),
            grouping: plan.grouping,
          },
        }
      }
      out.detail = { rowType, verdict, make }
    }
    return out
  } finally {
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined)
  }
}

// -----------------------------------------------------------------------------------------------------------------

function record(
  family: string,
  failure: Failure,
  seed: number,
  r: CaseResult,
  known: Set<string>,
  stats: Stats
): void {
  if (known.has(failure.key)) return
  known.add(failure.key)
  stats.unique[failure.oracle]++
  const d = r.detail!
  const made = d.make(failure)
  const entry = {
    format: FORMAT,
    family: 'nullability' as const,
    subfamily: family,
    oracle: failure.oracle,
    column: failure.column,
    key: failure.key,
    seed,
    control: false,
    refusal: failure.refusal ?? null,
    queryType: failure.type,
    declaredType: failure.declared,
    mapperRowType: d.rowType,
    mapperDiagnostics: d.verdict,
    observedCall: failure.call,
    observedRows: failure.rows.slice(0, 12),
    repro: made.repro,
    replay: made.replay,
  }
  appendFileSync(join(OUT, `${family}.jsonl`), `${JSON.stringify(entry)}\n`)
  appendFileSync(
    join(OUT, `${family}.md`),
    [
      `## ${failure.oracle}: \`${failure.column}\` (seed ${seed})`,
      '',
      `- dedup key: \`${failure.key}\``,
      `- query type: \`${failure.type}\`, declared as \`${failure.declared}\``,
      `- mapper row type: \`${d.rowType}\``,
      `- refusal: ${failure.refusal ?? 'none (the column is proven non-null)'}`,
      `- observed (\`${failure.call}\`, first rows): \`${JSON.stringify(entry.observedRows)}\``,
      '',
      '```sql',
      made.repro,
      '```',
      '',
      '',
    ].join('\n')
  )
}

async function runFamily(
  family: Family<never>,
  deps: Omit<Deps, 'stats'>,
  harness: ReturnType<typeof harnessErrors>
): Promise<void> {
  const stats = newStats(family.features)
  const d: Deps = { ...deps, stats }
  const known = new Set<string>()
  const jsonl = join(OUT, `${family.name}.jsonl`)
  if (existsSync(jsonl)) {
    for (const line of readFileSync(jsonl, 'utf8').split('\n')) {
      if (line) known.add((JSON.parse(line) as { key: string }).key)
    }
  }
  const started = Date.now()
  for (let i = 0; i < CASES; i++) {
    const caseSeed = (SEED * 1_000_003 + i) % 2_147_483_647
    let target: string | null = null
    let first = true
    let shrinkEvaluations = 0
    let skipShrink = false
    const property = fc.asyncProperty(family.arb, async (spec: unknown) => {
      // a shrink that is over budget (or not wanted) passes every candidate at once
      if (target !== null && (skipShrink || ++shrinkEvaluations > SHRINK_BUDGET)) return true
      const t0 = Date.now()
      const r = await runCase(spec, family, d, false)
      const dt = Date.now() - t0
      if (first) {
        first = false
        stats.cases++
        stats.evalMs += dt
        if (r.status === 'ok') {
          stats.ok++
          for (const f of r.plan!.features) stats.features[f] = (stats.features[f] ?? 0) + 1
        } else if (r.status === 'generator-error') {
          stats.generatorErrors++
          const key = normalize(r.error ?? '').slice(0, 160)
          stats.generatorErrorSamples.set(key, (stats.generatorErrorSamples.get(key) ?? 0) + 1)
          appendFileSync(
            join(OUT, `${family.name}-generator-errors.jsonl`),
            `${JSON.stringify({ seed: caseSeed, error: r.error, query: r.plan?.body('fn'), ddl: r.plan?.ddl })}\n`
          )
        } else {
          stats.mapperIssues++
          const key = normalize(r.error ?? '').slice(0, 160)
          stats.mapperIssueSamples.set(key, (stats.mapperIssueSamples.get(key) ?? 0) + 1)
          appendFileSync(
            join(OUT, `${family.name}-mapper-issues.jsonl`),
            `${JSON.stringify({ seed: caseSeed, error: r.error, query: r.plan?.body('fn') })}\n`
          )
        }
        for (const f of r.failures) {
          if (f.oracle === 'suspect-refusal' || f.oracle === 'wrong-refusal-grouping') {
            const k = `${f.oracle}: ${normalize(f.reason).slice(0, 110)}`
            const cur = stats.reasons.get(k)
            if (cur) cur.n++
            else
              stats.reasons.set(k, {
                n: 1,
                example: `seed ${caseSeed}: ${r.plan!.body('fn').slice(0, 300)}`,
              })
          }
        }
      } else {
        stats.shrinkMs += dt
      }
      if (target === null) {
        if (r.failures.length === 0) return true
        for (const f of r.failures) stats.raw[f.oracle]++
        target = r.failures[0]!.target
        const done = shrunk.get(target) ?? 0
        // a refusal of a column that is never NULL is not a bug by itself: one example per reason is enough
        const limit = r.failures[0]!.oracle === 'suspect-refusal' ? 1 : MAX_SHRINKS
        if (done >= limit) skipShrink = true
        else shrunk.set(target, done + 1)
        return false
      }
      return !r.failures.some((f) => f.target === target)
    })
    const result = await fc.check(property, { seed: caseSeed, numRuns: 1, verbose: 0 })
    // an exception of the harness (a failure with no oracle behind it) is reported, not dropped
    if (isHarnessError(result, target !== null)) {
      harness.record(family.name, caseSeed, result)
      say(`  harness error in ${family.name}, seed ${caseSeed}: ${String(result.errorInstance)}`)
    } else if (result.failed && result.counterexample && !skipShrink) {
      const spec = result.counterexample[0]
      const r = await runCase(spec, family, d, true)
      for (const f of r.failures.filter((x) => x.target === target)) {
        record(family.name, f, caseSeed, r, known, stats)
      }
    }
    if ((i + 1) % 25 === 0)
      say(`  ${family.name} ${i + 1}/${CASES} cases, ${stats.generatorErrors} generator errors`)
  }
  const elapsed = (Date.now() - started) / 1000
  const evalSeconds = stats.evalMs / 1000
  say('')
  say(
    `${family.name}: seed ${SEED}, ${CASES} cases in ${elapsed.toFixed(1)}s (shrinking ${(stats.shrinkMs / 1000).toFixed(1)}s)`
  )
  say(
    `throughput: ${(stats.cases / Math.max(evalSeconds, 0.001)).toFixed(2)} cases/s (excluding shrinking), ${(stats.cases / elapsed).toFixed(2)} cases/s overall`
  )
  say(
    `generator errors: ${stats.generatorErrors}/${stats.cases} (${((100 * stats.generatorErrors) / Math.max(stats.cases, 1)).toFixed(1)}%), mapper issues: ${stats.mapperIssues}`
  )
  for (const [k, n] of [...stats.generatorErrorSamples].sort((a, b) => b[1] - a[1]).slice(0, 6)) {
    say(`  generator error ${n}x ${k}`)
  }
  for (const [k, n] of [...stats.mapperIssueSamples].sort((a, b) => b[1] - a[1]).slice(0, 6)) {
    say(`  mapper issue ${n}x ${k}`)
  }
  say(
    `columns (every evaluation, shrinking included): ${stats.columns.proven} proven non-null, ${stats.columns.refused} refused, ${stats.columns.open} neither; declared type differs in ${stats.declaredDiffers} evaluations, ${stats.paramCases} with parameters`
  )
  say(
    `findings (raw / unique): ${ORACLES.map((o) => `${o} ${stats.raw[o]}/${stats.unique[o]}`).join(', ')}`
  )
  for (const [k, v] of [...stats.reasons].sort((a, b) => b[1].n - a[1].n).slice(0, 30)) {
    say(`  ${String(v.n).padStart(4)}x ${k}\n        e.g. ${v.example.replace(/\n/g, ' ')}`)
  }
  say(`coverage (cases using each grammar feature, of ${stats.ok} completed):`)
  say(
    Object.entries(stats.features)
      .map(([f, n]) => `  ${f.padEnd(26)} ${n}`)
      .join('\n')
  )
  say(`findings: ${OUT}/${family.name}.md`)
}

/**
 * Replays saved counterexamples (a jsonl file of format 1) against the mapper as it is now: the schema, the failing fill,
 * the function as it was created (declared types, parameters, STRICT) and the calls are run again in a schema of this
 * run, and the verdict is the same oracle on the same column (SAME), nothing (GONE) or something else (CHANGED).
 */
async function replay(
  file: string,
  seeds: Set<number> | null,
  deps: Omit<Deps, 'stats'>
): Promise<void> {
  const verdicts: Verdict[] = []
  for (const e of readEntries(file, 'nullability')) {
    if (seeds && !seeds.has(e.seed)) continue
    verdicts.push(await replayEntry(e, deps))
  }
  summarizeReplay('nullability', verdicts)
}

async function replayEntry(e: Entry<'nullability'>, deps: Omit<Deps, 'stats'>): Promise<Verdict> {
  const schema = nextSchema()
  const r = e.replay
  const d = (t: string): string => detokenize(t, schema)
  const plan: Plan = {
    ddl: r.ddl.map(d),
    path: d(r.path),
    fills: [r.fill.map(d)],
    params: r.params.map((p) => ({ name: p.name, type: d(p.type) })),
    strict: r.strict,
    body: (mode) => d(mode === 'fn' ? r.bodyFn : r.bodyView),
    declare: [],
    args: r.args.map((a) => a.map(d)),
    features: new Set(),
    grouping: r.grouping,
    exact: {
      columns: r.columns.map((c) => ({ name: c.name, type: d(c.type) })),
      declared: r.declared.map(d),
    },
  }
  const stats = newStats([])
  const res = await runCase(
    undefined,
    // the family is not used: the plan is given
    groupingFamily as Family<never>,
    { ...deps, stats, fixedSchema: schema },
    false,
    plan
  )
  const verdict: Verdict = res.status === 'ok' ? verdictOf(e, res.failures) : 'ERROR'
  const now = res.failures.map((f) => `${f.oracle}(${f.column})`).join(', ')
  say(
    `replay seed ${e.seed} (${e.oracle} on ${e.column}): ${verdict}${res.status === 'ok' ? (now ? ` [${now}]` : '') : ` [${res.status}: ${res.error}]`}`
  )
  return verdict
}

describe('nullability fuzz', () => {
  it(
    REPLAY ? `replay ${REPLAY}` : `${FAMILY}: seed ${SEED}, ${CASES} cases`,
    async () => {
      if (REPLAY && readEntries(REPLAY, 'nullability').length === 0) return
      mkdirSync(OUT, { recursive: true })
      const client = await connectFuzz(TARGET)
      const generator = createGenerator({ wasmPath: plannerWasmPath(), cacheDirectory: false })
      const harness = harnessErrors(OUT)
      const deps = { client, generator }
      try {
        await dropRunSchemas(client, prefix)
        if (REPLAY) {
          const seeds = process.env['FUZZ_REPLAY_SEEDS']
          await replay(REPLAY, seeds ? new Set(seeds.split(',').map(Number)) : null, deps)
        } else {
          const picked = FAMILY === 'all' ? FAMILIES : FAMILIES.filter((f) => f.name === FAMILY)
          if (picked.length === 0) throw new Error(`unknown family ${FAMILY}`)
          for (const f of picked) await runFamily(f, deps, harness)
        }
      } finally {
        await dropRunSchemas(client, prefix)
        await client.end()
        await generator.close?.()
      }
      if (harness.count() > 0) {
        throw new Error(
          `${harness.count()} harness errors (see ${OUT}/*-harness-errors.jsonl): the run is not trustworthy`
        )
      }
    },
    86_400_000
  )
})
