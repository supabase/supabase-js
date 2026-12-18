import fc = require('fast-check')
import type { Fill } from './model'
import type { Family, Plan } from './plan'
import { PATH_SQL } from './render'
import {
  allFills,
  fillLit,
  buildUniverse,
  condition,
  fillsArb,
  grants,
  item,
  itArb,
  paramSetup,
  paramsArb,
  uspecArb,
  type Col,
  type Ctx,
  type G,
  type It,
  type Table,
  type USpec,
} from './typed'
import { SET_FEATURES, type PredSpec } from './sets'

/**
 * The joins family: up to three tables that share the column names `k` (a number) and `m` (a text) and have two
 * columns of their own, joined with INNER, LEFT, RIGHT, FULL and CROSS joins on `ON`, `USING` and `NATURAL`
 * conditions whose two sides differ in type, optionally with a LATERAL subquery, under a WHERE that may recover a
 * sibling column of the nullable side (`WHERE b.k IS NOT NULL`). The output is expressions of the columns in scope
 * (merged `USING` columns included) or a star, optionally read back through a CTE or a subquery.
 */

export interface TabJ {
  k: number
  m: number
  p: [number, number]
  nn: [boolean, boolean, boolean, boolean]
}
export interface JoinSpec {
  /** 0 INNER, 1 LEFT, 2 RIGHT, 3 FULL, 4 CROSS */
  type: number
  /** 0 ON k, 1 ON k and m, 2 USING (k), 3 USING (k, m), 4 NATURAL, 5 ON k and a predicate, 6 ON true */
  cond: number
  /** The side of the previous tables the ON compares with (an index into them) */
  side: number
  extra: PredSpec
}
export interface LateralSpec {
  /** 0: LEFT JOIN LATERAL select, 1: CROSS JOIN LATERAL select, 2: LEFT JOIN LATERAL aggregate, 3: LEFT JOIN LATERAL VALUES */
  kind: number
  t: number
  p: number
}
export interface JoinsSpec {
  u: USpec
  path: number
  tabs: TabJ[]
  nj: number
  joins: JoinSpec[]
  lateral: LateralSpec | null
  where: PredSpec[]
  or: boolean
  ncols: number
  groups: number[]
  outs: It[]
  /** 0 none, 1 `*`, 2 `a.*`, 3 `b.*` */
  star: number
  /** 0 none, 1 CTE, 2 subquery */
  wrap: number
  wrapWhere: PredSpec | null
  params: { ty: number }[]
  strict: boolean
  decl: number[]
  fills: [Fill, Fill, Fill]
}

const GROUP_PICK: G[] = [
  'num',
  'num',
  'num',
  'text',
  'text',
  'bool',
  'e0',
  'e1',
  'iarr',
  'tarr',
  'vb',
  'earr',
]
const predSpec: fc.Arbitrary<PredSpec> = fc.record({ c: fc.nat(11), op: fc.nat(11), v: fc.nat(5) })

const tabJ: fc.Arbitrary<TabJ> = fc.record({
  k: fc.nat(12),
  m: fc.nat(8),
  p: fc.tuple(fc.nat(60), fc.nat(60)),
  nn: fc.tuple(fc.boolean(), fc.boolean(), fc.boolean(), fc.boolean()),
})
const joinSpec: fc.Arbitrary<JoinSpec> = fc.record({
  type: fc.nat(4),
  cond: fc.nat(6),
  side: fc.nat(1),
  extra: predSpec,
})

export const joinsArb: fc.Arbitrary<JoinsSpec> = fc.record({
  u: uspecArb,
  path: fc.nat(4),
  tabs: fc.array(tabJ, { minLength: 3, maxLength: 3 }),
  nj: fc.integer({ min: 1, max: 2 }),
  joins: fc.array(joinSpec, { minLength: 2, maxLength: 2 }),
  lateral: fc.option(fc.record({ kind: fc.nat(3), t: fc.nat(1), p: fc.nat(1) }), {
    nil: null,
    freq: 4,
  }),
  where: fc.array(predSpec, { maxLength: 2 }),
  or: fc.boolean(),
  ncols: fc.integer({ min: 1, max: 3 }),
  groups: fc.array(fc.nat(GROUP_PICK.length - 1), { minLength: 3, maxLength: 3 }),
  outs: fc.array(itArb, { minLength: 3, maxLength: 3 }),
  star: fc.nat(5).map((n) => (n >= 4 ? 0 : n === 0 ? 0 : n)),
  wrap: fc.nat(2),
  wrapWhere: fc.option(predSpec, { nil: null }),
  params: paramsArb,
  strict: fc.boolean(),
  decl: fc.array(fc.nat(6), { minLength: 3, maxLength: 3 }),
  fills: fillsArb(3),
})

const pathHasSchema = (i: number): boolean => i >= 1 && i <= 3
const TYPES = ['INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS'] as const

/**
 * Fills that reach the null-extended rows of an outer join however the random ones fall: keys that match nowhere, only
 * the first table filled, and the first table empty with the others agreeing on their keys.
 */
function joinFills(tables: Table[]): string[][] {
  const rowOf = (t: Table, i: number, r: number, disjoint: boolean): string =>
    `(${t.cols
      .map((c, j) => {
        if (j === 0) return fillLit(c.ty, disjoint ? 100 * (i + 1) + r : r, disjoint)
        if (j === 1) return disjoint ? `'z${i}${r}'` : `'t${r}'`
        return c.nn || r % 2 === 0 ? fillLit(c.ty, i + r + 1) : 'NULL'
      })
      .join(', ')})`
  const fill = (rows: number[], disjoint: boolean): string[] => [
    `TRUNCATE ${tables.map((t) => t.name).join(', ')}`,
    ...tables.flatMap((t, i) =>
      rows[i]! === 0
        ? []
        : [
            `INSERT INTO ${t.name} VALUES ${Array.from({ length: rows[i]! }, (_, r) => rowOf(t, i, r, disjoint)).join(', ')}`,
          ]
    ),
  ]
  return [fill([2, 2, 2], true), fill([2, 0, 0], false), fill([0, 2, 2], false)]
}

export function renderJoins(spec: JoinsSpec, schema: string): Plan {
  const features = new Set<string>()
  const feat = (f: string): void => void features.add(f)
  feat(`path_${['empty', 'schema_catalog', 'catalog_schema', 'schema', 'catalog'][spec.path]}`)
  const u = buildUniverse(schema, spec.u, feat)
  const nums = u.by('num')
  const texts = u.by('text')
  const alias = ['a', 'b', 'c']
  const priv = [
    ['a1', 'a2'],
    ['b1', 'b2'],
    ['c1', 'c2'],
  ]
  const tables: Table[] = spec.tabs.map((t, i) => {
    const cols = [
      { ty: nums[t.k % nums.length]!, nn: t.nn[0] },
      { ty: texts[t.m % texts.length]!, nn: t.nn[1] },
      { ty: u.types[t.p[0] % u.types.length]!, nn: t.nn[2] },
      { ty: u.types[t.p[1] % u.types.length]!, nn: t.nn[3] },
    ]
    const names = ['k', 'm', ...priv[i]!]
    u.ddl.push(
      `CREATE TABLE ${schema}.j${alias[i]} (${cols
        .map((c, j) => `${names[j]} ${c.ty.name}${c.nn ? ' NOT NULL' : ''}`)
        .join(', ')})`
    )
    for (const c of cols) feat(c.nn ? 'column_not_null' : 'column_nullable')
    return { name: `${schema}.j${alias[i]}`, cols }
  })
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
    const colsOf = (i: number): Col[] =>
      tables[i]!.cols.map((c, j) => ({
        sql: `${alias[i]}.${['k', 'm', ...priv[i]!][j]}`,
        ty: c.ty,
        nn: c.nn,
      }))
    const nameOf = (c: Col): string => c.sql.slice(c.sql.indexOf('.') + 1)
    const vis: Col[] = [...colsOf(0)]
    // how many columns named k and m are in scope: an unqualified name needs exactly one
    const count = { k: 1, m: 1 }
    let from = `${tables[0]!.name} a`
    const pred = (p: PredSpec, cols: Col[]): string => {
      const col = cols.length === 0 ? null : cols[p.c % cols.length]!
      return condition(col, p.op, p.v, ctxOf(cols))
    }
    const nj = spec.nj
    for (let ji = 0; ji < nj; ji++) {
      const j = spec.joins[ji]!
      const right = ji + 1
      const rt = tables[right]!
      const left = j.side % (ji + 1)
      const type = TYPES[j.type % TYPES.length]!
      feat(`join_${type.toLowerCase()}`)
      const keyEq = (k: string): string => `${alias[left]}.${k} = ${alias[right]}.${k}`
      let cond = j.cond % 7
      // USING and NATURAL name the merged columns of the left side: only when each is one column there
      const merges = cond === 2 ? ['k'] : cond === 3 ? ['k', 'm'] : cond === 4 ? ['k', 'm'] : []
      if (merges.some((n) => count[n as 'k' | 'm'] !== 1)) cond = 0
      if (type === 'CROSS') {
        from += ` CROSS JOIN ${rt.name} ${alias[right]}`
        feat('join_cross')
        count.k++
        count.m++
      } else if (cond === 4) {
        from += ` NATURAL ${type === 'INNER' ? '' : `${type} `}JOIN ${rt.name} ${alias[right]}`
        feat('join_natural')
      } else if (cond === 2 || cond === 3) {
        from += ` ${type} JOIN ${rt.name} ${alias[right]} USING (${cond === 2 ? 'k' : 'k, m'})`
        feat('join_using')
        if (cond === 2) count.m++
      } else {
        const on =
          cond === 0
            ? keyEq('k')
            : cond === 1
              ? `${keyEq('k')} AND ${keyEq('m')}`
              : cond === 5
                ? `${keyEq('k')} AND ${pred(j.extra, colsOf(right))}`
                : 'true'
        from += ` ${type} JOIN ${rt.name} ${alias[right]} ON ${on}`
        feat('join_on')
        count.k++
        count.m++
      }
      const rtc = colsOf(right)
      if (tables[left]!.cols[0]!.ty.name !== rt.cols[0]!.ty.name) feat('join_types_differ')
      vis.push(...rtc)
      // the merged columns of a USING or NATURAL join
      if (cond === 2 || cond === 3 || cond === 4) {
        if (count.k === 1) vis.push({ sql: 'k', ty: tables[0]!.cols[0]!.ty, nn: false })
        if (count.m === 1) vis.push({ sql: 'm', ty: tables[0]!.cols[1]!.ty, nn: false })
      }
    }
    // an unqualified name is in scope if it is merged in every join
    const visAll = vis.filter((c, i) => vis.findIndex((x) => x.sql === c.sql) === i)
    const merged: Col[] = []
    if (count.k === 1 && !visAll.some((c) => c.sql === 'k'))
      merged.push({ sql: 'k', ty: tables[0]!.cols[0]!.ty, nn: false })
    if (count.m === 1 && !visAll.some((c) => c.sql === 'm'))
      merged.push({ sql: 'm', ty: tables[0]!.cols[1]!.ty, nn: false })
    // the unqualified merged columns only stay valid while no later join adds another `k`/`m`
    const scope: Col[] = [
      ...visAll.filter(
        (c) => c.sql.includes('.') || (c.sql === 'k' ? count.k === 1 : count.m === 1)
      ),
      ...merged,
    ]
    if (spec.lateral) {
      const l = spec.lateral
      const t = 1 + (l.t % 2)
      const x = tables[t]!
      const pc = 2 + (l.p % 2)
      const pn = priv[t]![pc - 2]!
      const k = l.kind % 4
      feat('join_lateral')
      if (k === 0 || k === 1) {
        from += ` ${k === 0 ? 'LEFT' : 'CROSS'} JOIN LATERAL (SELECT x.k AS lk, x.${pn} AS lp FROM ${x.name} x WHERE x.k = a.k) l${k === 0 ? ' ON true' : ''}`
        scope.push(
          { sql: 'l.lk', ty: x.cols[0]!.ty, nn: false },
          { sql: 'l.lp', ty: x.cols[pc]!.ty, nn: false }
        )
      } else if (k === 2) {
        from += ` LEFT JOIN LATERAL (SELECT count(*) AS lk, max(x.k) AS lp FROM ${x.name} x WHERE x.k = a.k) l ON true`
        scope.push(
          { sql: 'l.lk', ty: nums[1]!, nn: false },
          { sql: 'l.lp', ty: x.cols[0]!.ty, nn: false }
        )
      } else {
        from += ` LEFT JOIN LATERAL (VALUES (a.k), (NULL)) AS l(lk) ON true`
        scope.push({ sql: 'l.lk', ty: tables[0]!.cols[0]!.ty, nn: false })
      }
    }
    const c = ctxOf(scope)
    const list: string[] = []
    const starOk = count.k === 1 && count.m === 1
    if (spec.star === 1 && starOk) {
      feat('star')
      list.push('*')
    } else if (spec.star === 2 || (spec.star === 1 && !starOk)) {
      feat('star')
      list.push('a.*')
    } else if (spec.star === 3) {
      feat('star')
      list.push(`${alias[Math.min(1, nj)]}.*`)
    }
    gs.forEach((g, j) => list.push(`${item(spec.outs[j]!, g, c)} AS o${j}`))
    let where = ''
    if (spec.where.length > 0) {
      const ps = spec.where.map((p) => pred(p, scope))
      where = ` WHERE ${ps.join(spec.or ? ' OR ' : ' AND ')}`
      feat('where_predicate')
    }
    const inner = `SELECT ${list.join(', ')} FROM ${from}${where}`
    if (spec.wrap === 0) return inner
    const wcols: Col[] = gs.map((g, j) => ({ sql: `w.o${j}`, ty: u.by(g)[0]!, nn: false }))
    const outer = spec.wrapWhere ? ` WHERE ${pred(spec.wrapWhere, wcols)}` : ''
    if (spec.wrap === 1) {
      feat('wrap_cte')
      return `WITH w AS (${inner}) SELECT * FROM w${outer}`
    }
    feat('wrap_subquery')
    return `SELECT * FROM (${inner}) AS w${outer}`
  }
  body('fn')
  if (spec.decl.some((d) => d % 7 !== 0)) feat('declared_type')
  return {
    ddl: u.ddl,
    path: PATH_SQL(spec.path, schema),
    fills: [...allFills(spec.fills, tables), ...joinFills(tables)],
    params: params.map((p) => ({ name: p.name, type: p.ty.name })),
    strict: spec.strict,
    body,
    declare: spec.decl,
    args,
    features,
    grouping: false,
  }
}

export const joinsFamily: Family<JoinsSpec> = {
  name: 'joins',
  arb: joinsArb,
  render: renderJoins,
  features: SET_FEATURES,
}
