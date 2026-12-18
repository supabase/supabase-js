import fc = require('fast-check')
import type { Family, Plan } from './plan'
import { PATH_SQL } from './render'
import {
  GROUPS,
  allFills,
  buildUniverse,
  condition,
  fillsArb,
  grants,
  item,
  itArb,
  paramSetup,
  paramsArb,
  tabArb,
  tableDdl,
  uspecArb,
  type Col,
  type Ctx,
  type G,
  type It,
  type T,
  type TabSpec,
  type USpec,
} from './typed'
import type { Fill } from './model'

/**
 * The conversions family: a query that is a tree of set operations (UNION, UNION ALL, INTERSECT, EXCEPT) over arms
 * that read a table, a `VALUES` list or nothing, every arm giving each output column an expression of the column's
 * group (so the arms' types differ but resolve to a common one): typed and untyped literals, NULLs, casts (user casts
 * included), `COALESCE`, `CASE`, parameters. The tree may sit in a CTE or a subquery with a projection and a
 * predicate over it. The function is declared `RETURNS TABLE` with a type that may differ from the query's.
 */

export interface PredSpec {
  c: number
  op: number
  v: number
}
export type Arm =
  | { k: 'sel'; t: number; items: It[]; where: PredSpec | null }
  | { k: 'values'; rows: It[][]; bare: boolean }
  | { k: 'bare'; items: It[] }
export type SetQ = { k: 'arm'; arm: Arm } | { k: 'op'; op: number; l: SetQ; r: SetQ }
export type Wrap =
  | { k: 'none' }
  | { k: 'cte'; mat: number; proj: It[] | null; where: PredSpec | null }
  | { k: 'sub'; proj: It[] | null; where: PredSpec | null }

export interface SetsSpec {
  u: USpec
  path: number
  tables: TabSpec[]
  params: { ty: number }[]
  strict: boolean
  ncols: number
  groups: number[]
  tree: SetQ
  wrap: Wrap
  decl: number[]
  fills: [Fill, Fill, Fill]
}

const SET_OPS = [
  'UNION',
  'UNION ALL',
  'INTERSECT',
  'EXCEPT',
  'INTERSECT ALL',
  'EXCEPT ALL',
] as const
/** Weighted group list: numbers and texts dominate */
const GROUP_PICK: G[] = [
  'num',
  'num',
  'num',
  'text',
  'text',
  'bool',
  'e0',
  'e0',
  'e1',
  'iarr',
  'tarr',
  'vb',
  'earr',
  'earr',
]

export const SET_FEATURES = [
  'path_empty',
  'path_schema_catalog',
  'path_catalog_schema',
  'path_schema',
  'path_catalog',
  'type_enum',
  'type_domain',
  'type_shadow_domain',
  'column_not_null',
  'column_nullable',
  'user_cast_strict',
  'user_cast_nonstrict',
  'user_cast_null_result',
  'user_cast_inout',
  'user_cast_implicit',
  'user_cast_assignment',
  'user_cast_explicit',
  'item_column',
  'item_typed_literal',
  'item_untyped_literal',
  'item_null',
  'item_typed_null',
  'cast_pivot',
  'cast_cross_group',
  'cast_domain',
  'cast_user_path',
  'coalesce',
  'case_with_else',
  'case_without_else',
  'array_constructor',
  'param',
  'param_positional',
  'param_qualified',
  'set_union',
  'set_union_all',
  'set_intersect',
  'set_except',
  'set_nested',
  'arm_table',
  'arm_values',
  'arm_values_bare',
  'arm_bare',
  'arm_where',
  'wrap_cte',
  'wrap_cte_materialized',
  'wrap_subquery',
  'wrap_projection',
  'wrap_where',
  'declared_type',
  'function_strict',
  'join_inner',
  'join_left',
  'join_right',
  'join_full',
  'join_cross',
  'join_using',
  'join_natural',
  'join_on',
  'join_lateral',
  'join_types_differ',
  'where_recovers',
  'where_makes_null',
  'star',
] as const

const predSpec: fc.Arbitrary<PredSpec> = fc.record({ c: fc.nat(5), op: fc.nat(11), v: fc.nat(5) })
const itList = fc.array(itArb, { minLength: 3, maxLength: 3 })

const arm: fc.Arbitrary<Arm> = fc.oneof(
  {
    arbitrary: fc.record({
      k: fc.constant('sel' as const),
      t: fc.nat(1),
      items: itList,
      where: fc.option(predSpec, { nil: null, freq: 3 }),
    }),
    weight: 6,
  },
  {
    arbitrary: fc.record({
      k: fc.constant('values' as const),
      rows: fc.array(itList, { minLength: 2, maxLength: 3 }),
      bare: fc.boolean(),
    }),
    weight: 3,
  },
  { arbitrary: fc.record({ k: fc.constant('bare' as const), items: itList }), weight: 2 }
)

const { tree: treeArb } = fc.letrec<{ tree: SetQ }>((tie) => {
  const tree = tie('tree') as fc.Arbitrary<SetQ>
  return {
    tree: fc.oneof(
      { maxDepth: 2, depthSize: 'small', withCrossShrink: true },
      fc.record({ k: fc.constant('arm' as const), arm }),
      {
        arbitrary: fc.record({ k: fc.constant('op' as const), op: fc.nat(5), l: tree, r: tree }),
        weight: 3,
      }
    ),
  }
})

const wrapArb: fc.Arbitrary<Wrap> = fc.oneof(
  { arbitrary: fc.constant({ k: 'none' as const }), weight: 4 },
  {
    arbitrary: fc.record({
      k: fc.constant('cte' as const),
      mat: fc.nat(2),
      proj: fc.option(itList, { nil: null }),
      where: fc.option(predSpec, { nil: null }),
    }),
    weight: 3,
  },
  {
    arbitrary: fc.record({
      k: fc.constant('sub' as const),
      proj: fc.option(itList, { nil: null }),
      where: fc.option(predSpec, { nil: null }),
    }),
    weight: 2,
  }
)

export const setsArb: fc.Arbitrary<SetsSpec> = fc.record({
  u: uspecArb,
  path: fc.nat(4),
  tables: fc.array(tabArb, { minLength: 1, maxLength: 2 }),
  params: paramsArb,
  strict: fc.boolean(),
  ncols: fc.integer({ min: 1, max: 3 }),
  groups: fc.array(fc.nat(GROUP_PICK.length - 1), { minLength: 3, maxLength: 3 }),
  tree: treeArb,
  wrap: wrapArb,
  decl: fc.array(fc.nat(6), { minLength: 3, maxLength: 3 }),
  fills: fillsArb(2),
})

const pathHasSchema = (i: number): boolean => i >= 1 && i <= 3

export function renderSets(spec: SetsSpec, schema: string): Plan {
  const features = new Set<string>()
  const feat = (f: string): void => void features.add(f)
  feat(`path_${['empty', 'schema_catalog', 'catalog_schema', 'schema', 'catalog'][spec.path]}`)
  const u = buildUniverse(schema, spec.u, feat)
  const tables = tableDdl(schema, spec.tables, u, feat)
  u.ddl.push(...grants(schema))
  const { params, args } = paramSetup(spec.params, u)
  const hasPath = pathHasSchema(spec.path)
  const gs = Array.from(
    { length: spec.ncols },
    (_, j) => GROUP_PICK[spec.groups[j]! % GROUP_PICK.length]!
  )
  if (spec.strict && params.length > 0) feat('function_strict')

  const body = (mode: 'fn' | 'view'): string => {
    const ctxOf = (cols: Col[]): Ctx => ({ u, cols, params, mode, hasPath, feat })
    const pred = (p: PredSpec, cols: Col[]): string => {
      const col = cols.length === 0 ? null : cols[p.c % cols.length]!
      return condition(col, p.op, p.v, ctxOf(cols))
    }
    const renderArm = (a: Arm): string => {
      switch (a.k) {
        case 'sel': {
          feat('arm_table')
          const t = tables[a.t % tables.length]!
          const cols: Col[] = t.cols.map((c, j) => ({ sql: `a.c${j}`, ty: c.ty, nn: c.nn }))
          const c = ctxOf(cols)
          const list = gs.map((g, j) => `${item(a.items[j]!, g, c)} AS o${j}`).join(', ')
          let where = ''
          if (a.where) {
            feat('arm_where')
            where = ` WHERE ${pred(a.where, cols)}`
          }
          return `SELECT ${list} FROM ${t.name} a${where}`
        }
        case 'bare': {
          feat('arm_bare')
          const c = ctxOf([])
          return `SELECT ${gs.map((g, j) => `${item(a.items[j]!, g, c)} AS o${j}`).join(', ')}`
        }
        case 'values': {
          feat('arm_values')
          const c = ctxOf([])
          const rows = a.rows.map((r) => `(${gs.map((g, j) => item(r[j]!, g, c)).join(', ')})`)
          const v = `VALUES ${rows.join(', ')}`
          if (a.bare) {
            feat('arm_values_bare')
            return v
          }
          return `SELECT * FROM (${v}) AS v(${gs.map((_, j) => `o${j}`).join(', ')})`
        }
      }
    }
    const leftmost = (q: SetQ): Arm => (q.k === 'arm' ? q.arm : leftmost(q.l))
    const names = (): string[] => {
      const a = leftmost(spec.tree)
      return gs.map((_, j) => (a.k === 'values' && a.bare ? `column${j + 1}` : `o${j}`))
    }
    let depth = 0
    const renderTree = (q: SetQ): string => {
      if (q.k === 'arm') return renderArm(q.arm)
      depth++
      if (depth > 1) feat('set_nested')
      const op = SET_OPS[q.op % SET_OPS.length]!
      feat(
        op.startsWith('UNION ALL')
          ? 'set_union_all'
          : op.startsWith('UNION')
            ? 'set_union'
            : op.startsWith('INTERSECT')
              ? 'set_intersect'
              : 'set_except'
      )
      const l = renderTree(q.l)
      const r = renderTree(q.r)
      depth--
      return `(${l}) ${op} (${r})`
    }
    const tree = renderTree(spec.tree)
    const w = spec.wrap
    if (w.k === 'none') return tree
    const cols: Col[] = names().map((n, j) => ({
      sql: `w.${n}`,
      ty: u.by(gs[j]!)[0] as T,
      nn: false,
    }))
    const c = ctxOf(cols)
    let proj = 'w.*'
    if (w.proj) {
      feat('wrap_projection')
      proj = gs.map((g, j) => `${item(w.proj![j]!, g, c)} AS o${j}`).join(', ')
    }
    let where = ''
    if (w.where) {
      feat('wrap_where')
      where = ` WHERE ${pred(w.where, cols)}`
    }
    if (w.k === 'cte') {
      feat('wrap_cte')
      const mat = ['', 'MATERIALIZED ', 'NOT MATERIALIZED '][w.mat % 3]!
      if (mat) feat('wrap_cte_materialized')
      return `WITH w AS ${mat}(${tree}) SELECT ${proj} FROM w${where}`
    }
    feat('wrap_subquery')
    return `SELECT ${proj} FROM (${tree}) AS w${where}`
  }
  // one render for the coverage of the features, as the harness renders the body again per mode
  body('fn')
  if (spec.decl.some((d) => d % 7 !== 0)) feat('declared_type')
  return {
    ddl: u.ddl,
    path: PATH_SQL(spec.path, schema),
    fills: allFills(spec.fills, tables),
    params: params.map((p) => ({ name: p.name, type: p.ty.name })),
    strict: spec.strict,
    body,
    declare: spec.decl,
    args,
    features,
    grouping: false,
  }
}

export const setsFamily: Family<SetsSpec> = {
  name: 'conversions',
  arb: setsArb,
  render: renderSets,
  features: SET_FEATURES,
}

export { GROUPS }
