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
  type RoutinesReplay,
  type Verdict,
} from './findings'
import { SCHEMA_NAME, connectFuzz, dropRunSchemas, schemaPrefix, targetFromEnv } from './guard'
import { describeException, execIn, isInfrastructureError, say } from './harness'
import { PATH_SQL } from './render'

/**
 * The routines family: the shape of the routine's result, rather than the query behind it. Four shapes, each a small
 * grammar over a schema with two enums (`e0`, `e1`), composite tables (`cu`, `bx`, `bx2`) and user casts between them,
 * some of which return NULL:
 *
 *  - comp: a routine whose single output is a composite (`RETURNS TABLE (name cu)`, `SETOF cu`, one `OUT` parameter),
 *    over a composite value whose attributes are partly NULL, and whose name may or may not be one of the attributes'
 *  - view: a view (or CTE, or subquery) over set operations, `VALUES`, `CASE` and `COALESCE` of enum values of the two
 *    types, read by a routine that returns the common type (or the other enum, through an assignment cast)
 *  - cast: a routine returning a one- or two-attribute composite whose body selects one value that is not a row, with a
 *    user cast from the value's type to the composite (PostgreSQL applies it to the whole row first)
 *  - srf: a scalar routine over `SELECT <constant> ORDER BY <set-returning function>`, `DISTINCT ON`, `LIMIT` and
 *    `OFFSET`, called with arguments that make the set empty (the routine then returns NULL)
 *
 * The oracle needs no declaration: the mapper generates the plain types of the routine, and an output typed non-null
 * that PostgreSQL returns NULL for is a `hard-<shape>` finding. Outputs typed nullable that never are NULL are counted.
 * `FUZZ_CONTROL=1` pretends every output was typed non-null (the positive control of the oracle) and `FUZZ_SHAPE=<shape>`
 * restricts the run to one shape. Run with `pnpm fuzz --family routines`.
 */

const SEED = Number(process.env['FUZZ_SEED'] ?? 1)
const CASES = Number(process.env['FUZZ_CASES'] ?? 100)
const FAMILY = process.env['FUZZ_FAMILY'] ?? 'routines'
const TARGET = targetFromEnv()
const DB_URL = TARGET.url
const REPLAY = process.env['FUZZ_REPLAY']
const OUT = resolve(process.env['FUZZ_OUT'] ?? join(__dirname, 'findings'))
const SHRINK_BUDGET = Number(process.env['FUZZ_SHRINK_BUDGET'] ?? 80)
const MAX_SHRINKS = Number(process.env['FUZZ_MAX_SHRINKS'] ?? 3)
const CONTROL = process.env['FUZZ_CONTROL'] === '1'
/** Restricts the run to one shape (`comp`, `view`, `cast` or `srf`) */
const SHAPE = process.env['FUZZ_SHAPE']

/** The user casts: `e1` to `e0` (0: none, 1: implicit, 2: assignment) and an enum to a composite (0: none, 1: assignment, 2: implicit) */
interface Univ {
  ec: { mode: number; strict: boolean; map: number[] }
  bc: { mode: number; strict: boolean; v: number; to: number }
  /** `cu.id` is NOT NULL */
  nn: boolean
}
/** An enum value: type (0: e0, 1: e1), kind and a label or column index */
interface Leaf {
  t: number
  k: number
  i: number
}
interface TArm {
  k: number
  a: Leaf
  b: Leaf
  c: number
}
interface Fill {
  t0: { k0: number | null; k1: number | null; k1n: number }[]
  cu: [number | null, boolean][]
  bx: (number | null)[]
}

interface Common {
  u: Univ
  path: number
  fills: [Fill, Fill]
}
type Spec = Common &
  (
    | {
        shape: 'comp'
        comp: number
        name: number
        expr: number
        ret: number
        from: number
        leaf: Leaf
      }
    | {
        shape: 'view'
        arms: TArm[]
        ops: number[]
        via: number
        where: number
        declAs: number
      }
    | { shape: 'cast'; items: number; ret: number; leaf: Leaf }
    | {
        shape: 'srf'
        rt: number
        leaf: Leaf
        srf: number
        tail: number
        from: number
        strict: boolean
        order: number
      }
  )

const LABELS = ['a', 'b', 'c']
const OPS = ['UNION', 'UNION ALL', 'INTERSECT', 'EXCEPT', 'INTERSECT ALL', 'EXCEPT ALL'] as const

const leafArb: fc.Arbitrary<Leaf> = fc.record({ t: fc.nat(1), k: fc.nat(3), i: fc.nat(2) })
const armArb: fc.Arbitrary<TArm> = fc.record({
  k: fc.nat(3),
  a: leafArb,
  b: leafArb,
  c: fc.nat(3),
})
const univArb: fc.Arbitrary<Univ> = fc.record({
  ec: fc.record({
    mode: fc.oneof({ arbitrary: fc.constant(1), weight: 3 }, { arbitrary: fc.nat(2), weight: 2 }),
    strict: fc.boolean(),
    // what each label of e1 becomes in e0: a label (0-2) or NULL (3)
    map: fc.array(
      fc.oneof({ arbitrary: fc.constant(3), weight: 2 }, { arbitrary: fc.nat(3), weight: 2 }),
      { minLength: 3, maxLength: 3 }
    ),
  }),
  bc: fc.record({
    mode: fc.oneof({ arbitrary: fc.constant(1), weight: 3 }, { arbitrary: fc.nat(2), weight: 2 }),
    strict: fc.boolean(),
    // the attribute of the composite the cast makes: NULL, the value, a constant
    v: fc.oneof({ arbitrary: fc.constant(0), weight: 3 }, { arbitrary: fc.nat(2), weight: 1 }),
    to: fc.nat(1),
  }),
  nn: fc.boolean(),
})
const fillArb: fc.Arbitrary<Fill> = fc.record({
  t0: fc.array(
    fc.record({
      k0: fc.option(fc.nat(2), { nil: null }),
      k1: fc.option(fc.nat(2), { nil: null }),
      k1n: fc.nat(2),
    }),
    { maxLength: 3 }
  ),
  cu: fc.array(fc.tuple(fc.option(fc.nat(3), { nil: null }), fc.boolean()), { maxLength: 2 }),
  bx: fc.array(fc.option(fc.nat(2), { nil: null }), { maxLength: 2 }),
})
const common = {
  u: univArb,
  path: fc.nat(4),
  fills: fc.tuple(fillArb, fillArb),
}
const specArb: fc.Arbitrary<Spec> = fc.oneof(
  fc.record({
    ...common,
    shape: fc.constant('comp' as const),
    comp: fc.nat(2),
    name: fc.nat(2),
    expr: fc.nat(6),
    ret: fc.oneof({ arbitrary: fc.constant(0), weight: 3 }, { arbitrary: fc.nat(2), weight: 1 }),
    from: fc.nat(2),
    leaf: leafArb,
  }),
  fc.record({
    ...common,
    shape: fc.constant('view' as const),
    arms: fc.array(armArb, { minLength: 2, maxLength: 3 }),
    ops: fc.array(fc.nat(5), { minLength: 2, maxLength: 2 }),
    via: fc.nat(3),
    where: fc.nat(2),
    declAs: fc.nat(2),
  }),
  fc.record({
    ...common,
    shape: fc.constant('cast' as const),
    items: fc.nat(1),
    ret: fc.nat(2),
    leaf: leafArb,
  }),
  fc.record({
    ...common,
    shape: fc.constant('srf' as const),
    rt: fc.nat(2),
    leaf: leafArb,
    srf: fc.nat(5),
    tail: fc.oneof(
      { arbitrary: fc.nat(8), weight: 3 },
      { arbitrary: fc.constantFrom(1, 2, 5), weight: 3 }
    ),
    from: fc.oneof({ arbitrary: fc.constant(0), weight: 3 }, { arbitrary: fc.nat(1), weight: 1 }),
    strict: fc.boolean(),
    order: fc.nat(1),
  })
)

interface Rendered {
  ddl: string[]
  fills: string[][]
  /** `CREATE VIEW` of the view shape, read for the type of its column (dropped when the body does not read it) */
  view: string | null
  /** The function, given the type of the view's column when there is one */
  create(viewType: string | null): string
  body: string
  /** The mapper's names of the output columns, in the order PostgreSQL returns them */
  columns: string[]
  /** The text of the calls (the arguments) */
  args: string[]
  params: string[]
  /** Whether the output is a scalar (`row: <type>`), not a row */
  scalar: boolean
  /** The declared type of the view's column when it differs from the view's (view shape) */
  declAs: ((t: string) => string) | null
}

function render(spec: Spec, s: string): Rendered {
  const e = (t: number): string => `${s}.e${t}`
  const u = spec.u
  const mixed = u.ec.mode === 1
  const leaf = (l: Leaf): string => {
    // without a cast every value is an `e0`; callers that cannot mix the two types have set `t` already
    const tt = u.ec.mode === 0 ? 0 : l.t
    const lab = LABELS[l.i % 3]!
    switch (l.k % 4) {
      case 1:
        return `NULL::${e(tt)}`
      case 2: {
        const col = tt === 0 ? 'k0' : l.i % 2 ? 'k1' : 'k1n'
        return `(SELECT x.${col} FROM ${s}.t0 x ORDER BY x.n LIMIT 1)`
      }
      case 3:
        return tt === 0 && u.ec.mode > 0 ? `'${lab}'::${e(1)}::${e(0)}` : `'${lab}'::${e(tt)}`
      default:
        return `'${lab}'::${e(tt)}`
    }
  }
  const mapTo = (i: number): string =>
    u.ec.map[i]! >= 3 ? `NULL::${e(0)}` : `'${LABELS[u.ec.map[i]!]}'::${e(0)}`
  const ddl: string[] = [
    `CREATE SCHEMA ${s}`,
    `CREATE TYPE ${e(0)} AS ENUM ('a', 'b', 'c')`,
    `CREATE TYPE ${e(1)} AS ENUM ('a', 'b', 'c')`,
    `CREATE TABLE ${s}.cu (id pg_catalog.int4${u.nn ? ' NOT NULL' : ''}, name pg_catalog.text)`,
    `CREATE TABLE ${s}.bx (k ${e(0)})`,
    `CREATE TABLE ${s}.bx2 (k ${e(0)}, z pg_catalog.int4)`,
    `CREATE TABLE ${s}.t0 (n pg_catalog.int4 PRIMARY KEY, k0 ${e(0)}, k1 ${e(1)}, k1n ${e(1)} NOT NULL)`,
  ]
  if (u.ec.mode > 0) {
    ddl.push(
      `CREATE FUNCTION ${s}.ce(x ${e(1)}) RETURNS ${e(0)} LANGUAGE sql IMMUTABLE ${u.ec.strict ? 'STRICT ' : ''}AS $c$ SELECT CASE x WHEN 'a' THEN ${mapTo(0)} WHEN 'b' THEN ${mapTo(1)} WHEN 'c' THEN ${mapTo(2)} END $c$`,
      `CREATE CAST (${e(1)} AS ${e(0)}) WITH FUNCTION ${s}.ce(${e(1)}) AS ${u.ec.mode === 1 ? 'IMPLICIT' : 'ASSIGNMENT'}`
    )
  }
  if (u.bc.mode > 0) {
    const val = [`NULL::${e(0)}`, 'x', `'a'::${e(0)}`][u.bc.v]!
    const to = u.bc.to % 2 === 0 ? 'bx' : 'bx2'
    const row = to === 'bx' ? `ROW(${val})` : `ROW(${val}, 1)`
    ddl.push(
      `CREATE FUNCTION ${s}.cb(x ${e(0)}) RETURNS ${s}.${to} LANGUAGE sql IMMUTABLE ${u.bc.strict ? 'STRICT ' : ''}AS $c$ SELECT ${row}::${s}.${to} $c$`,
      `CREATE CAST (${e(0)} AS ${s}.${to}) WITH FUNCTION ${s}.cb(${e(0)}) AS ${u.bc.mode === 1 ? 'ASSIGNMENT' : 'IMPLICIT'}`
    )
  }
  const path = PATH_SQL(spec.path, s)
  const fills = spec.fills.map((f) => {
    const lab = (i: number | null): string => (i === null ? 'NULL' : `'${LABELS[i]}'`)
    const out = [`TRUNCATE ${s}.t0, ${s}.cu, ${s}.bx, ${s}.bx2`]
    if (f.t0.length > 0) {
      out.push(
        `INSERT INTO ${s}.t0 VALUES ${f.t0.map((r, i) => `(${i + 1}, ${lab(r.k0)}, ${lab(r.k1)}, ${lab(r.k1n)})`).join(', ')}`
      )
    }
    const cu = f.cu.filter(([id]) => id !== null || !u.nn)
    if (cu.length > 0) {
      out.push(
        `INSERT INTO ${s}.cu VALUES ${cu.map(([id, n]) => `(${id ?? 'NULL'}, ${n ? "'x'" : 'NULL'})`).join(', ')}`
      )
    }
    if (f.bx.length > 0) {
      out.push(`INSERT INTO ${s}.bx VALUES ${f.bx.map((k) => `(${lab(k)})`).join(', ')}`)
      out.push(`INSERT INTO ${s}.bx2 VALUES ${f.bx.map((k) => `(${lab(k)}, 1)`).join(', ')}`)
    }
    return out
  })
  const base: Rendered = {
    ddl,
    fills,
    view: null,
    create: () => '',
    body: '',
    columns: [],
    args: [''],
    params: [],
    scalar: false,
    declAs: null,
  }
  switch (spec.shape) {
    case 'comp': {
      const attrs = [['id', 'name'], ['k'], ['k', 'z']][spec.comp % 3]!
      const comp = ['cu', 'bx', 'bx2'][spec.comp % 3]!
      const outName = [attrs[spec.name % attrs.length]!, 'x', attrs[attrs.length - 1]!][
        spec.name % 3
      ]!
      const e0 = `'${LABELS[spec.leaf.i % 3]}'::${e(0)}`
      const exprs = [
        [
          `'(1,)'::${s}.cu`,
          `'(,x)'::${s}.cu`,
          `ROW(1, NULL)::${s}.cu`,
          `ROW(NULL, 'x')::${s}.cu`,
          `NULL::${s}.cu`,
          `(SELECT t FROM ${s}.cu t ORDER BY t.id LIMIT 1)`,
          `ROW(1, 'x')::${s}.cu`,
        ],
        [
          `'(a)'::${s}.bx`,
          `'()'::${s}.bx`,
          `ROW(${e0})::${s}.bx`,
          `ROW(NULL::${e(0)})::${s}.bx`,
          `NULL::${s}.bx`,
          `(SELECT t FROM ${s}.bx t LIMIT 1)`,
          `ROW(${leaf(spec.leaf)})::${s}.bx`,
        ],
        [
          `'(a,1)'::${s}.bx2`,
          `'(,1)'::${s}.bx2`,
          `'(a,)'::${s}.bx2`,
          `ROW(${e0}, NULL)::${s}.bx2`,
          `NULL::${s}.bx2`,
          `(SELECT t FROM ${s}.bx2 t LIMIT 1)`,
          `ROW(${leaf(spec.leaf)}, 1)::${s}.bx2`,
        ],
      ][spec.comp % 3]!
      const x = exprs[spec.expr % 7]!
      const from = ['', ` FROM ${s}.t0`, ` FROM ${s}.t0 WHERE true`][spec.from % 3]!
      const body = `SELECT ${x}${from}`
      const comptype = `${s}.${comp}`
      const ret = spec.ret % 3
      const head =
        ret === 2
          ? `CREATE FUNCTION ${s}.f(OUT ${outName} ${comptype})`
          : `CREATE FUNCTION ${s}.f() RETURNS ${ret === 0 ? `TABLE (${outName} ${comptype})` : `SETOF ${comptype}`}`
      return {
        ...base,
        body,
        columns: attrs,
        create: () => `${head} LANGUAGE sql STABLE SET search_path = ${path} AS $fz$ ${body} $fz$`,
      }
    }
    case 'view': {
      const arm = (a: TArm): string => {
        const A = leaf(a.a)
        const B = leaf(a.b)
        switch (a.k % 4) {
          case 1: {
            const cond = [
              'true',
              'false',
              `(SELECT count(*) FROM ${s}.t0) > 0`,
              `(SELECT count(*) FROM ${s}.t0) > 0`,
            ][a.c % 4]!
            return `SELECT CASE WHEN ${cond} THEN ${A}${a.c % 4 === 3 ? '' : ` ELSE ${B}`} END AS k`
          }
          case 2:
            return `SELECT COALESCE(${A}, ${B}) AS k`
          case 3:
            return `SELECT x AS k FROM (VALUES (${A}), (${B})) AS v(x)`
          default:
            return `SELECT ${A} AS k`
        }
      }
      // the arms of an unmixed tree all have the type of the first
      const baseT = spec.arms[0]!.a.t
      const arms = spec.arms.map((a) => {
        const fix = (l: Leaf): Leaf => (mixed ? l : { ...l, t: baseT })
        return arm({ ...a, a: fix(a.a), b: fix(a.b) })
      })
      let tree = `(${arms[0]!})`
      arms.slice(1).forEach((a, i) => {
        tree = `${tree} ${OPS[spec.ops[i]! % OPS.length]!} (${a})`
      })
      const w = ['', ' WHERE k IS NOT NULL', ' ORDER BY k'][spec.where % 3]!
      const via = spec.via % 4
      const body =
        via === 0
          ? `SELECT k FROM ${s}.v${w}`
          : via === 1
            ? `SELECT k FROM (${tree}) AS w${w}`
            : `WITH w AS ${via === 3 ? 'MATERIALIZED ' : ''}(${tree}) SELECT k FROM w${w}`
      return {
        ...base,
        view: `CREATE VIEW ${s}.v AS ${tree}`,
        body,
        columns: ['k'],
        declAs: (t) => (spec.declAs % 3 === 1 && t === e(1) && u.ec.mode > 0 ? e(0) : t),
        create: (vt) =>
          `CREATE FUNCTION ${s}.f() RETURNS TABLE (k ${vt}) LANGUAGE sql STABLE SET search_path = ${path} AS $fz$ ${body} $fz$`,
      }
    }
    case 'cast': {
      const comp = u.bc.to % 2 === 0 ? 'bx' : 'bx2'
      // two attributes need the cast to take one value, or the value and a number
      const items = comp === 'bx' ? 1 : u.bc.mode === 0 ? 2 : 1 + (spec.items % 2)
      // the cast takes an `e0`: mostly literals, some NULLs and subqueries
      const v = leaf({ ...spec.leaf, t: 0, k: [0, 0, 2, 1][spec.leaf.k % 4]! })
      const body = items === 2 ? `SELECT ${v}, 1` : `SELECT ${v}`
      const ct = `${s}.${comp}`
      const returns = [`SETOF ${ct}`, ct, `TABLE (k ${ct})`][spec.ret % 3]!
      return {
        ...base,
        body,
        columns: comp === 'bx' ? ['k'] : ['k', 'z'],
        create: () =>
          `CREATE FUNCTION ${s}.f() RETURNS ${returns} LANGUAGE sql STABLE SET search_path = ${path} AS $fz$ ${body} $fz$`,
      }
    }
    case 'srf': {
      const n = 'n pg_catalog.int4, a pg_catalog.int4[]'
      const srf = [
        'pg_catalog.generate_series(1, $1)',
        'pg_catalog.generate_series(1, 0)',
        'pg_catalog.unnest($2)',
        'pg_catalog.unnest(ARRAY[]::pg_catalog.int4[])',
        'pg_catalog.generate_series(1, $1 - 1)',
        `pg_catalog.string_to_table('', ',')`,
      ][spec.srf % 6]!
      const value = [
        leaf(spec.leaf),
        ['1', '2 + 1', 'pg_catalog.length(' + `'abc')`][spec.leaf.i % 3]!,
        [`'x'`, `pg_catalog.lower('X')`, `'a' || 'b'`][spec.leaf.i % 3]!,
      ][spec.rt % 3]!
      const rt = [e(0), 'pg_catalog.int4', 'pg_catalog.text'][spec.rt % 3]!
      const from = spec.from % 2 === 1 ? ` FROM ${s}.t0 y` : ''
      const tail = spec.tail % 9
      const body =
        tail === 5
          ? `SELECT DISTINCT ON (${srf}) ${value}${from}`
          : `SELECT ${value}${from}${[
              '',
              ` ORDER BY ${srf}${spec.order % 2 === 1 ? ' DESC' : ''}`,
              ` ORDER BY ${srf} DESC`,
              ' ORDER BY 1',
              ` ORDER BY ${srf}, 1`,
              '',
              ' LIMIT $1',
              ' OFFSET $1',
              ' WHERE $1 > 0',
            ][tail]!}`
      return {
        ...base,
        body,
        scalar: true,
        columns: ['f'],
        params: ['n', 'a'],
        args: [
          `0, ARRAY[]::pg_catalog.int4[]`,
          `1, ARRAY[1]::pg_catalog.int4[]`,
          `2, ARRAY[1, 2]::pg_catalog.int4[]`,
          `NULL, NULL`,
        ],
        create: () =>
          `CREATE FUNCTION ${s}.f(${n}) RETURNS ${rt} LANGUAGE sql ${spec.strict ? 'STRICT ' : ''}STABLE SET search_path = ${path} AS $fz$ ${body} $fz$`,
      }
    }
  }
}

interface Finding {
  kind: string
  name: string
  rows: unknown[][]
  call: string
  fill: number
}
interface Result {
  status: 'ok' | 'generator-error' | 'mapper-issue'
  error?: string
  findings: Finding[]
  r: Rendered
  /** The schema of the case */
  schema: string
  /** columns typed nullable that were null in no call */
  over: number
  columns: number
  create: string
}

const normalize = (t: string): string => t.replace(SCHEMA_NAME, 'S').replace(/\s+/g, ' ').trim()

let counter = 0

interface CaseOptions {
  /** Pretend the mapper typed everything non-null */
  control: boolean
  /** Replay: the saved case (its kind of finding too), with its schema token filled in, instead of a rendering */
  exact?: { replay: RoutinesReplay; kind: string }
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
        ddl: exact.replay.ddl.map(d),
        fills: [exact.replay.fill.map(d)],
        view: null,
        create: () => d(exact.replay.create),
        body: d(exact.replay.body),
        columns: exact.replay.columns,
        args: exact.replay.args.map(d),
        params: exact.replay.params,
        scalar: exact.replay.scalar,
        declAs: null,
      }
    : render(spec!, s)
  const kind = exact ? exact.kind : `hard-${spec!.shape}`
  let create = ''
  const bail = (status: Result['status'], stage: string, e: unknown): Result => {
    const message = `${stage}: ${(e as Error).message ?? String(e)}`
    if (/ECONNREFUSED|Connection terminated|ECONNRESET/.test(message)) throw e
    return { status, error: message, findings: [], r, schema: s, over: 0, columns: 0, create }
  }
  try {
    await client.query(`SET statement_timeout = '8s'`)
    for (const st of r.ddl) {
      try {
        await client.query(st)
      } catch (e) {
        return bail('generator-error', `ddl (${st.slice(0, 60)})`, e)
      }
    }
    let viewType: string | null = null
    if (r.view) {
      try {
        await client.query(r.view)
        const row = (
          await client.query(
            `select pg_catalog.format_type(a.atttypid, a.atttypmod) as t from pg_attribute a where a.attrelid = '${s}.v'::regclass and a.attname = 'k'`
          )
        ).rows[0]
        viewType = String(row['t'])
        if (r.declAs) viewType = r.declAs(viewType)
        if (!/^\s*SELECT k FROM \S*\.v/.test(r.body)) await client.query(`DROP VIEW ${s}.v`)
      } catch (e) {
        return bail('generator-error', 'view', e)
      }
    }
    create = r.create(viewType)
    try {
      await client.query(create)
      await client.query(`GRANT USAGE ON SCHEMA ${s} TO anon`)
      await client.query(`GRANT SELECT ON ALL TABLES IN SCHEMA ${s} TO anon`)
      await client.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${s} TO anon`)
    } catch (e) {
      return bail('generator-error', 'function', e)
    }
    const observed: { fill: number; call: string; rows: unknown[][] }[] = []
    for (let i = 0; i < r.fills.length; i++) {
      try {
        for (const st of r.fills[i]!) await client.query(st)
        for (const a of r.args) {
          const call = r.scalar ? `SELECT ${s}.f(${a})` : `SELECT * FROM ${s}.f(${a})`
          observed.push({
            fill: i,
            call,
            rows: (await client.query({ text: call, rowMode: 'array' })).rows as unknown[][],
          })
        }
      } catch (e) {
        return bail('generator-error', `fill ${i}`, e)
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
    const callArgs =
      r.params.length === 0 ? '' : `, { ${r.params.map((p) => `${p}: null as never`).join(', ')} }`
    const project = await createTempProject(acquired, {
      'src/app.ts': `supabase.rpc('f'${callArgs})\n`,
    })
    let section = ''
    try {
      const result = await generateFrom(generator, {
        configFileName: project.configFileName,
        options: { ...project.options, defaultSchema: s, unplanned: 'error' },
      })
      for (const d of result.diagnostics) {
        return bail('mapper-issue', 'diagnostic', new Error(String(d.messageText)))
      }
      const start = result.text.indexOf(`'f|${s}|f|`)
      if (start < 0) return bail('mapper-issue', 'select', new Error('rpc not found'))
      section = result.text.slice(start, result.text.indexOf('\n    }', start))
    } finally {
      project.remove()
    }
    const rowText = /row: (.*)\n/.exec(section)?.[1] ?? ''
    const obj = /^PgrstObject<\{ (.*) \}>$/.exec(rowText)?.[1]
    const nullable = (name: string): boolean | null => {
      if (!obj) return rowText === '' ? null : / \| null$/.test(rowText)
      const m = new RegExp(`(?:^|; )${name}: (.*?)(?:; [a-z0-9_]+: |$)`).exec(obj)
      return m ? / \| null$/.test(m[1]!) : null
    }
    if (process.env['FUZZ_DEBUG'])
      console.log(
        `DEBUG ${r.ddl.filter((d) => /\.cb\(|CAST \(\S+e0 AS/.test(d)).join(' ; ')} ;; ${create} || ${rowText} || ${JSON.stringify(observed.map((o) => o.rows))}`
      )
    const findings: Finding[] = []
    let over = 0
    for (let j = 0; j < r.columns.length; j++) {
      const name = r.columns[j]!
      const typed = control ? false : nullable(name)
      if (typed === null) {
        return bail('mapper-issue', 'type', new Error(`no ${name} in ${rowText}`))
      }
      const hit = observed.find((o) => o.rows.some((x) => x[j] === null))
      if (!typed && hit) {
        findings.push({
          kind,
          name,
          rows: hit.rows,
          call: hit.call,
          fill: hit.fill,
        })
      } else if (typed && !hit) over++
    }
    return { status: 'ok', findings, r, schema: s, over, columns: r.columns.length, create }
  } catch (e) {
    return bail('generator-error', 'run', e)
  } finally {
    await client.query(`DROP SCHEMA IF EXISTS ${s} CASCADE`).catch(() => undefined)
  }
}

/** Replays the routines counterexamples of a findings file (the other families' lines are left to their runners) */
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
  for (const e of readEntries(file, 'routines') as Entry<'routines'>[]) {
    if (only && !only.has(e.seed)) continue
    const res = await runCase(client, generator, exec, prefix, undefined, {
      control: e.control,
      exact: { replay: e.replay, kind: e.oracle },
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
  summarizeReplay('routines', verdicts)
}

describe('routines fuzz', () => {
  it(
    REPLAY ? `routines replay ${REPLAY}` : `routines: seed ${SEED}, ${CASES} cases`,
    async () => {
      if (REPLAY) {
        if (readEntries(REPLAY, 'routines').length === 0) return
      } else if (FAMILY !== 'routines' && FAMILY !== 'all') return
      const prefix = schemaPrefix('r', SEED)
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
      const shapes = new Map<string, number>()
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
        columns: 0,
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
          join(OUT, 'routines-mapper-issues.jsonl'),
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
          const property = fc.asyncProperty(
            specArb.filter((x) => !SHAPE || x.shape === SHAPE),
            async (spec) => {
              try {
                if (target !== null && ++evals > SHRINK_BUDGET) return true
                const res = await runCase(client, generator, exec, prefix, spec, {
                  control: CONTROL,
                })
                if (first) {
                  first = false
                  stats.cases++
                  shapes.set(spec.shape, (shapes.get(spec.shape) ?? 0) + 1)
                  if (res.status === 'ok') {
                    stats.ok++
                    stats.over += res.over
                    stats.columns += res.columns
                  } else if (res.status === 'generator-error') {
                    stats.gen++
                    const k = normalize(res.error ?? '').slice(0, 150)
                    gen.set(k, (gen.get(k) ?? 0) + 1)
                  } else {
                    stats.issues++
                    appendFileSync(
                      join(OUT, 'routines-mapper-issues.jsonl'),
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
            }
          )
          const out = await fc.check(property, { seed: caseSeed, numRuns: 1, endOnFailure: false })
          // an exception of the harness (a failure with no oracle behind it) is reported, not dropped
          if (isHarnessError(out, target !== null)) {
            harness.record('routines', caseSeed, out)
            say(`  harness error in routines, seed ${caseSeed}: ${String(out.errorInstance)}`)
          } else if (out.failed && target !== null && fatal === null) {
            const [kind, name] = (target as string).split('|') as [string, string]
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
              const kept =
                res.r.view && /^\s*SELECT k FROM \S*\.v/.test(res.r.body) ? [res.r.view] : []
              const fill = res.r.fills[f.fill]!
              const repro = [...res.r.ddl, ...kept, res.create, ...fill, f.call]
                .map((l) => l.replace(SCHEMA_NAME, 'S'))
                .join(';\n')
              const tok = (t: string): string => tokenize(t, res.schema)
              unique.push(
                `### ${kind} on \`${name}\` (seed ${caseSeed})\n\nThe mapper types \`${name}\` non-null; PostgreSQL returns NULL: ${JSON.stringify(f.rows)}.\n\n\`\`\`sql\n${repro};\n\`\`\`\n`
              )
              const entry: Entry<'routines'> & { subfamily: string; body: string } = {
                format: FORMAT,
                family: 'routines',
                subfamily: 'routines',
                oracle: kind,
                column: name,
                seed: caseSeed,
                control: CONTROL,
                key: `${kind}|${name}|${normalize(res.r.body)}`,
                body: res.r.body,
                repro,
                observedCall: f.call,
                observedRows: f.rows.slice(0, 12),
                replay: {
                  ddl: [...res.r.ddl, ...kept].map(tok),
                  create: tok(res.create),
                  fill: fill.map(tok),
                  body: tok(res.r.body),
                  columns: res.r.columns,
                  args: res.r.args.map(tok),
                  params: res.r.params,
                  scalar: res.r.scalar,
                },
              }
              appendFileSync(join(OUT, 'routines.jsonl'), `${JSON.stringify(entry)}\n`)
            }
          }
          if ((i + 1) % 25 === 0)
            say(`  routines ${i + 1}/${CASES} cases, ${stats.gen} generator errors`)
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
      say(`\nroutines: seed ${SEED}, ${CASES} cases in ${secs.toFixed(1)}s`)
      say(
        `accounting: requested ${CASES}, attempted ${stats.attempted}, counted ${stats.cases} = ok ${stats.ok} + generator errors ${stats.gen} + mapper-issue cases ${stats.issues}; property exceptions ${stats.exceptions} (${stats.shrinkExceptions} while shrinking; each is recorded as a mapper issue): ${reconciled ? 'RECONCILED' : 'MISMATCH'}`
      )
      say(
        `generator errors: ${stats.gen}/${stats.cases} (${((100 * stats.gen) / Math.max(stats.cases, 1)).toFixed(1)}%), mapper issues: ${stats.issues + stats.shrinkExceptions}`
      )
      for (const [k, n] of gen) say(`  generator error ${n}x ${k}`)
      for (const [k, n] of exceptionSamples) say(`  mapper issue ${n}x ${k}`)
      say(`shapes: ${[...shapes].map(([k, n]) => `${k} ${n}`).join(', ')}`)
      say(
        `output columns typed non-null or nullable: ${stats.columns} evaluated; typed nullable but never null: ${stats.over}`
      )
      say(`findings (raw / unique shrunk): ${stats.raw} / ${unique.length}`)
      writeFileSync(
        join(OUT, 'routines.md'),
        `# routines, seed ${SEED}, ${CASES} cases\n\n${unique.join('\n') || 'no findings\n'}`
      )
      say(`coverage line: cases ${stats.cases}, ok ${stats.ok}`)
      say(`findings: ${OUT}/routines.md`)
      if (fatal !== null) throw fatal
      if (!reconciled) {
        throw new Error(
          `routines accounting does not reconcile: requested ${CASES}, attempted ${stats.attempted}, counted ${stats.cases}, ok ${stats.ok} + generator errors ${stats.gen} + mapper-issue cases ${stats.issues}`
        )
      }
      if (harness.count() > 0) {
        throw new Error(
          `${harness.count()} harness errors (see ${OUT}/routines-harness-errors.jsonl): the run is not trustworthy`
        )
      }
    },
    86_400_000
  )
})
