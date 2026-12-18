import fc = require('fast-check')
import type { Fill } from './model'
import type { Family, Plan } from './plan'
import { PATH_SQL } from './render'
import {
  EXO_CAST,
  fillLit,
  buildUniverse,
  condition,
  fillsArb,
  grants,
  item,
  itArb,
  uspecArb,
  type Col,
  type Ctx,
  type G,
  type It,
  type T,
  type Table,
  type USpec,
} from './typed'
import { SET_FEATURES, type PredSpec } from './sets'

/**
 * The exotic family: an outer join whose nullable side carries a marker, a set operation of the join with a row of
 * another type, and a predicate over the result that recovers a sibling column of the nullable side:
 *
 *     WITH j AS (SELECT r.marker AS o0, r.id AS o1 FROM ta a LEFT JOIN (SELECT <marker> AS marker, b.id FROM tb b) r ON r.id = a.id
 *                EXCEPT
 *                SELECT <marker of another type> AS o0, <id> AS o1)
 *     SELECT o1 AS k FROM j WHERE o0 IS NOT NULL
 *
 * The two markers differ in type, so the set operation converts the join's marker (a NULL one included) to the common
 * type, and a conversion can turn NULL into a value: a user cast that is not STRICT, from `varbit[]` (alone or as a
 * domain) to an array of an enum (the mapper reads the type, but does not trace what the cast function does with a
 * NULL), or a function call whose result type the mapper does not infer (`abs(x::float4)`, `lower(x)`). The predicate then does not prove the join
 * matched, and a sibling column that is NULL for an unmatched row must stay nullable.
 */

export interface MkSpec {
  /** 0: an expression of the group; 1..: an `varbit[]` form (where the cast to the enum array is implicit) */
  vb: number
  it: It
}
export interface ExoSpec {
  u: USpec
  path: number
  /** The group of the marker */
  g: number
  idTy: number
  markerTy: number
  /** 0 LEFT, 1 RIGHT, 2 FULL, 3 INNER (a control: nothing to recover) */
  join: number
  rightNn: boolean
  mk: MkSpec
  mkWhere: PredSpec | null
  /** 0: `SELECT .. AS o0, .. AS o1`, 1: a `VALUES` row, 2: a select from `tb` */
  other: number
  mk2: MkSpec
  id2: { lit: boolean; ty: number; v: number; it: It }
  op: number
  swap: boolean
  /** 0: CTE, 1: MATERIALIZED CTE, 2: subquery, 3: NOT MATERIALIZED CTE */
  wrap: number
  /** 0: `*`, 1: `o1 AS k`, 2: `o0, o1`, 3: `o1, o0` */
  proj: number
  pred: PredSpec
  predOn: number
  decl: number[]
  fills: [Fill, Fill, Fill]
}

const SET_OPS = [
  'EXCEPT',
  'UNION',
  'INTERSECT',
  'UNION ALL',
  'EXCEPT ALL',
  'INTERSECT ALL',
] as const
const GROUP_PICK: G[] = [
  'earr',
  'earr',
  'earr',
  'earr',
  'num',
  'num',
  'text',
  'e0',
  'vb',
  'tarr',
  'bool',
]
const JOIN_SQL = ['LEFT', 'RIGHT', 'FULL', 'INNER'] as const

const predSpec: fc.Arbitrary<PredSpec> = fc.record({ c: fc.nat(5), op: fc.nat(11), v: fc.nat(5) })
const mkSpec: fc.Arbitrary<MkSpec> = fc.record({
  vb: fc.oneof(
    { arbitrary: fc.constant(0), weight: 2 },
    { arbitrary: fc.integer({ min: 1, max: 4 }), weight: 5 }
  ),
  it: itArb,
})

export const exoArb: fc.Arbitrary<ExoSpec> = fc.record({
  u: uspecArb,
  path: fc.nat(4),
  g: fc.nat(GROUP_PICK.length - 1),
  idTy: fc.nat(1),
  markerTy: fc.nat(5),
  join: fc.oneof(
    { arbitrary: fc.constant(0), weight: 5 },
    { arbitrary: fc.constant(1), weight: 2 },
    { arbitrary: fc.constant(2), weight: 2 },
    { arbitrary: fc.constant(3), weight: 1 }
  ),
  rightNn: fc.boolean(),
  mk: mkSpec,
  mkWhere: fc.option(predSpec, { nil: null }),
  other: fc.nat(2),
  mk2: mkSpec,
  id2: fc.record({ lit: fc.boolean(), ty: fc.nat(3), v: fc.nat(3), it: itArb }),
  op: fc.oneof({ arbitrary: fc.constant(0), weight: 4 }, { arbitrary: fc.nat(5), weight: 4 }),
  swap: fc.boolean(),
  wrap: fc.nat(3),
  proj: fc.nat(3),
  pred: predSpec,
  predOn: fc.oneof(
    { arbitrary: fc.constant(0), weight: 4 },
    { arbitrary: fc.constant(1), weight: 1 }
  ),
  decl: fc.array(fc.nat(6), { minLength: 3, maxLength: 3 }),
  fills: fillsArb(2),
})

const pathHasSchema = (i: number): boolean => i >= 1 && i <= 3
const ID_TYPES = ['pg_catalog.int4', 'pg_catalog.int8']
const ID_LITS = ['pg_catalog.int4', 'pg_catalog.int8', 'pg_catalog.numeric', 'pg_catalog.float4']

export function renderExotic(spec: ExoSpec, schema: string): Plan {
  const features = new Set<string>()
  const feat = (f: string): void => void features.add(f)
  feat(`path_${['empty', 'schema_catalog', 'catalog_schema', 'schema', 'catalog'][spec.path]}`)
  const base = buildUniverse(schema, spec.u, feat)
  const g = GROUP_PICK[spec.g % GROUP_PICK.length]!
  const u = base
  const idT: T = base.types.find((t) => t.name === ID_TYPES[spec.idTy % 2])!
  const markerT = u.by(g)[spec.markerTy % u.by(g).length]!
  const tables: Table[] = [
    {
      name: `${schema}.ta`,
      cols: [
        { ty: idT, nn: true },
        { ty: markerT, nn: false },
      ],
    },
    {
      name: `${schema}.tb`,
      cols: [
        { ty: idT, nn: spec.rightNn },
        { ty: markerT, nn: false },
      ],
    },
  ]
  base.ddl.push(
    ...tables.map(
      (t) =>
        `CREATE TABLE ${t.name} (id ${idT.name}${t.cols[0]!.nn ? ' NOT NULL' : ''}, mk ${markerT.name})`
    ),
    ...grants(schema)
  )
  const implicit = base.casts.some((x) => x.id === EXO_CAST && x.ctx === 'i')
  const hasPath = pathHasSchema(spec.path)

  const body = (mode: 'fn' | 'view'): string => {
    const ctxOf = (cols: Col[]): Ctx => ({ u, cols, params: [], mode, hasPath, feat })
    const bCols: Col[] = [
      { sql: 'b.id', ty: idT, nn: spec.rightNn },
      { sql: 'b.mk', ty: markerT, nn: false },
    ]
    const marker = (m: MkSpec, cols: Col[]): string => {
      if (g === 'earr' && implicit && m.vb > 0) {
        feat('marker_varbit')
        const s = base.s
        return [
          '',
          `ARRAY[B'1'::pg_catalog.varbit]`,
          `'{1}'::${s}.dvb`,
          `ARRAY[B'1'::pg_catalog.varbit, B'01'::pg_catalog.varbit]`,
          `NULL::pg_catalog.varbit[]`,
        ][m.vb % 5]!
      }
      return item(m.it, g, ctxOf(cols))
    }
    const idOf = (): string => {
      const i = spec.id2
      if (i.lit) return `(${i.v})::${ID_LITS[i.ty % ID_LITS.length]}`
      return item(i.it, 'num', ctxOf([]))
    }
    const pred = (p: PredSpec, cols: Col[]): string =>
      condition(cols[p.c % cols.length]!, p.op, p.v, ctxOf(cols))
    const where = spec.mkWhere ? ` WHERE ${pred(spec.mkWhere, bCols)}` : ''
    const sub = `(SELECT ${marker(spec.mk, bCols)} AS marker, b.id FROM ${tables[1]!.name} b${where}) r`
    const join = JOIN_SQL[spec.join % 4]!
    feat(`join_${join.toLowerCase()}`)
    const from =
      join === 'RIGHT'
        ? `${sub} RIGHT JOIN ${tables[0]!.name} a ON r.id = a.id`
        : `${tables[0]!.name} a ${join} JOIN ${sub} ON r.id = a.id`
    const left = `SELECT r.marker AS o0, r.id AS o1 FROM ${from}`
    let right: string
    switch (spec.other % 3) {
      case 0:
        feat('arm_bare')
        right = `SELECT ${marker(spec.mk2, [])} AS o0, ${idOf()} AS o1`
        break
      case 1:
        feat('arm_values')
        right = `SELECT * FROM (VALUES (${marker(spec.mk2, [])}, ${idOf()})) AS v(o0, o1)`
        break
      default:
        feat('arm_table')
        right = `SELECT ${marker(spec.mk2, bCols)} AS o0, ${idOf()} AS o1 FROM ${tables[1]!.name} b`
        break
    }
    const op = SET_OPS[spec.op % SET_OPS.length]!
    feat(`set_${op.toLowerCase().replace(' all', '_all').replace(' ', '_')}`)
    const tree = spec.swap ? `(${right}) ${op} (${left})` : `(${left}) ${op} (${right})`
    const wcols: Col[] = [
      { sql: 'w.o0', ty: u.by(g)[0]!, nn: false },
      { sql: 'w.o1', ty: idT, nn: false },
    ]
    const p = spec.pred
    const pr = condition(wcols[spec.predOn % 2]!, p.op, p.v, ctxOf(wcols))
    feat(spec.predOn % 2 === 0 ? 'where_on_marker' : 'where_on_id')
    const proj = ['w.*', 'w.o1 AS k', 'w.o0, w.o1', 'w.o1, w.o0'][spec.proj % 4]!
    switch (spec.wrap % 4) {
      case 0:
        feat('wrap_cte')
        return `WITH w AS (${tree}) SELECT ${proj} FROM w WHERE ${pr}`
      case 1:
        feat('wrap_cte_materialized')
        return `WITH w AS MATERIALIZED (${tree}) SELECT ${proj} FROM w WHERE ${pr}`
      case 3:
        feat('wrap_cte')
        return `WITH w AS NOT MATERIALIZED (${tree}) SELECT ${proj} FROM w WHERE ${pr}`
      default:
        feat('wrap_subquery')
        return `SELECT ${proj} FROM (${tree}) AS w WHERE ${pr}`
    }
  }
  body('fn')
  if (spec.decl.some((d) => d % 7 !== 0)) feat('declared_type')
  const fillSql = (a: number[], b: number[]): string[] => {
    const rows = (t: Table, ids: number[]): string =>
      ids
        .map((i) => `(${fillLit(idT, i)}, ${i % 3 === 2 ? 'NULL' : fillLit(markerT, i)})`)
        .join(', ')
    return [
      `TRUNCATE ${tables[0]!.name}, ${tables[1]!.name}`,
      ...(a.length ? [`INSERT INTO ${tables[0]!.name} VALUES ${rows(tables[0]!, a)}`] : []),
      ...(b.length ? [`INSERT INTO ${tables[1]!.name} VALUES ${rows(tables[1]!, b)}`] : []),
    ]
  }
  return {
    ddl: base.ddl,
    path: PATH_SQL(spec.path, schema),
    fills: [
      fillSql([0, 1, 2, 3], [0, 1, 2]),
      fillSql([0, 1], []),
      fillSql([], [0, 1]),
      fillSql([1, 2], [2, 3]),
    ],
    params: [],
    strict: false,
    body,
    declare: spec.decl,
    args: [[]],
    features,
    grouping: false,
  }
}

export const EXO_FEATURES = [
  ...SET_FEATURES,
  'exo_cast_strict',
  'exo_cast_nonstrict',
  'exo_cast_implicit',
  'exo_cast_assignment',
  'item_function',
  'marker_varbit',
  'where_on_marker',
  'where_on_id',
  'set_except',
  'set_union',
  'set_intersect',
  'set_union_all',
  'set_except_all',
  'set_intersect_all',
] as const

export const exoticFamily: Family<ExoSpec> = {
  name: 'exotic',
  arb: exoArb,
  render: renderExotic,
  features: EXO_FEATURES,
}
