import fc = require('fast-check')

/**
 * The data a fuzz case is made of: plain records of small integers, never SQL text. Every reference is an integer that
 * the renderer resolves modulo what exists (a column, a key, a type), so any value fast-check produces or shrinks to
 * names something and the case is valid by construction; what is generated is a choice, not a program. The renderer
 * (`render.ts`) turns it into DDL, one `LANGUAGE sql` function and the rows of three fills.
 */

/** An expression. `ref` is a source column where a key or a derived column is defined, and a grouping key in an output. */
export type E =
  | { t: 'ref'; i: number }
  | { t: 'const'; k: number; v: number }
  | { t: 'agg'; f: number; a: E }
  | { t: 'cast'; e: E; to: number; tn: number; style: number }
  | { t: 'coalesce'; a: E; b: E }
  | { t: 'case'; c: E; op: number; th: E; el: E | null }
  | { t: 'isnull'; e: E; neg: boolean }
  | { t: 'op'; op: number; a: E; b: E }

export interface ColSpec {
  /** Index into the type list of the schema */
  ty: number
  nn: boolean
}
export interface TableSpec {
  cols: ColSpec[]
}
export interface DomainSpec {
  /** Index into the base types a domain can have */
  base: number
  chk: boolean
}
export interface CastSpec {
  /** The enum the cast is from */
  e: number
  /** 0: int4, 1: boolean, 2: numeric (functions), 3: oid (no function) */
  kind: number
  strict: boolean
}
export interface SchemaSpec {
  /** Label counts */
  enums: number[]
  domains: DomainSpec[]
  /** Domains named like a builtin type (`int4`, `int8`, `bool`, `text`), by index into those names */
  shadows: number[]
  casts: CastSpec[]
  tables: TableSpec[]
}

export interface ValuesCol {
  kind: number
  picks: number[]
  /** The row that is NULL (the first never is); past the rows, none */
  nullAt: number
}
export type Source =
  | { k: 'table'; t: number; bare: boolean }
  /** `mat`: 0 default, 1 MATERIALIZED, 2 NOT MATERIALIZED; `sub`: a subquery in FROM, not a CTE */
  | { k: 'cte'; t: number; mat: number; cols: E[]; sub: boolean }
  | { k: 'values'; cols: ValuesCol[]; rows: number }

export interface KeySpec {
  e: E
  /** 0: the expression, 1: the bare column name, 2: the ordinal of its output column, 3: the alias of its output column */
  spell: number
}
export type GSet =
  | { k: 'tuple'; keys: number[] }
  | { k: 'rollup'; keys: number[] }
  | { k: 'cube'; keys: number[] }
export type GItem =
  | { k: 'plain'; key: number }
  | { k: 'rollup'; keys: number[] }
  | { k: 'cube'; keys: number[] }
  | { k: 'sets'; sets: GSet[] }
export type OutSpec = { k: 'key'; i: number } | { k: 'expr'; e: E }
export interface QuerySpec {
  src: Source
  /** `SELECT s.*` over a source whose every column is a grouping key */
  star: boolean
  keys: KeySpec[]
  items: GItem[]
  outs: OutSpec[]
}

export interface Cell {
  pick: number
  /** Percent roll: the cell is NULL when it is under the fill's threshold and the column is nullable */
  nr: number
}
/** Per table, per row, per column */
export type Fill = Cell[][][]

export interface CaseSpec {
  schema: SchemaSpec
  /** The function's `SET search_path`, by index (`SEARCH_PATHS`) */
  path: number
  query: QuerySpec
  /** The three fills: NULL-free, NULL-heavy, mixed (`FILL_THRESHOLDS`) */
  fills: [Fill, Fill, Fill]
}

export const SEARCH_PATHS = [
  'empty',
  'schema+catalog',
  'catalog+schema',
  'schema',
  'catalog',
] as const
export const FILL_THRESHOLDS = [0, 45, 15] as const

// ---------------------------------------------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------------------------------------------

const ref = fc.record({ t: fc.constant('ref' as const), i: fc.nat(7) })
const constant = fc.record({ t: fc.constant('const' as const), k: fc.nat(7), v: fc.nat(5) })
const leaf = fc.oneof(
  { arbitrary: ref, weight: 5 },
  { arbitrary: constant, weight: 1 }
) as fc.Arbitrary<E>

const { e: exprArb } = fc.letrec<{ e: E }>((tie) => {
  const e = tie('e') as fc.Arbitrary<E>
  return {
    e: fc.oneof(
      { maxDepth: 3, depthSize: 'small', withCrossShrink: true },
      leaf,
      {
        arbitrary: fc.record({
          t: fc.constant('cast' as const),
          e,
          to: fc.nat(40),
          tn: fc.nat(2),
          style: fc.nat(1),
        }),
        weight: 4,
      },
      { arbitrary: fc.record({ t: fc.constant('coalesce' as const), a: e, b: e }), weight: 2 },
      {
        arbitrary: fc.record({
          t: fc.constant('case' as const),
          c: e,
          op: fc.nat(5),
          th: e,
          el: fc.option(e, { nil: null, freq: 2 }),
        }),
        weight: 2,
      },
      {
        arbitrary: fc.record({ t: fc.constant('isnull' as const), e, neg: fc.boolean() }),
        weight: 1,
      },
      {
        arbitrary: fc.record({ t: fc.constant('op' as const), op: fc.nat(9), a: e, b: e }),
        weight: 2,
      },
      { arbitrary: fc.record({ t: fc.constant('agg' as const), f: fc.nat(5), a: e }), weight: 2 }
    ),
  }
})
export { exprArb }

const colSpec = fc.record({ ty: fc.nat(40), nn: fc.boolean() })
const tableSpec = fc.record({ cols: fc.array(colSpec, { minLength: 2, maxLength: 5 }) })
const schemaSpec: fc.Arbitrary<SchemaSpec> = fc.record({
  enums: fc.array(fc.integer({ min: 2, max: 3 }), { maxLength: 2 }),
  domains: fc.array(fc.record({ base: fc.nat(12), chk: fc.boolean() }), { maxLength: 3 }),
  shadows: fc.array(fc.nat(3), { maxLength: 2 }),
  casts: fc.array(fc.record({ e: fc.nat(1), kind: fc.nat(3), strict: fc.boolean() }), {
    maxLength: 2,
  }),
  tables: fc.array(tableSpec, { minLength: 1, maxLength: 2 }),
})

const valuesCol = fc.record({
  kind: fc.nat(4),
  picks: fc.array(fc.nat(9), { minLength: 4, maxLength: 4 }),
  nullAt: fc.nat(6),
})
const source = (): fc.Arbitrary<Source> =>
  fc.oneof(
    {
      arbitrary: fc.record({ k: fc.constant('table' as const), t: fc.nat(1), bare: fc.boolean() }),
      weight: 4,
    },
    {
      arbitrary: fc.record({
        k: fc.constant('cte' as const),
        t: fc.nat(1),
        mat: fc.nat(2),
        cols: fc.array(keyExpr, { minLength: 1, maxLength: 4 }),
        sub: fc.boolean(),
      }),
      weight: 5,
    },
    {
      arbitrary: fc.record({
        k: fc.constant('values' as const),
        cols: fc.array(valuesCol, { minLength: 1, maxLength: 3 }),
        rows: fc.integer({ min: 2, max: 4 }),
      }),
      weight: 1,
    }
  )

const keyIdx = fc.nat(5)
const keyList = fc.array(keyIdx, { minLength: 1, maxLength: 3 })
const gset: fc.Arbitrary<GSet> = fc.oneof(
  {
    arbitrary: fc.record({
      k: fc.constant('tuple' as const),
      keys: fc.array(keyIdx, { maxLength: 2 }),
    }),
    weight: 4,
  },
  { arbitrary: fc.record({ k: fc.constant('rollup' as const), keys: keyList }), weight: 1 },
  { arbitrary: fc.record({ k: fc.constant('cube' as const), keys: keyList }), weight: 1 }
)
const gitem: fc.Arbitrary<GItem> = fc.oneof(
  { arbitrary: fc.record({ k: fc.constant('plain' as const), key: keyIdx }), weight: 2 },
  { arbitrary: fc.record({ k: fc.constant('rollup' as const), keys: keyList }), weight: 4 },
  { arbitrary: fc.record({ k: fc.constant('cube' as const), keys: keyList }), weight: 2 },
  {
    arbitrary: fc.record({
      k: fc.constant('sets' as const),
      sets: fc.array(gset, { minLength: 1, maxLength: 3 }),
    }),
    weight: 3,
  }
)
const aggRoot: fc.Arbitrary<E> = fc.record({
  t: fc.constant('agg' as const),
  f: fc.nat(5),
  a: exprArb,
})
const outSpec: fc.Arbitrary<OutSpec> = fc.oneof(
  { arbitrary: fc.record({ k: fc.constant('key' as const), i: keyIdx }), weight: 3 },
  { arbitrary: fc.record({ k: fc.constant('expr' as const), e: exprArb }), weight: 3 },
  { arbitrary: fc.record({ k: fc.constant('expr' as const), e: aggRoot }), weight: 3 }
)
const keyExpr: fc.Arbitrary<E> = fc.oneof(
  { arbitrary: ref as fc.Arbitrary<E>, weight: 3 },
  { arbitrary: exprArb, weight: 2 }
)
const querySpec: fc.Arbitrary<QuerySpec> = fc.record({
  src: source(),
  star: fc.nat(6).map((n) => n === 0),
  keys: fc.array(fc.record({ e: keyExpr, spell: fc.nat(3) }), { minLength: 1, maxLength: 4 }),
  items: fc.array(gitem, { minLength: 1, maxLength: 3 }),
  outs: fc.array(outSpec, { minLength: 1, maxLength: 4 }),
})

const cell = fc.record({ pick: fc.nat(29), nr: fc.nat(99) })
const fill = (minRows: number): fc.Arbitrary<Fill> =>
  fc.array(
    fc.array(fc.array(cell, { minLength: 5, maxLength: 5 }), { minLength: minRows, maxLength: 6 }),
    {
      minLength: 2,
      maxLength: 2,
    }
  )

export const caseArb: fc.Arbitrary<CaseSpec> = fc.record({
  schema: schemaSpec,
  path: fc.nat(SEARCH_PATHS.length - 1),
  query: querySpec,
  fills: fc.tuple(fill(2), fill(1), fill(1)),
})
