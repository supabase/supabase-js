import {
  FILL_THRESHOLDS,
  type CaseSpec,
  type E,
  type Fill,
  type GItem,
  type GSet,
  type QuerySpec,
  type SchemaSpec,
} from './model'

/**
 * Turns a `CaseSpec` into SQL. Every reference is resolved modulo what exists and every operand is coerced to a type
 * its operator accepts, so what comes out is valid by construction: the few errors that remain are generator bugs the
 * runner counts. Types are tracked by class (`Cls`), which is all validity needs; the exact type of each output
 * column is read back from the database.
 */

type Cls = 'int' | 'big' | 'num' | 'text' | 'bool' | 'enum'
interface Ty {
  cls: Cls
  en?: number
  /** A qualified spelling of the type */
  name: string
}
interface Entry extends Ty {
  /** A spelling that needs the function's search path (or no qualification), if there is one */
  bare: string | null
  kind: 'builtin' | 'enum' | 'domain' | 'shadow' | 'user'
  /** Whether it is a numeric(10,2) or varchar(8) */
  typmod?: boolean
}
interface Col {
  sql: string
  ty: Ty
  /** The column index of the source, when the expression is the bare column */
  col?: number
  /** The expression is a boolean `AND` (7) or `OR` (8): nested into the same operator, PostgreSQL flattens it */
  bop?: number
}
interface Table {
  name: string
  cols: { ty: Entry; nn: boolean }[]
}
interface UserCast {
  e: number
  kind: number
  fn: string
  /** The type the cast leads to */
  to: Ty
}

const NUMFAM: Cls[] = ['int', 'big', 'num']
const isNum = (t: Ty): boolean => NUMFAM.includes(t.cls)

const BUILTINS: Entry[] = [
  { cls: 'int', name: 'pg_catalog.int4', bare: 'int4', kind: 'builtin' },
  { cls: 'big', name: 'pg_catalog.int8', bare: 'int8', kind: 'builtin' },
  { cls: 'text', name: 'pg_catalog.text', bare: 'text', kind: 'builtin' },
  { cls: 'bool', name: 'pg_catalog.bool', bare: 'bool', kind: 'builtin' },
  {
    cls: 'num',
    name: 'pg_catalog.numeric(10,2)',
    bare: 'numeric(10,2)',
    kind: 'builtin',
    typmod: true,
  },
  { cls: 'text', name: 'pg_catalog.varchar(8)', bare: 'varchar(8)', kind: 'builtin', typmod: true },
  { cls: 'num', name: 'pg_catalog.numeric', bare: 'numeric', kind: 'builtin' },
]
const SHADOW_NAMES: [string, Cls, string][] = [
  ['int4', 'int', 'pg_catalog.int4'],
  ['int8', 'big', 'pg_catalog.int8'],
  ['bool', 'bool', 'pg_catalog.bool'],
  ['text', 'text', 'pg_catalog.text'],
]
const PROMOTED: Record<string, Ty> = {
  int: { cls: 'int', name: 'pg_catalog.int4' },
  big: { cls: 'big', name: 'pg_catalog.int8' },
  num: { cls: 'num', name: 'pg_catalog.numeric' },
}
const TEXT: Ty = { cls: 'text', name: 'pg_catalog.text' }
const BOOL: Ty = { cls: 'bool', name: 'pg_catalog.bool' }

/** The function's `SET search_path` and whether a bare name of a type of the schema resolves under it */
export const PATH_SQL = (i: number, schema: string): string =>
  [`''`, `${schema}, pg_catalog`, `pg_catalog, ${schema}`, schema, 'pg_catalog'][i]!
const pathHasSchema = (i: number): boolean => i >= 1 && i <= 3

export interface OutInfo {
  /** The output expression as written */
  sql: string
  /** The grouping keys (indexes into `Rendered.usedKeys`) the expression refers to */
  keys: number[]
}
export const ALL_FEATURES = [
  'path_empty',
  'path_schema_catalog',
  'path_catalog_schema',
  'path_schema',
  'path_catalog',
  'table_bare',
  'table_qualified',
  'cte',
  'cte_materialized',
  'cte_not_materialized',
  'subquery',
  'values',
  'star',
  'group_plain',
  'rollup',
  'cube',
  'grouping_sets',
  'grouping_set_empty',
  'key_column',
  'key_ordinal',
  'key_alias',
  'key_expression',
  'type_enum',
  'type_domain',
  'type_shadow_domain',
  'type_typmod',
  'column_not_null',
  'column_nullable',
  'user_cast_function',
  'user_cast_function_strict',
  'user_cast_inout',
  'cast_user',
  'cast_bare_name',
  'cast_qualified_name',
  'cast_identity',
  'cast_changing',
  'cast_typmod',
  'cast_domain',
  'case_with_else',
  'case_without_else',
  'coalesce',
  'is_null',
  'is_not_null',
  'builtin_operator',
  'null_constant',
  'agg_count',
  'agg_string_agg',
  'agg_array_agg',
  'agg_sum',
  'agg_max',
] as const

export interface Rendered {
  schema: string
  /** The statements that make the schema, in order */
  ddl: string[]
  /** `SET search_path` of the function */
  path: string
  query: string
  /** The query with a `GROUPING(key)` column per used key, after the output columns */
  probe: string
  /** The `GROUPING()` column names, per used key */
  groupingColumns: string[]
  /** What each output column of the SELECT list is (a `*` first, if any, is not in it) */
  outs: OutInfo[]
  starColumns: number
  /** The key (source column, for `*`) each `GROUPING()` column and `OutInfo.keys` entry stands for */
  used: number[]
  groupBy: string
  /** Per fill, the statements that empty the tables and fill them */
  fills: string[][]
  features: Set<string>
}

interface Ctx {
  cols: Col[]
  mode: 'src' | 'out'
  keys: Col[]
}

export function render(spec: CaseSpec, schema: string): Rendered {
  const features = new Set<string>()
  const feat = (f: string): void => void features.add(f)
  const { ddl, pool, tables, casts } = buildSchema(spec.schema, schema, feat)
  const hasSchemaPath = pathHasSchema(spec.path)
  feat(`path_${['empty', 'schema_catalog', 'catalog_schema', 'schema', 'catalog'][spec.path]}`)

  // ---- the source
  const q = spec.query
  const tableOf = (i: number, bare: boolean): { t: Table; sql: string } => {
    const t = tables[i % tables.length]!
    const local = t.name.slice(schema.length + 1)
    return { t, sql: bare && hasSchemaPath ? local : t.name }
  }
  const lit = (ty: Ty, v = 1): string => literal(ty, v)
  const R = (e: E, ctx: Ctx, top = false): Col =>
    expr(e, ctx, top, { pool, casts, hasSchemaPath, spec, feat })

  let from: string
  let withClause = ''
  let srcCols: Col[]
  if (q.src.k === 'table') {
    const { t, sql } = tableOf(q.src.t, q.src.bare)
    from = `${sql} s`
    srcCols = t.cols.map((c, j) => ({ sql: `s.c${j}`, ty: c.ty, col: j }))
    feat(q.src.bare && hasSchemaPath ? 'table_bare' : 'table_qualified')
  } else if (q.src.k === 'cte') {
    const { t, sql } = tableOf(q.src.t, true)
    const base: Col[] = t.cols.map((c, j) => ({ sql: `x.c${j}`, ty: c.ty, col: j }))
    const derived = q.src.cols.map((e) => R(e, { cols: base, mode: 'src', keys: [] }))
    const inner = `SELECT ${derived.map((d, j) => `${d.sql} AS c${j}`).join(', ')} FROM ${sql} x`
    srcCols = derived.map((d, j) => ({ sql: `s.c${j}`, ty: d.ty, col: j }))
    if (q.src.sub) {
      from = `(${inner}) s`
      feat('subquery')
    } else {
      const mat = ['', 'MATERIALIZED ', 'NOT MATERIALIZED '][q.src.mat]!
      withClause = `WITH w AS ${mat}(${inner}) `
      from = 'w s'
      feat(['cte', 'cte_materialized', 'cte_not_materialized'][q.src.mat]!)
    }
  } else {
    feat('values')
    const kinds: [Ty, (v: number) => string][] = [
      [PROMOTED.int!, (v) => `${v % 4}`],
      [TEXT, (v) => `'t${v % 3}'`],
      [BOOL, (v) => (v % 2 ? 'true' : 'false')],
      [PROMOTED.num!, (v) => `${v % 4}.50`],
      [PROMOTED.big!, (v) => `${v % 4}::pg_catalog.int8`],
    ]
    const { cols, rows: nRows } = q.src
    const rows: string[] = []
    for (let r = 0; r < nRows; r++) {
      rows.push(
        `(${cols
          .map((c) => {
            const [, fmt] = kinds[c.kind % kinds.length]!
            return r > 0 && r === c.nullAt % nRows ? 'NULL' : fmt(c.picks[r % c.picks.length]!)
          })
          .join(', ')})`
      )
    }
    from = `(VALUES ${rows.join(', ')}) AS s(${cols.map((_, j) => `c${j}`).join(', ')})`
    srcCols = cols.map((c, j) => ({ sql: `s.c${j}`, ty: kinds[c.kind % kinds.length]![0], col: j }))
  }

  // ---- the keys
  const star = q.star
  const keys: Col[] = star
    ? srcCols
    : q.keys.map((k) => R(k.e, { cols: srcCols, mode: 'src', keys: [] }))
  if (star) feat('star')
  const nk = keys.length
  const keyAt = (i: number): number => i % nk
  const used: number[] = []
  const use = (i: number): number => {
    const k = keyAt(i)
    if (!used.includes(k)) used.push(k)
    return k
  }
  // the grouping items and the keys they use, in a first pass that only collects the used keys
  const itemKeys = (it: GItem): number[] =>
    it.k === 'plain' ? [it.key] : it.k === 'sets' ? it.sets.flatMap((s) => s.keys) : it.keys
  for (const it of q.items) for (const i of itemKeys(it)) use(i)

  // ---- the outputs
  const usedCols: Col[] = used.map((k) => keys[k]!)
  const outCtx: Ctx = { cols: srcCols, mode: 'out', keys: usedCols }
  const outKeys = (e: E): number[] => {
    const acc = new Set<number>()
    const walk = (x: E, inAgg: boolean): void => {
      switch (x.t) {
        case 'ref':
          if (!inAgg && usedCols.length > 0) acc.add(x.i % usedCols.length)
          break
        case 'agg':
          break
        case 'cast':
        case 'isnull':
          walk(x.e, inAgg)
          break
        case 'coalesce':
          walk(x.a, inAgg)
          walk(x.b, inAgg)
          break
        case 'case':
          walk(x.c, inAgg)
          walk(x.th, inAgg)
          if (x.el) walk(x.el, inAgg)
          break
        case 'op':
          walk(x.a, inAgg)
          walk(x.b, inAgg)
          break
        case 'const':
          break
      }
    }
    walk(e, false)
    return [...acc]
  }
  const outs: OutInfo[] = q.outs.map((o) => {
    if (o.k === 'key') {
      if (usedCols.length === 0) return { sql: 'count(*)', keys: [] }
      const u = o.i % usedCols.length
      return { sql: usedCols[u]!.sql, keys: [u] }
    }
    const r = R(o.e, outCtx, true)
    return { sql: r.sql, keys: outKeys(o.e) }
  })
  const starN = star ? srcCols.length : 0

  // ---- GROUP BY
  const keyText = (k: number): string => {
    const c = keys[k]!
    return /^[\w.]+$/.test(c.sql) ? c.sql : `(${c.sql})`
  }
  const outPosition = (k: number): number => {
    // the first output that is exactly this key
    return q.outs.findIndex((o, p) => {
      if (o.k !== 'key' || usedCols.length === 0) return false
      void p
      return used[o.i % usedCols.length] === k
    })
  }
  const spell = (i: number): string => {
    const k = keyAt(i)
    const c = keys[k]!
    const how = star ? 0 : q.keys[k]!.spell % 4
    if (how === 1 && c.col !== undefined && /^s\.c\d+$/.test(c.sql)) {
      feat('key_column')
      return `c${c.col}`
    }
    if (how === 2) {
      const p = outPosition(k)
      if (p >= 0) {
        feat('key_ordinal')
        return String(starN + p + 1)
      }
    }
    if (how === 3 && !star) {
      const p = outPosition(k)
      if (p >= 0) {
        feat('key_alias')
        return `o${p}`
      }
    }
    if (!/^[\w.]+$/.test(c.sql)) feat('key_expression')
    return keyText(k)
  }
  const keyList = (ks: number[]): string =>
    [...new Set(ks.map(keyAt))].map((k) => spell(k)).join(', ')
  const setText = (s: GSet): string => {
    if (s.k === 'tuple') {
      if (s.keys.length === 0) feat('grouping_set_empty')
      return `(${keyList(s.keys)})`
    }
    feat(s.k)
    return `${s.k === 'rollup' ? 'ROLLUP' : 'CUBE'} (${keyList(s.keys)})`
  }
  const itemText = (it: GItem): string => {
    switch (it.k) {
      case 'plain':
        feat('group_plain')
        return spell(it.key)
      case 'rollup':
        feat('rollup')
        return `ROLLUP (${keyList(it.keys)})`
      case 'cube':
        feat('cube')
        return `CUBE (${keyList(it.keys)})`
      case 'sets':
        feat('grouping_sets')
        return `GROUPING SETS (${it.sets.map(setText).join(', ')})`
    }
  }
  const itemTexts = q.items.map(itemText)
  if (star) {
    // `s.*` needs every column grouped: the ones no item names are kept as plain items
    for (let k = 0; k < nk; k++) {
      if (used.includes(k)) continue
      used.push(k)
      usedCols.push(keys[k]!)
      itemTexts.push(spell(k))
    }
  }
  const groupBy = itemTexts.join(', ')

  const selectList = [...(star ? ['s.*'] : []), ...outs.map((o, p) => `${o.sql} AS o${p}`)].join(
    ', '
  )
  const body = `${withClause}SELECT ${selectList} FROM ${from} GROUP BY ${groupBy}`
  const groupingColumns = used.map((_, u) => `g${u}`)
  const probe = `${withClause}SELECT ${selectList}${used
    .map((k, u) => `, GROUPING(${keyText(k)}) AS g${u}`)
    .join('')} FROM ${from} GROUP BY ${groupBy}`

  // ---- the data
  const fills = spec.fills.map((f, i) => fillStatements(f, tables, FILL_THRESHOLDS[i]!))
  void lit
  return {
    schema,
    ddl,
    path: PATH_SQL(spec.path, schema),
    query: body,
    probe,
    groupingColumns,
    outs,
    starColumns: starN,
    used,
    groupBy,
    fills,
    features,
  }
}

// -----------------------------------------------------------------------------------------------------------------

function buildSchema(
  s: SchemaSpec,
  schema: string,
  feat: (f: string) => void
): { ddl: string[]; pool: Entry[]; tables: Table[]; casts: UserCast[] } {
  const ddl: string[] = [`CREATE SCHEMA ${schema}`]
  const pool: Entry[] = [...BUILTINS]
  const enums: Entry[] = s.enums.map((_, i) => {
    ddl.push(`CREATE TYPE ${schema}.e${i} AS ENUM ('l0', 'l1', 'l2')`)
    feat('type_enum')
    return { cls: 'enum', en: i, name: `${schema}.e${i}`, bare: `e${i}`, kind: 'enum' } as Entry
  })
  pool.push(...enums)
  const bases = [...BUILTINS, ...enums]
  s.domains.forEach((d, i) => {
    const b = bases[d.base % bases.length]!
    ddl.push(
      `CREATE DOMAIN ${schema}.d${i} AS ${b.name}${d.chk ? ' CHECK (VALUE IS NULL OR VALUE IS NOT NULL)' : ''}`
    )
    feat('type_domain')
    const e: Entry = { cls: b.cls, name: `${schema}.d${i}`, bare: `d${i}`, kind: 'domain' }
    if (b.en !== undefined) e.en = b.en
    pool.push(e)
  })
  const seen = new Set<number>()
  for (const sh of s.shadows) {
    const [name, cls, base] = SHADOW_NAMES[sh % SHADOW_NAMES.length]!
    if (seen.has(sh % SHADOW_NAMES.length)) continue
    seen.add(sh % SHADOW_NAMES.length)
    ddl.push(`CREATE DOMAIN ${schema}.${name} AS ${base}`)
    feat('type_shadow_domain')
    pool.push({ cls, name: `${schema}.${name}`, bare: null, kind: 'shadow' })
  }
  const casts: UserCast[] = []
  const castSeen = new Set<string>()
  s.casts.forEach((c, i) => {
    if (enums.length === 0) return
    const e = c.e % enums.length
    const kind = c.kind % 4
    if (kind === 3 && enums.length < 2) return
    const key = `${e}|${kind}`
    if (castSeen.has(key)) return
    castSeen.add(key)
    const from = `${schema}.e${e}`
    if (kind === 3) {
      const to = `${schema}.e${(e + 1) % enums.length}`
      ddl.push(`CREATE CAST (${from} AS ${to}) WITH INOUT`)
      casts.push({ e, kind, fn: '', to: { cls: 'enum', en: (e + 1) % enums.length, name: to } })
      feat('user_cast_inout')
      return
    }
    const ret = ['pg_catalog.int4', 'pg_catalog.bool', 'pg_catalog.numeric'][kind]!
    const val = ['1', 'true', '1.5'][kind]!
    ddl.push(
      `CREATE FUNCTION ${schema}.cast${i}(x ${from}) RETURNS ${ret} LANGUAGE sql IMMUTABLE${c.strict ? ' STRICT' : ''} AS $c$ SELECT ${val} $c$`,
      `CREATE CAST (${from} AS ${ret}) WITH FUNCTION ${schema}.cast${i}(${from})`
    )
    casts.push({
      e,
      kind,
      fn: `cast${i}`,
      to: { cls: ['int', 'bool', 'num'][kind] as Cls, name: ret },
    })
    feat(c.strict ? 'user_cast_function_strict' : 'user_cast_function')
  })
  const tables: Table[] = s.tables.map((t, ti) => {
    const cols = t.cols.map((c) => ({ ty: pool[c.ty % pool.length]!, nn: c.nn }))
    ddl.push(
      `CREATE TABLE ${schema}.t${ti} (${cols
        .map((c, j) => `c${j} ${c.ty.name}${c.nn ? ' NOT NULL' : ''}`)
        .join(', ')})`
    )
    for (const c of cols) {
      feat(c.nn ? 'column_not_null' : 'column_nullable')
      if (c.ty.typmod) feat('type_typmod')
    }
    return { name: `${schema}.t${ti}`, cols }
  })
  ddl.push(
    `GRANT USAGE ON SCHEMA ${schema} TO anon`,
    `GRANT SELECT ON ALL TABLES IN SCHEMA ${schema} TO anon`
  )
  return { ddl, pool, tables, casts }
}

function literal(ty: Ty, v: number): string {
  switch (ty.cls) {
    case 'int':
    case 'big':
      return String(v % 4)
    case 'num':
      return `${v % 4}.50`
    case 'text':
      return `'t${v % 3}'`
    case 'bool':
      return v % 2 ? 'true' : 'false'
    case 'enum':
      return `'l${v % 3}'`
  }
}

function fillStatements(fill: Fill, tables: Table[], threshold: number): string[] {
  const out = [`TRUNCATE ${tables.map((t) => t.name).join(', ')}`]
  tables.forEach((t, ti) => {
    const rows = fill[ti] ?? []
    if (rows.length === 0) return
    out.push(
      `INSERT INTO ${t.name} VALUES ${rows
        .map(
          (row) =>
            `(${t.cols
              .map((c, j) => {
                const cell = row[j]!
                return !c.nn && cell.nr < threshold ? 'NULL' : literal(c.ty, cell.pick)
              })
              .join(', ')})`
        )
        .join(', ')}`
    )
  })
  return out
}

// -----------------------------------------------------------------------------------------------------------------

interface Env {
  pool: Entry[]
  casts: UserCast[]
  hasSchemaPath: boolean
  spec: CaseSpec
  feat: (f: string) => void
}

const promote = (a: Ty, b: Ty): Ty => {
  const rank = (t: Ty): number => (t.cls === 'num' ? 2 : t.cls === 'big' ? 1 : 0)
  const r = Math.max(rank(a), rank(b))
  return PROMOTED[['int', 'big', 'num'][r]!]!
}
const sameKind = (a: Ty, b: Ty): boolean =>
  (isNum(a) && isNum(b)) || (a.cls === b.cls && (a.cls !== 'enum' || a.en === b.en))
/** `r` as an operand of the type of `want`: itself when the types agree, else a literal of that type */
const coerce = (r: Col, want: Ty): Col =>
  sameKind(r.ty, want) ? r : { sql: literal(want, 1), ty: want }
const asText = (r: Col): string => (r.ty.cls === 'text' ? r.sql : `(${r.sql})::pg_catalog.text`)
const asBool = (r: Col): string => (r.ty.cls === 'bool' ? r.sql : `(${r.sql} IS NOT NULL)`)
/** An operand of the operator `op`: PostgreSQL flattens `(a AND b) AND c`, so a grouped `a AND b` would not be found */
const asBoolIn = (r: Col, op: number): string =>
  r.bop === op ? `(${r.sql} IS NOT DISTINCT FROM true)` : asBool(r)
/** The enum a domain over an enum reads as: the polymorphic enum operators and aggregates do not take the domain */
const enumBase = (t: Ty): string | null =>
  t.cls === 'enum' && !/(^|\.)e\d+$/.test(t.name)
    ? `${t.name.slice(0, t.name.lastIndexOf('.'))}.e${t.en}`
    : null
const enumTy = (t: Ty): Ty => {
  const b = enumBase(t)
  return b === null ? t : { cls: 'enum', en: t.en!, name: b }
}
const asBase = (r: Col): string => {
  const b = enumBase(r.ty)
  return b === null ? r.sql : `((${r.sql})::${b})`
}

function condition(c: Col, op: number): string {
  if (c.ty.cls === 'bool') return op % 2 === 0 ? `(${c.sql})` : `(NOT ${c.sql})`
  const sym = ['>', '<=', '=', '<>', '>=', '<'][op % 6]!
  return `(${asBase(c)} ${sym} ${literal(c.ty, 1)})`
}

function expr(e: E, ctx: Ctx, top: boolean, env: Env): Col {
  const R = (x: E, t = false): Col => expr(x, ctx, t, env)
  const { feat } = env
  switch (e.t) {
    case 'ref': {
      const list = ctx.mode === 'out' ? ctx.keys : ctx.cols
      if (list.length === 0) return { sql: '(1::pg_catalog.int4)', ty: PROMOTED.int! }
      const c = list[e.i % list.length]!
      return { sql: c.sql, ty: c.ty, ...(c.col !== undefined ? { col: c.col } : {}) }
    }
    case 'const': {
      switch (e.k % 6) {
        case 0:
          return { sql: `(${e.v}::pg_catalog.int4)`, ty: PROMOTED.int! }
        case 1:
          return { sql: `'t${e.v}'::pg_catalog.text`, ty: TEXT }
        case 2:
          // a bare constant in GROUP BY is an ordinal
          return { sql: `(${e.v % 2 ? 'true' : 'false'}::pg_catalog.bool)`, ty: BOOL }
        case 3:
          feat('null_constant')
          return { sql: 'NULL::pg_catalog.int4', ty: PROMOTED.int! }
        case 4:
          return { sql: `(${e.v}.50::pg_catalog.numeric)`, ty: PROMOTED.num! }
        default:
          return { sql: `(${e.v}::pg_catalog.int8)`, ty: PROMOTED.big! }
      }
    }
    case 'cast': {
      const a = R(e.e)
      const cands = castTargets(a.ty, env)
      const t = cands[e.to % cands.length]!
      const bare = e.tn >= 1 && t.bare !== null && (t.kind === 'builtin' || env.hasSchemaPath)
      const name = bare ? t.bare! : t.name
      feat(bare ? 'cast_bare_name' : 'cast_qualified_name')
      if (t.name === a.ty.name) feat('cast_identity')
      else feat('cast_changing')
      if (t.typmod) feat('cast_typmod')
      if (t.kind === 'domain') feat('cast_domain')
      if (t.kind === 'user') feat('cast_user')
      const sql = e.style === 0 ? `CAST(${a.sql} AS ${name})` : `(${a.sql})::${name}`
      return { sql, ty: { cls: t.cls, ...(t.en !== undefined ? { en: t.en } : {}), name: t.name } }
    }
    case 'coalesce': {
      feat('coalesce')
      const a = R(e.a)
      const b = coerce(R(e.b), a.ty)
      return {
        sql: `COALESCE(${a.sql}, ${b.sql})`,
        ty: isNum(a.ty) && isNum(b.ty) ? promote(a.ty, b.ty) : a.ty,
      }
    }
    case 'case': {
      const c = R(e.c)
      const th = R(e.th)
      const cond = condition(c, e.op)
      if (e.el === null) {
        feat('case_without_else')
        return { sql: `CASE WHEN ${cond} THEN ${th.sql} END`, ty: th.ty }
      }
      feat('case_with_else')
      const el = coerce(R(e.el), th.ty)
      return {
        sql: `CASE WHEN ${cond} THEN ${th.sql} ELSE ${el.sql} END`,
        ty: isNum(th.ty) && isNum(el.ty) ? promote(th.ty, el.ty) : th.ty,
      }
    }
    case 'isnull': {
      const a = R(e.e)
      feat(e.neg ? 'is_not_null' : 'is_null')
      return { sql: `(${a.sql} IS${e.neg ? ' NOT' : ''} NULL)`, ty: BOOL }
    }
    case 'op': {
      feat('builtin_operator')
      const a = R(e.a)
      const b = R(e.b)
      if (e.op <= 2 && isNum(a.ty)) {
        const bb = isNum(b.ty) ? b : { sql: literal(PROMOTED.int!, 1), ty: PROMOTED.int! }
        return { sql: `(${a.sql} ${['+', '-', '*'][e.op]} ${bb.sql})`, ty: promote(a.ty, bb.ty) }
      }
      if (e.op >= 4 && e.op <= 6) {
        const bb = coerce(b, a.ty)
        return { sql: `(${asBase(a)} ${['=', '<>', '<'][e.op - 4]} ${asBase(bb)})`, ty: BOOL }
      }
      if (e.op === 7 || e.op === 8) {
        return {
          sql: `(${asBoolIn(a, e.op)} ${e.op === 7 ? 'AND' : 'OR'} ${asBoolIn(b, e.op)})`,
          ty: BOOL,
          bop: e.op,
        }
      }
      return { sql: `(${asText(a)} || ${asText(b)})`, ty: TEXT }
    }
    case 'agg': {
      const a = expr(e.a, { ...ctx, mode: 'src' }, false, env)
      if (ctx.mode !== 'out') return a
      switch (e.f % 6) {
        case 0:
          feat('agg_count')
          return { sql: 'count(*)', ty: PROMOTED.big! }
        case 1:
          feat('agg_count')
          return { sql: `count(${a.sql})`, ty: PROMOTED.big! }
        case 2:
          feat('agg_string_agg')
          return { sql: `string_agg(${asText(a)}, ',')`, ty: TEXT }
        case 3:
        case 5:
          // an array is no operand of anything the grammar builds: it only ends an output expression
          if (e.f % 6 === 3 && top) {
            feat('agg_array_agg')
            return { sql: `array_agg(${a.sql})`, ty: TEXT }
          }
          feat('agg_max')
          return a.ty.cls === 'bool'
            ? { sql: `bool_or(${a.sql})`, ty: BOOL }
            : { sql: `max(${asBase(a)})`, ty: enumTy(a.ty) }
        default:
          if (!isNum(a.ty)) {
            feat('agg_max')
            return a.ty.cls === 'bool'
              ? { sql: `bool_or(${a.sql})`, ty: BOOL }
              : { sql: `max(${asBase(a)})`, ty: enumTy(a.ty) }
          }
          feat('agg_sum')
          return { sql: `sum(${a.sql})`, ty: a.ty.cls === 'int' ? PROMOTED.big! : PROMOTED.num! }
      }
    }
  }
}

/** The types a cast of `src` is offered to: casts that cannot fail for the values the fuzzer inserts */
function castTargets(src: Ty, env: Env): Entry[] {
  const { pool, casts } = env
  const out: Entry[] = pool.filter((p) => {
    if (isNum(src)) return isNum(p) || p.cls === 'text'
    if (src.cls === 'text') return p.cls === 'text'
    if (src.cls === 'bool')
      return p.cls === 'bool' || p.cls === 'text' || (p.cls === 'int' && p.kind === 'builtin')
    return p.cls === 'text' || (p.cls === 'enum' && p.en === src.en)
  })
  out.push({ ...src, bare: null, kind: 'builtin' })
  if (src.cls === 'enum') {
    for (const c of casts) {
      if (c.e !== src.en) continue
      // listed thrice: a user cast is rare among the casts an enum offers
      for (let n = 0; n < 3; n++) out.push({ ...c.to, bare: null, kind: 'user' })
    }
  }
  return out
}
