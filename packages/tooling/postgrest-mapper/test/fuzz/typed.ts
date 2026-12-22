import fc = require('fast-check')
import { FILL_THRESHOLDS, type Fill } from './model'

/**
 * The shared machinery of the families that fuzz conversions (set operations, `VALUES`, `CASE`, `COALESCE`, user
 * casts, parameters, the declared output type) and joins: a universe of types with the schema that defines them, an
 * expression grammar (`It`) that is rendered for a *group* of types (numbers, texts, an enum, ...) so that every
 * operand a set operation, `COALESCE` or `CASE` mixes can be resolved to a common type, and the tables and fills.
 * Nothing here is SQL text until it is rendered; a case is plain records of small integers, as in `model.ts`.
 */

/** `vb` is an array of bit strings (`varbit[]`, which PostgreSQL prints as `bit varying[]`): the source of the user casts */
export type G = 'num' | 'text' | 'bool' | 'e0' | 'e1' | 'iarr' | 'tarr' | 'vb' | 'earr'
export const GROUPS: readonly G[] = [
  'num',
  'text',
  'bool',
  'e0',
  'e1',
  'iarr',
  'tarr',
  'vb',
  'earr',
]

export interface T {
  /** Qualified spelling (`pg_catalog.int4`, `fz_1.d0`) */
  name: string
  g: G
  kind: 'builtin' | 'enum' | 'domain' | 'shadow'
  /** A spelling that needs the function's search path (or no qualification), if there is one */
  bare: string | null
  /** The type a domain or builtin reads as in the declared-type table (`int4`, `e0`, `text`, ...) */
  key: string
}

export interface UCast {
  id: number
  from: string
  to: string
  fromG: G
  toG: G
  /** The type a source of another group is converted to first, so the cast has its exact source */
  strict: boolean
  /** `i`mplicit, `a`ssignment or `e`xplicit */
  ctx: 'i' | 'a' | 'e'
  /** 0: a constant; 1: NULL for the first input value, the constant otherwise; 2: I/O conversion */
  mode: number
}

export interface Universe {
  s: string
  ddl: string[]
  types: T[]
  casts: UCast[]
  /** The types of a group */
  by(g: G): T[]
  e: [string, string]
}

export interface USpec {
  /**
   * The cast from `varbit[]` to the array of the enum `e0` (a user function the mapper does not trace): 0 none, 1 implicit and not STRICT
   * (a constant for every input, NULL included), 2 implicit and STRICT, 3 assignment and not STRICT
   */
  exo: number
  chk: boolean
  shadows: number[]
  casts: { id: number; strict: boolean; ctx: number; mode: number }[]
}

const B = (
  name: string,
  g: G,
  bare: string | null,
  key: string,
  kind: T['kind'] = 'builtin'
): T => ({ name: `pg_catalog.${name}`, g, kind, bare, key })

const BUILTIN: T[] = [
  B('int4', 'num', 'int4', 'int4'),
  B('int8', 'num', 'int8', 'int8'),
  B('numeric', 'num', 'numeric', 'numeric'),
  B('numeric(10,2)', 'num', 'numeric(10,2)', 'numeric'),
  B('float4', 'num', 'float4', 'float4'),
  B('text', 'text', 'text', 'text'),
  B('varchar(8)', 'text', 'varchar(8)', 'varchar'),
  B('bpchar(4)', 'text', 'bpchar(4)', 'bpchar'),
  B('bool', 'bool', 'bool', 'bool'),
  B('int4[]', 'iarr', 'int4[]', 'int4[]'),
  B('int8[]', 'iarr', 'int8[]', 'int8[]'),
  B('numeric[]', 'iarr', 'numeric[]', 'numeric[]'),
  B('text[]', 'tarr', 'text[]', 'text[]'),
  B('varchar(8)[]', 'tarr', 'varchar(8)[]', 'varchar[]'),
  B('varbit[]', 'vb', 'varbit[]', 'varbit[]'),
]

const SHADOWS: [string, G, string, string][] = [
  ['int4', 'num', 'pg_catalog.int4', 'int4'],
  ['int8', 'num', 'pg_catalog.int8', 'int8'],
  ['bool', 'bool', 'pg_catalog.bool', 'bool'],
  ['text', 'text', 'pg_catalog.text', 'text'],
]

/** Every user cast the schema can hold: the first value an input has for the NULL-mapping variant, and the result. */
interface CastDef {
  from: (s: string) => string
  to: (s: string) => string
  fromG: G
  toG: G
  /** A SQL boolean over `x` true for the input that maps to NULL (mode 1) */
  first: string
  val: (s: string) => string
}
const CAST_DEFS: CastDef[] = [
  {
    from: (s) => `${s}.e0`,
    to: () => 'pg_catalog.int4',
    fromG: 'e0',
    toG: 'num',
    first: `pg_catalog.enum_eq(x, 'l0'::{s}.e0)`,
    val: () => '7',
  },
  {
    from: () => 'pg_catalog.int4',
    to: (s) => `${s}.e0`,
    fromG: 'num',
    toG: 'e0',
    first: `x = 0`,
    val: (s) => `'l1'::${s}.e0`,
  },
  {
    from: (s) => `${s}.e0`,
    to: (s) => `${s}.e1`,
    fromG: 'e0',
    toG: 'e1',
    first: `pg_catalog.enum_eq(x, 'l0'::{s}.e0)`,
    val: (s) => `'l2'::${s}.e1`,
  },
  {
    from: () => 'pg_catalog.text',
    to: (s) => `${s}.e0`,
    fromG: 'text',
    toG: 'e0',
    first: `x = 't0'`,
    val: (s) => `'l1'::${s}.e0`,
  },
  {
    from: (s) => `${s}.e0`,
    to: () => 'pg_catalog.text',
    fromG: 'e0',
    toG: 'text',
    first: `pg_catalog.enum_eq(x, 'l0'::{s}.e0)`,
    val: () => `'cast'::pg_catalog.text`,
  },
  {
    from: (s) => `${s}.e1`,
    to: (s) => `${s}.e0`,
    fromG: 'e1',
    toG: 'e0',
    first: 'false',
    val: (s) => `'l1'::${s}.e0`,
  },
  {
    from: () => 'pg_catalog.numeric',
    to: (s) => `${s}.e1`,
    fromG: 'num',
    toG: 'e1',
    first: `x::pg_catalog.text = '0.50'`,
    val: (s) => `'l2'::${s}.e1`,
  },
]
export const CAST_COUNT = CAST_DEFS.length
/** The id of the cast `USpec.exo` makes, after the ids of `CAST_DEFS` */
export const EXO_CAST = 100

export function buildUniverse(s: string, u: USpec, feat: (f: string) => void): Universe {
  const ddl: string[] = [`CREATE SCHEMA ${s}`]
  ddl.push(
    `CREATE TYPE ${s}.e0 AS ENUM ('l0', 'l1', 'l2')`,
    `CREATE TYPE ${s}.e1 AS ENUM ('l0', 'l1', 'l2')`
  )
  feat('type_enum')
  const types: T[] = [...BUILTIN]
  const e0: T = { name: `${s}.e0`, g: 'e0', kind: 'enum', bare: 'e0', key: 'e0' }
  const e1: T = { name: `${s}.e1`, g: 'e1', kind: 'enum', bare: 'e1', key: 'e1' }
  types.push(e0, e1)
  types.push({ name: `${s}.e0[]`, g: 'earr', kind: 'enum', bare: 'e0[]', key: 'e0[]' })
  const chk = u.chk ? ' CHECK (VALUE IS NULL OR VALUE IS NOT NULL)' : ''
  const dom = (n: string, base: T, g: G = base.g, key = base.key): T => {
    ddl.push(`CREATE DOMAIN ${s}.${n} AS ${base.name}${chk}`)
    feat('type_domain')
    const t: T = { name: `${s}.${n}`, g, kind: 'domain', bare: n, key }
    types.push(t)
    return t
  }
  const find = (name: string): T => types.find((t) => t.name === `pg_catalog.${name}`)!
  const di = dom('di', find('int4'))
  dom('dbig', find('int8'))
  dom('dn', find('numeric'))
  dom('dt', find('text'))
  dom('dv', find('varchar(8)'))
  dom('db', find('bool'))
  dom('de', e0)
  dom('dia', find('int4[]'))
  dom('dvb', find('varbit[]'))
  // an array of a domain: a type of its own
  types.push({ name: `${di.name}[]`, g: 'iarr', kind: 'domain', bare: 'di[]', key: 'int4[]' })
  const seen = new Set<number>()
  for (const sh of u.shadows) {
    const k = sh % SHADOWS.length
    if (seen.has(k)) continue
    seen.add(k)
    const [name, g, base, key] = SHADOWS[k]!
    ddl.push(`CREATE DOMAIN ${s}.${name} AS ${base}`)
    feat('type_shadow_domain')
    types.push({ name: `${s}.${name}`, g, kind: 'shadow', bare: null, key })
  }
  const casts: UCast[] = []
  const done = new Set<number>()
  for (const c of u.casts) {
    const id = c.id % CAST_DEFS.length
    if (done.has(id)) continue
    done.add(id)
    const d = CAST_DEFS[id]!
    const from = d.from(s)
    const to = d.to(s)
    const ctx = (['i', 'a', 'e'] as const)[c.ctx % 3]!
    const clause = ctx === 'i' ? ' AS IMPLICIT' : ctx === 'a' ? ' AS ASSIGNMENT' : ''
    const mode = id === 5 ? 2 : c.mode % 2
    if (mode === 2) {
      ddl.push(`CREATE CAST (${from} AS ${to}) WITH INOUT${clause}`)
      feat('user_cast_inout')
    } else {
      const strict = c.strict
      const body =
        mode === 1
          ? `CASE WHEN ${d.first.replaceAll('{s}', s)} THEN NULL ELSE ${d.val(s)} END`
          : d.val(s)
      ddl.push(
        `CREATE FUNCTION ${s}.cx${id}(x ${from}) RETURNS ${to} LANGUAGE sql IMMUTABLE${strict ? ' STRICT' : ''} AS $c$ SELECT ${body} $c$`,
        `CREATE CAST (${from} AS ${to}) WITH FUNCTION ${s}.cx${id}(${from})${clause}`
      )
      feat(strict ? 'user_cast_strict' : 'user_cast_nonstrict')
      if (mode === 1) feat('user_cast_null_result')
    }
    feat(`user_cast_${ctx === 'i' ? 'implicit' : ctx === 'a' ? 'assignment' : 'explicit'}`)
    casts.push({
      id,
      from,
      to,
      fromG: d.fromG,
      toG: d.toG,
      strict: mode === 2 ? false : c.strict,
      ctx,
      mode,
    })
  }
  if (u.exo > 0) {
    const strict = u.exo === 2
    const ctx = u.exo === 3 ? 'a' : 'i'
    ddl.push(
      `CREATE FUNCTION ${s}.cxv(x pg_catalog.varbit[]) RETURNS ${s}.e0[] LANGUAGE sql IMMUTABLE${strict ? ' STRICT' : ''} AS $c$ SELECT '{l1}'::${s}.e0[] $c$`,
      `CREATE CAST (pg_catalog.varbit[] AS ${s}.e0[]) WITH FUNCTION ${s}.cxv(pg_catalog.varbit[]) AS ${ctx === 'i' ? 'IMPLICIT' : 'ASSIGNMENT'}`
    )
    feat(strict ? 'exo_cast_strict' : 'exo_cast_nonstrict')
    feat(ctx === 'i' ? 'exo_cast_implicit' : 'exo_cast_assignment')
    casts.push({
      id: EXO_CAST,
      from: 'pg_catalog.varbit[]',
      to: `${s}.e0[]`,
      fromG: 'vb',
      toG: 'earr',
      strict,
      ctx,
      mode: 0,
    })
  }
  return {
    s,
    ddl,
    types,
    casts,
    by: (g) => types.filter((t) => t.g === g),
    e: [e0.name, e1.name],
  }
}

// -----------------------------------------------------------------------------------------------------------------
// Literals
// -----------------------------------------------------------------------------------------------------------------

/** A SQL literal a column of the type accepts on insert; `exact` keeps a number as it is (the others fold `v`) */
export function fillLit(t: T, v: number, exact = false): string {
  switch (t.g) {
    case 'num': {
      // keys that must differ across tables are given exactly, not folded into four values
      const n = exact ? v : v % 4
      if (t.key === 'numeric') return `${n}.50`
      if (t.key === 'float4') return `${n}.5`
      return String(n)
    }
    case 'text':
      return `'t${v % 3}'`
    case 'bool':
      return v % 2 ? 'true' : 'false'
    case 'e0':
    case 'e1':
      return `'l${v % 3}'`
    case 'iarr':
      return ["'{}'", "'{1}'", "'{1,2}'", "'{NULL,3}'"][v % 4]!
    case 'tarr':
      return ["'{}'", "'{t0}'", "'{t1,t2}'", "'{NULL,t1}'"][v % 4]!
    case 'vb':
      return ["'{}'", "'{1}'", "'{1,01}'", "'{NULL,110}'"][v % 4]!
    case 'earr':
      return ["'{}'", "'{l0}'", "'{l1,l2}'", "'{NULL,l1}'"][v % 4]!
  }
}

// -----------------------------------------------------------------------------------------------------------------
// The grammar
// -----------------------------------------------------------------------------------------------------------------

export type It =
  /** A column of the group in scope */
  | { t: 'col'; i: number }
  /** A typed literal of a type of the group */
  | { t: 'lit'; ty: number; v: number }
  /** An untyped literal */
  | { t: 'ulit'; v: number }
  /** NULL, bare or typed */
  | { t: 'null'; typed: number }
  /** A cast to a type of the group, from a type of a group that reaches it (`from` picks which) */
  | { t: 'cast'; e: It; to: number; from: number; bare: number; style: number }
  | { t: 'coalesce'; a: It; b: It }
  | { t: 'case'; c: number; op: number; th: It; el: It | null }
  | { t: 'param'; i: number; spell: number }
  | { t: 'arr'; a: It; b: It | null }
  /** A call of a function whose result type the mapper does not infer, over an operand cast to a type of the group */
  | { t: 'fn'; f: number; e: It; ty: number }

export interface Col {
  sql: string
  ty: T
  /** The column is stored NOT NULL */
  nn: boolean
}
export interface Param {
  name: string
  ty: T
}
export interface Ctx {
  u: Universe
  cols: Col[]
  params: Param[]
  mode: 'fn' | 'view'
  hasPath: boolean
  feat: (f: string) => void
}

/** The numeric types the function items operate on */
const NUM_FN: T[] = ['int4', 'int8', 'numeric', 'float4'].map(
  (n) => BUILTIN.find((t) => t.name === `pg_catalog.${n}`)!
)

const spellOf = (t: T, c: Ctx, bare: boolean): string =>
  bare && t.bare !== null && (t.kind === 'builtin' || c.hasPath) ? t.bare : t.name

export function tlit(t: T, v: number, c: Ctx, bare = false): string {
  return `(${fillLit(t, v)})::${spellOf(t, c, bare)}`
}

const ulit = (g: G, v: number): string => {
  switch (g) {
    case 'num':
      return [`${v % 4}`, `${v % 4}.5`, `'${v % 4}'`][v % 3]!
    case 'text':
      return `'t${v % 3}'`
    case 'bool':
      return v % 2 ? 'true' : `'false'`
    case 'e0':
    case 'e1':
      return `'l${v % 3}'`
    case 'iarr':
      return `'{${v % 4},2}'`
    case 'tarr':
      return `'{t${v % 3}}'`
    case 'vb':
      return `'{${v % 2},01}'`
    case 'earr':
      return `'{l${v % 3}}'`
  }
}

/** The groups a cast to `t` can start from, and the type the source is converted to first, if any */
export function castSources(t: T, c: Ctx): { g: G; pivot: string | null }[] {
  const out: { g: G; pivot: string | null }[] = [{ g: t.g, pivot: null }]
  const has = (id: number): boolean => c.u.casts.some((x) => x.id === id)
  switch (t.g) {
    case 'text':
      out.push(
        { g: 'num', pivot: null },
        { g: 'bool', pivot: null },
        { g: 'e0', pivot: null },
        { g: 'e1', pivot: null }
      )
      break
    case 'num':
      if (t.key === 'int4' && has(0)) out.push({ g: 'e0', pivot: null })
      break
    case 'e0':
      if (has(1)) out.push({ g: 'num', pivot: 'pg_catalog.int4' })
      if (has(3)) out.push({ g: 'text', pivot: 'pg_catalog.text' })
      if (has(5)) out.push({ g: 'e1', pivot: null })
      break
    case 'e1':
      if (has(2)) out.push({ g: 'e0', pivot: null })
      if (has(6)) out.push({ g: 'num', pivot: 'pg_catalog.numeric' })
      break
    case 'tarr':
      out.push({ g: 'iarr', pivot: null })
      break
    case 'earr':
      if (has(EXO_CAST)) out.push({ g: 'vb', pivot: null })
      break
    default:
      break
  }
  return out
}

/** `c` as a condition: a test of one column or parameter of any group */
export function condition(col: Col | null, op: number, v: number, c: Ctx): string {
  if (col === null) return op % 2 ? `(${v % 2} > 0)` : `(${v % 2} = 0)`
  const { sql, ty } = col
  switch (op % 6) {
    case 0:
      return `(${sql} IS NULL)`
    case 1:
      return `(${sql} IS NOT NULL)`
    default:
      break
  }
  const sym = ['>', '<=', '=', '<>'][op % 4]!
  switch (ty.g) {
    case 'num':
      return `(${sql} ${sym} ${v % 4})`
    case 'text':
      return `(${sql} ${sym} 't${v % 3}')`
    case 'bool':
      return op % 2 ? `(${sql})` : `(NOT ${sql})`
    case 'e0':
    case 'e1': {
      const base = ty.g === 'e0' ? c.u.e[0] : c.u.e[1]
      return `pg_catalog.${op % 2 ? 'enum_eq' : 'enum_ne'}((${sql})::${base}, 'l${v % 3}'::${base})`
    }
    default:
      return `(${sql} IS NOT NULL)`
  }
}

/** An item that renders as a literal or NULL of unknown type */
const untyped = (it: It): boolean => it.t === 'ulit' || (it.t === 'null' && it.typed === 0)

export function item(it: It, g: G, c: Ctx): string {
  const { u, feat } = c
  const types = u.by(g)
  const fallback = (): string => item({ t: 'lit', ty: 0, v: 1 }, g, c)
  switch (it.t) {
    case 'col': {
      const cs = c.cols.filter((x) => x.ty.g === g)
      if (cs.length === 0) return fallback()
      feat('item_column')
      return cs[it.i % cs.length]!.sql
    }
    case 'lit': {
      feat('item_typed_literal')
      return tlit(types[it.ty % types.length]!, it.v, c, it.ty % 2 === 1)
    }
    case 'ulit':
      feat('item_untyped_literal')
      return ulit(g, it.v)
    case 'null': {
      feat('item_null')
      if (it.typed === 0) return 'NULL'
      feat('item_typed_null')
      return `NULL::${spellOf(types[it.typed % types.length]!, c, it.typed % 2 === 0)}`
    }
    case 'cast': {
      const to = types[it.to % types.length]!
      const srcs = castSources(to, c)
      const src = srcs[it.from % srcs.length]!
      let inner = item(it.e, src.g, c)
      // an untyped literal parses as the target of the cast, not as the source type the cast starts from
      if ((src.pivot !== null || src.g !== to.g) && untyped(it.e)) {
        inner = `(${inner})::${spellOf(u.by(src.g)[0]!, c, false)}`
      }
      if (src.pivot !== null) {
        inner = `CAST(${inner} AS ${src.pivot})`
        feat('cast_pivot')
      }
      if (src.g !== to.g) feat('cast_cross_group')
      const name = spellOf(to, c, it.bare === 1)
      if (to.kind === 'domain') feat('cast_domain')
      if (src.pivot !== null || src.g !== to.g) {
        if (c.u.casts.length > 0) feat('cast_user_path')
      }
      return it.style === 0 ? `CAST(${inner} AS ${name})` : `(${inner})::${name}`
    }
    case 'coalesce': {
      feat('coalesce')
      // two operands of unknown type resolve to text, whatever the group: type the first one
      const a = item(it.a, g, c)
      const lead = untyped(it.a) && untyped(it.b) ? `(${a})::${spellOf(types[0]!, c, false)}` : a
      return `COALESCE(${lead}, ${item(it.b, g, c)})`
    }
    case 'case': {
      const sources: Col[] = [
        ...c.cols,
        ...c.params.map((p) => ({ sql: paramRef(p, c, 0), ty: p.ty, nn: false })),
      ]
      const col = sources.length === 0 ? null : sources[it.c % sources.length]!
      const cond = condition(col, it.op, it.c, c)
      let th = item(it.th, g, c)
      // branches of unknown type resolve to text, whatever the group: type the first one
      if (untyped(it.th) && (it.el === null || untyped(it.el)))
        th = `(${th})::${spellOf(types[0]!, c, false)}`
      if (it.el === null) {
        feat('case_without_else')
        return `CASE WHEN ${cond} THEN ${th} END`
      }
      feat('case_with_else')
      return `CASE WHEN ${cond} THEN ${th} ELSE ${item(it.el, g, c)} END`
    }
    case 'param': {
      const ps = c.params.filter((p) => p.ty.g === g)
      if (ps.length === 0) return fallback()
      const idx = it.i % ps.length
      const p = ps[idx]!
      return paramRef(p, c, it.spell)
    }
    case 'fn': {
      feat('item_function')
      const arg = (t: T): string => `(${item(it.e, g, c)})::${spellOf(t, c, false)}`
      switch (g) {
        case 'num': {
          const t = NUM_FN[it.ty % NUM_FN.length]!
          const x = arg(t)
          const zero = `(0)::${t.name}`
          return [
            `abs(${x})`,
            `(- ${x})`,
            `greatest(${x}, ${zero})`,
            `nullif(${x}, (1)::${t.name})`,
            `(${x} + ${zero})`,
          ][it.f % 5]!
        }
        case 'text': {
          const x = arg(types.find((t) => t.name === 'pg_catalog.text')!)
          return [`lower(${x})`, `upper(${x})`, `btrim(${x})`, `repeat(${x}, 1)`][it.f % 4]!
        }
        case 'bool': {
          const x = arg(types.find((t) => t.name === 'pg_catalog.bool')!)
          return it.f % 2 ? `(NOT ${x})` : `(${x} IS NOT DISTINCT FROM true)`
        }
        case 'e0':
        case 'e1': {
          const base = g === 'e0' ? u.e[0] : u.e[1]
          return `pg_catalog.${it.f % 2 ? 'enum_first' : 'enum_last'}((${item(it.e, g, c)})::${base})`
        }
        case 'iarr':
        case 'tarr':
        case 'earr':
        case 'vb': {
          const t = types.find(
            (x) =>
              x.name ===
              {
                iarr: 'pg_catalog.int4[]',
                tarr: 'pg_catalog.text[]',
                vb: 'pg_catalog.varbit[]',
                earr: `${u.s}.e0[]`,
              }[g]
          )!
          const x = arg(t)
          return it.f % 2
            ? `array_cat(${x}, ${x})`
            : `array_cat(${x}, '{}'::${spellOf(t, c, false)})`
        }
      }
      return fallback()
    }
    case 'arr': {
      if (g === 'vb') {
        feat('array_constructor')
        return `ARRAY[B'${it.a.t === 'lit' ? it.a.v % 2 : 1}'::pg_catalog.varbit${it.b ? `, B'01'::pg_catalog.varbit` : ''}]`
      }
      if (g !== 'iarr' && g !== 'tarr' && g !== 'earr') return fallback()
      feat('array_constructor')
      const eg: G = g === 'iarr' ? 'num' : g === 'earr' ? 'e0' : 'text'
      const parts = [item(it.a, eg, c), ...(it.b ? [item(it.b, eg, c)] : [])]
      return `ARRAY[${parts.join(', ')}]`
    }
  }
}

/** The text of a parameter: by name, by position, or qualified with the function's name */
export function paramRef(p: Param, c: Ctx, spell: number): string {
  if (c.mode === 'view') return `(NULL::${p.ty.name})`
  c.feat('param')
  const at = c.params.indexOf(p)
  switch (spell % 3) {
    case 1:
      c.feat('param_positional')
      return `$${at + 1}`
    case 2:
      c.feat('param_qualified')
      return `f.${p.name}`
    default:
      return p.name
  }
}

// -----------------------------------------------------------------------------------------------------------------
// Arbitraries
// -----------------------------------------------------------------------------------------------------------------

const leaf: fc.Arbitrary<It> = fc.oneof(
  { arbitrary: fc.record({ t: fc.constant('col' as const), i: fc.nat(5) }), weight: 6 },
  {
    arbitrary: fc.record({ t: fc.constant('lit' as const), ty: fc.nat(20), v: fc.nat(5) }),
    weight: 2,
  },
  { arbitrary: fc.record({ t: fc.constant('ulit' as const), v: fc.nat(5) }), weight: 2 },
  { arbitrary: fc.record({ t: fc.constant('null' as const), typed: fc.nat(20) }), weight: 3 },
  {
    arbitrary: fc.record({ t: fc.constant('param' as const), i: fc.nat(3), spell: fc.nat(2) }),
    weight: 1,
  }
)

export const itArb: fc.Arbitrary<It> = fc.letrec<{ it: It }>((tie) => {
  const it = tie('it') as fc.Arbitrary<It>
  return {
    it: fc.oneof(
      { maxDepth: 3, depthSize: 'small', withCrossShrink: true },
      leaf,
      {
        arbitrary: fc.record({
          t: fc.constant('cast' as const),
          e: it,
          to: fc.nat(20),
          from: fc.nat(5),
          bare: fc.nat(1),
          style: fc.nat(1),
        }),
        weight: 4,
      },
      { arbitrary: fc.record({ t: fc.constant('coalesce' as const), a: it, b: it }), weight: 3 },
      {
        arbitrary: fc.record({
          t: fc.constant('case' as const),
          c: fc.nat(7),
          op: fc.nat(11),
          th: it,
          el: fc.option(it, { nil: null, freq: 2 }),
        }),
        weight: 3,
      },
      {
        arbitrary: fc.record({
          t: fc.constant('arr' as const),
          a: it,
          b: fc.option(it, { nil: null }),
        }),
        weight: 1,
      },
      {
        arbitrary: fc.record({
          t: fc.constant('fn' as const),
          f: fc.nat(4),
          e: it,
          ty: fc.nat(3),
        }),
        weight: 2,
      }
    ),
  }
}).it

export const uspecArb: fc.Arbitrary<USpec> = fc.record({
  exo: fc.nat(3),
  chk: fc.boolean(),
  shadows: fc.array(fc.nat(3), { maxLength: 2 }),
  casts: fc.array(
    fc.record({
      id: fc.nat(CAST_COUNT - 1),
      strict: fc.boolean(),
      ctx: fc.nat(2),
      mode: fc.nat(1),
    }),
    { maxLength: 3 }
  ),
})

export interface TabSpec {
  cols: { ty: number; nn: boolean }[]
}
export const tabArb: fc.Arbitrary<TabSpec> = fc.record({
  cols: fc.array(fc.record({ ty: fc.nat(60), nn: fc.boolean() }), { minLength: 2, maxLength: 4 }),
})
export const paramsArb: fc.Arbitrary<{ ty: number }[]> = fc.array(fc.record({ ty: fc.nat(60) }), {
  maxLength: 2,
})

const cell = fc.record({ pick: fc.nat(29), nr: fc.nat(99) })
const fillOf = (tables: number, minRows: number): fc.Arbitrary<Fill> =>
  fc.array(
    fc.array(fc.array(cell, { minLength: 6, maxLength: 6 }), { minLength: minRows, maxLength: 5 }),
    { minLength: tables, maxLength: tables }
  )
export const fillsArb = (tables: number): fc.Arbitrary<[Fill, Fill, Fill]> =>
  fc.tuple(fillOf(tables, 2), fillOf(tables, 1), fillOf(tables, 1))

export interface Table {
  name: string
  cols: { ty: T; nn: boolean }[]
}

export function tableDdl(
  s: string,
  specs: TabSpec[],
  u: Universe,
  feat: (f: string) => void
): Table[] {
  return specs.map((t, i) => {
    const cols = t.cols.map((c) => ({ ty: u.types[c.ty % u.types.length]!, nn: c.nn }))
    u.ddl.push(
      `CREATE TABLE ${s}.t${i} (${cols
        .map((c, j) => `c${j} ${c.ty.name}${c.nn ? ' NOT NULL' : ''}`)
        .join(', ')})`
    )
    for (const c of cols) feat(c.nn ? 'column_not_null' : 'column_nullable')
    return { name: `${s}.t${i}`, cols }
  })
}

export function grants(s: string): string[] {
  return [`GRANT USAGE ON SCHEMA ${s} TO anon`, `GRANT SELECT ON ALL TABLES IN SCHEMA ${s} TO anon`]
}

export function fillStatements(fill: Fill, tables: Table[], threshold: number): string[] {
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
                const x = row[j]!
                return !c.nn && x.nr < threshold ? 'NULL' : fillLit(c.ty, x.pick)
              })
              .join(', ')})`
        )
        .join(', ')}`
    )
  })
  return out
}

export const allFills = (fills: [Fill, Fill, Fill], tables: Table[]): string[][] =>
  fills.map((f, i) => fillStatements(f, tables, FILL_THRESHOLDS[i]!))

/** Parameters of the function, and the argument lists (all values, all NULL) each fill is called with */
export function paramSetup(
  specs: { ty: number }[],
  u: Universe
): { params: Param[]; args: string[][] } {
  const params = specs.map((p, i) => ({ name: `p${i}`, ty: u.types[p.ty % u.types.length]! }))
  if (params.length === 0) return { params, args: [[]] }
  const c: Ctx = { u, cols: [], params: [], mode: 'fn', hasPath: false, feat: () => undefined }
  return {
    params,
    args: [params.map((p, i) => tlit(p.ty, i + 1, c)), params.map((p) => `NULL::${p.ty.name}`)],
  }
}
