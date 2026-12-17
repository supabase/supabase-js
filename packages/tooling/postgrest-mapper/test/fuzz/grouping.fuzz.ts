import { appendFileSync, existsSync, mkdirSync, readFileSync, writeSync } from 'node:fs'
import { join, resolve } from 'node:path'
import fc = require('fast-check')
import { Client } from 'pg'
import { acquireSchema, createGenerator, nodeExec, type ExecFn } from '../../src'
import { DiagnosticCode } from '../../src/content-mapper/options'
import { generateFrom } from '../../src/generate/generate'
import { plannerWasmPath } from '../support/acquired'
import { createTempProject } from '../support/project'
import { SEARCH_PATHS, caseArb, type CaseSpec } from './model'
import { ALL_FEATURES, render, type Rendered } from './render'

/**
 * A seeded differential fuzzer for the nullability the mapper types a SQL function with a grouping query. Each case is
 * a small random schema and one `LANGUAGE sql` function whose body groups; the mapper's verdicts on its output columns
 * are checked against what PostgreSQL returns for three fills of the tables:
 *
 *  - hard: a column the mapper proves non-null (the declaration `nullable: false` only warns that it says what is
 *    already proven) is NULL in some fill;
 *  - wrong-refusal-grouping: a column declared `nullable: false` is refused because a grouping set omits what it
 *    reads, yet its rows of the sets that omit that are never NULL (a row is of an omitting set when the
 *    `GROUPING()` bit of a key the column reads is 1);
 *  - suspect-refusal: any other refusal of a column that is never NULL in any fill.
 *
 * Missed refusals are not checked. Fill 0 has no NULL in the tables, so a NULL there is the query's own. It runs
 * under jest only for its TypeScript and module support (`run.cjs`); the configuration matches `*.fuzz.ts`, which the
 * default one does not.
 */

const SEED = Number(process.env['FUZZ_SEED'] ?? 1)
const CASES = Number(process.env['FUZZ_CASES'] ?? 100)
const DB_URL = process.env['FUZZ_DB_URL'] ?? 'postgres://postgres:postgres@127.0.0.1:54399/postgres'
const REST = process.env['FUZZ_REST_CONTAINER'] ?? 'pg-fuzz-grouping-rest'
const OUT = resolve(process.env['FUZZ_OUT'] ?? join(__dirname, 'findings'))
/** Evaluations a shrink may spend before it stops with what it has */
const SHRINK_BUDGET = Number(process.env['FUZZ_SHRINK_BUDGET'] ?? 80)
/** Failures of one kind (oracle and reason) shrunk per run: the rest are only counted */
const MAX_SHRINKS = Number(process.env['FUZZ_MAX_SHRINKS'] ?? 3)
const OVERRIDES = 'src/supabase.overrides.ts'

const say = (text: string): void => void writeSync(1, `${text}\n`)

// The schema dumps come from one PostgREST container that shares the database's network namespace: a `docker run`
// per case would cost seconds, a `docker exec` into it a few hundred milliseconds
const exec: ExecFn = (command, args, options) => {
  const flag = args[args.length - 1]
  if (command !== 'docker' || args[0] !== 'run' || flag === undefined) {
    return nodeExec(command, args, options)
  }
  const configured = Object.entries(options?.env ?? {}).filter(
    ([n]) => n.startsWith('PGRST_') && n !== 'PGRST_DB_URI'
  )
  return nodeExec(
    'docker',
    ['exec', ...configured.flatMap(([n, v]) => ['-e', `${n}=${v}`]), REST, 'postgrest', flag],
    options
  )
}

type Oracle = 'hard' | 'wrong-refusal-grouping' | 'suspect-refusal'
interface Failure {
  oracle: Oracle
  column: string
  reason: string
  /** What shrinking keeps constant */
  target: string
  /** What deduplicates findings: the oracle, the column's expression and the grouping, normalized */
  key: string
  fill: number
  rows: unknown[][]
  refusal?: string
}
interface CaseResult {
  status: 'ok' | 'generator-error' | 'mapper-issue'
  error?: string
  failures: Failure[]
  rendered?: Rendered
  /** Only with `details`: the SQL repro, the row type the mapper prints and the diagnostics */
  detail?: { repro: string; rowType: string; verdict: string[] }
}

const shrunk = new Map<string, number>()
const stats = {
  cases: 0,
  ok: 0,
  generatorErrors: 0,
  mapperIssues: 0,
  raw: { hard: 0, 'wrong-refusal-grouping': 0, 'suspect-refusal': 0 } as Record<Oracle, number>,
  unique: { hard: 0, 'wrong-refusal-grouping': 0, 'suspect-refusal': 0 } as Record<Oracle, number>,
  features: Object.fromEntries(ALL_FEATURES.map((f) => [f, 0])) as Record<string, number>,
  generatorErrorSamples: new Map<string, number>(),
  evalMs: 0,
  shrinkMs: 0,
  columns: { proven: 0, refused: 0, open: 0 },
  examples: new Map<Oracle, string>(),
}

let counter = 0

const normalize = (s: string): string => s.replace(/fz_\d+/g, 'S').replace(/\d+/g, 'N')

async function sameSchemaClean(client: Client): Promise<void> {
  const { rows } = await client.query(
    `select nspname from pg_namespace where nspname like 'fz\\_%'`
  )
  for (const r of rows) await client.query(`DROP SCHEMA "${r.nspname}" CASCADE`)
}

interface Deps {
  client: Client
  generator: ReturnType<typeof createGenerator>
}

const NOT_NULL_NOTE = /nullable: false for '(\w+)' says what the generator already proves/
const REFUSAL = /makes '(\w+)' NULL whatever the data holds \((.*)\)\s*$/s

async function runCase(spec: CaseSpec, deps: Deps, details: boolean): Promise<CaseResult> {
  const { client, generator } = deps
  const schema = `fz_${++counter}`
  const rendered = render(spec, schema)
  const generatorError = (stage: string, e: unknown): CaseResult => {
    const message = `${stage}: ${(e as Error).message}`
    if (/ECONNREFUSED|Connection terminated|ECONNRESET/.test(message)) throw e
    return { status: 'generator-error', error: message, failures: [], rendered }
  }
  try {
    await client.query(`SET statement_timeout = '8s'`)
    // ---- schema, and the type of each output column, read from a view of the query under the function's path
    for (const s of rendered.ddl) {
      try {
        await client.query(s)
      } catch (e) {
        return generatorError(`ddl (${s.slice(0, 60)})`, e)
      }
    }
    let columns: { name: string; type: string }[]
    try {
      await client.query(`SET search_path = ${rendered.path}`)
      try {
        await client.query(`CREATE VIEW ${schema}.pv AS ${rendered.query}`)
      } finally {
        await client.query(`RESET search_path`)
      }
      columns = (
        await client.query(
          `select a.attname as name, pg_catalog.format_type(a.atttypid, a.atttypmod) as type
             from pg_attribute a where a.attrelid = '${schema}.pv'::regclass and a.attnum > 0 and not a.attisdropped
            order by a.attnum`
        )
      ).rows
      await client.query(`DROP VIEW ${schema}.pv`)
    } catch (e) {
      return generatorError('query', e)
    }
    const create = `CREATE FUNCTION ${schema}.f() RETURNS TABLE(${columns
      .map((c) => `${c.name} ${c.type}`)
      .join(
        ', '
      )}) LANGUAGE sql STABLE SET search_path = ${rendered.path} AS $fz$ ${rendered.query} $fz$`
    try {
      await client.query(create)
    } catch (e) {
      return generatorError('function', e)
    }

    // ---- what PostgreSQL returns: the function and, with the GROUPING() bits, the same query
    const names = columns.map((c) => c.name)
    const fn: unknown[][][] = []
    const probe: unknown[][][] = []
    for (let i = 0; i < rendered.fills.length; i++) {
      try {
        for (const s of rendered.fills[i]!) await client.query(s)
        fn.push(
          (await client.query({ text: `SELECT * FROM ${schema}.f()`, rowMode: 'array' })).rows
        )
        await client.query(`SET search_path = ${rendered.path}`)
        try {
          probe.push((await client.query({ text: rendered.probe, rowMode: 'array' })).rows)
        } finally {
          await client.query(`RESET search_path`)
        }
      } catch (e) {
        return generatorError(`fill ${i}`, e)
      }
    }

    // ---- the mapper, with every output column declared `nullable: false`
    const declare = names.map((n) => `${n}: { nullable: false }`).join(', ')
    const overrides = (fields: string): string =>
      `export type Overrides = {\n  functions: {\n    '${schema}.f()': { returns: { fields: { ${fields} } }, reason: 'fuzz' },\n  }\n}\n`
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
      'src/app.ts': `supabase.rpc('f')\n`,
      [OVERRIDES]: overrides(declare),
    })
    const run = (): ReturnType<typeof generateFrom> =>
      generateFrom(generator, {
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
      const result = await run()
      for (const d of result.diagnostics) {
        const text = String(d.messageText)
        verdict.push(text)
        if (d.code === DiagnosticCode.OverridesConflict) {
          const m = REFUSAL.exec(text)
          if (m) refused.set(m[1]!, m[2]!)
          else return { status: 'mapper-issue', error: text, failures: [], rendered }
        } else {
          return { status: 'mapper-issue', error: text, failures: [], rendered }
        }
      }
      // a declaration that says what the generator already proves is a warning of the run, not a diagnostic
      for (const w of [...result.warnings, ...(result.overrides?.warnings ?? [])]) {
        verdict.push(w)
        const m = NOT_NULL_NOTE.exec(w)
        if (m) proven.add(m[1]!)
      }
      if (details) {
        project.write(OVERRIDES, 'export type Overrides = {}\n')
        const plain = await generateFrom(generator, {
          configFileName: project.configFileName,
          options: {
            ...project.options,
            defaultSchema: schema,
            unplanned: 'error',
            overrides: OVERRIDES,
          },
        })
        const start = plain.text.indexOf(`'f|${schema}|f|*': {`)
        const m = /row: PgrstObject<\{ (.*?) \}>/.exec(
          plain.text.slice(start, plain.text.indexOf('\n    }', start))
        )
        rowType = m ? m[1]! : '(not found)'
      }
    } finally {
      project.remove()
    }
    if (process.env['FUZZ_DEBUG']) {
      say(`-- ${rendered.query}\n${verdict.map((v) => `   ${v}`).join('\n')}`)
    }
    stats.columns.proven += proven.size
    stats.columns.refused += refused.size
    stats.columns.open += names.length - proven.size - refused.size

    // ---- the oracles
    const failures: Failure[] = []
    const at = (name: string): number => names.indexOf(name)
    const gAt = (u: number): number => names.length + u
    const exprOf = (name: string): string => {
      const m = /^o(\d+)$/.exec(name)
      return m ? rendered.outs[Number(m[1])]!.sql : `s.${name}`
    }
    const keysOf = (name: string): number[] => {
      const m = /^o(\d+)$/.exec(name)
      if (m) return rendered.outs[Number(m[1])]!.keys
      const star = /^c(\d+)$/.exec(name)
      const u = star ? rendered.used.indexOf(Number(star[1])) : -1
      return u >= 0 ? [u] : []
    }
    const shape = (oracle: string, reason: string, name: string): string =>
      `${oracle}|${normalize(reason)}|${normalize(exprOf(name))}|${normalize(rendered.groupBy)}`
    for (const name of proven) {
      const j = at(name)
      for (let f = 0; f < fn.length; f++) {
        const rows = fn[f]!
        if (rows.some((r) => r[j] === null)) {
          failures.push({
            oracle: 'hard',
            column: name,
            reason: 'proven non-null',
            target: 'hard',
            key: shape('hard', '', name),
            fill: f,
            rows,
          })
          break
        }
      }
    }
    for (const [name, reason] of refused) {
      const j = at(name)
      const everNull = fn.some((rows) => rows.some((r) => r[j] === null))
      if (everNull) continue
      const refs = keysOf(name)
      const omitted = probe.map((rows) =>
        rows.filter((r) => refs.some((u) => Number(r[gAt(u)]) === 1))
      )
      const groupingReason = /GROUPING SETS/.test(reason)
      const omittingRows = omitted.some((o) => o.length > 0)
      const oracle: Oracle =
        groupingReason && omittingRows ? 'wrong-refusal-grouping' : 'suspect-refusal'
      const fill = Math.max(
        0,
        omitted.findIndex((o) => o.length > 0)
      )
      failures.push({
        oracle,
        column: name,
        reason,
        target: `${oracle}|${reason}`,
        key: shape(oracle, reason, name),
        fill,
        rows: probe[fill]!,
        refusal: reason,
      })
    }
    const out: CaseResult = { status: 'ok', failures, rendered }
    if (details) {
      const keep = rendered.ddl.filter((s) => !s.startsWith('GRANT'))
      const fill = failures[0]?.fill ?? 0
      const repro = [
        ...keep,
        ...rendered.fills[fill]!,
        create,
        `SELECT * FROM ${schema}.f();`,
        `-- the query with the GROUPING() bit of each grouping key (1: the key is omitted from the row's set)`,
        `SET search_path = ${rendered.path};`,
        `${rendered.probe};`,
        `RESET search_path;`,
      ]
        .map((s) => (s.endsWith(';') || s.startsWith('--') ? s : `${s};`))
        .join('\n')
        .replace(new RegExp(schema, 'g'), 'fz')
      out.detail = { repro, rowType, verdict }
    }
    return out
  } finally {
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined)
  }
}

// -----------------------------------------------------------------------------------------------------------------

function record(
  failure: Failure,
  spec: CaseSpec,
  seed: number,
  r: CaseResult,
  known: Set<string>
): void {
  if (known.has(failure.key)) return
  known.add(failure.key)
  stats.unique[failure.oracle]++
  const d = r.detail!
  const entry = {
    oracle: failure.oracle,
    column: failure.column,
    key: failure.key,
    seed,
    path: SEARCH_PATHS[spec.path],
    refusal: failure.refusal ?? null,
    mapperRowType: d.rowType,
    mapperDiagnostics: d.verdict,
    observedFill: failure.fill,
    observedRows: failure.rows.slice(0, 12),
    repro: d.repro,
  }
  mkdirSync(OUT, { recursive: true })
  appendFileSync(join(OUT, 'grouping.jsonl'), `${JSON.stringify(entry)}\n`)
  appendFileSync(
    join(OUT, 'grouping.md'),
    [
      `## ${failure.oracle}: \`${failure.column}\` (seed ${seed})`,
      '',
      `- dedup key: \`${failure.key}\``,
      `- mapper row type: \`${d.rowType}\``,
      `- refusal: ${failure.refusal ?? 'none (the column is proven non-null)'}`,
      `- observed (fill ${failure.fill}, first rows): \`${JSON.stringify(entry.observedRows)}\``,
      '',
      '```sql',
      d.repro,
      '```',
      '',
      '',
    ].join('\n')
  )
  if (!stats.examples.has(failure.oracle)) stats.examples.set(failure.oracle, d.repro)
}

describe('grouping nullability fuzz', () => {
  it(`seed ${SEED}, ${CASES} cases`, async () => {
    const client = new Client({ connectionString: DB_URL })
    await client.connect()
    const generator = createGenerator({ wasmPath: plannerWasmPath(), cacheDirectory: false })
    const deps: Deps = { client, generator }
    await sameSchemaClean(client)
    const known = new Set<string>()
    const jsonl = join(OUT, 'grouping.jsonl')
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
      const property = fc.asyncProperty(caseArb, async (spec) => {
        // a shrink that is over budget (or not wanted) passes every candidate at once
        if (target !== null && (skipShrink || ++shrinkEvaluations > SHRINK_BUDGET)) return true
        const t0 = Date.now()
        const r = await runCase(spec, deps, false)
        const dt = Date.now() - t0
        if (first) {
          first = false
          stats.cases++
          stats.evalMs += dt
          if (r.status === 'ok') {
            stats.ok++
            for (const f of r.rendered!.features) stats.features[f] = (stats.features[f] ?? 0) + 1
          } else if (r.status === 'generator-error') {
            stats.generatorErrors++
            const key = normalize(r.error ?? '').slice(0, 160)
            stats.generatorErrorSamples.set(key, (stats.generatorErrorSamples.get(key) ?? 0) + 1)
            mkdirSync(OUT, { recursive: true })
            appendFileSync(
              join(OUT, 'generator-errors.jsonl'),
              `${JSON.stringify({ seed: caseSeed, error: r.error, query: r.rendered?.query })}\n`
            )
          } else {
            stats.mapperIssues++
            say(`mapper issue (seed ${caseSeed}): ${(r.error ?? '').slice(0, 200)}`)
          }
        } else {
          stats.shrinkMs += dt
        }
        if (target === null) {
          if (r.failures.length === 0) return true
          for (const f of r.failures) stats.raw[f.oracle]++
          target = r.failures[0]!.target
          const done = shrunk.get(target) ?? 0
          if (done >= MAX_SHRINKS) skipShrink = true
          else shrunk.set(target, done + 1)
          return false
        }
        return !r.failures.some((f) => f.target === target)
      })
      const result = await fc.check(property, { seed: caseSeed, numRuns: 1, verbose: 0 })
      if (result.failed && result.counterexample && !skipShrink) {
        const spec = result.counterexample[0] as CaseSpec
        const r = await runCase(spec, deps, true)
        for (const f of r.failures.filter((x) => x.target === target)) {
          record(f, spec, caseSeed, r, known)
        }
      }
      if ((i + 1) % 25 === 0)
        say(`  ${i + 1}/${CASES} cases, ${stats.generatorErrors} generator errors`)
    }
    const elapsed = (Date.now() - started) / 1000
    await sameSchemaClean(client)
    await client.end()
    await generator.close?.()

    const evalSeconds = stats.evalMs / 1000
    say('')
    say(
      `seed ${SEED}, ${CASES} cases in ${elapsed.toFixed(1)}s (shrinking ${(stats.shrinkMs / 1000).toFixed(1)}s)`
    )
    say(
      `throughput: ${(stats.cases / Math.max(evalSeconds, 0.001)).toFixed(2)} cases/s (excluding shrinking), ${(stats.cases / elapsed).toFixed(2)} cases/s overall`
    )
    say(
      `generator errors: ${stats.generatorErrors}/${stats.cases} (${((100 * stats.generatorErrors) / Math.max(stats.cases, 1)).toFixed(1)}%), mapper issues: ${stats.mapperIssues}`
    )
    for (const [k, n] of [...stats.generatorErrorSamples].sort((a, b) => b[1] - a[1]).slice(0, 5)) {
      say(`  ${n}x ${k}`)
    }
    say(
      `columns (every evaluation, shrinking included): ${stats.columns.proven} proven non-null, ${stats.columns.refused} refused, ${stats.columns.open} neither`
    )
    say(
      `findings (raw / unique): ${(['hard', 'wrong-refusal-grouping', 'suspect-refusal'] as const)
        .map((o) => `${o} ${stats.raw[o]}/${stats.unique[o]}`)
        .join(', ')}`
    )
    say(`coverage (cases using each grammar feature, of ${stats.ok} completed):`)
    say(
      Object.entries(stats.features)
        .map(([f, n]) => `  ${f.padEnd(26)} ${n}`)
        .join('\n')
    )
    say(`findings: ${OUT}/grouping.md`)
  }, 86_400_000)
})
