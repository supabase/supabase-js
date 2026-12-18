import { relationKey } from '../keys'
import { normalizeType } from '../printer/pg-types'
import { aggregateOverloaded } from './overloads'
import type { RoutineOverload } from '../schema/routines'
import type {
  AggregateOverloads,
  CatalogRelation,
  ColumnSource,
  ProofResult,
  TraceCatalog,
  TraceInput,
  TraceResult,
  TracedColumn,
  UserDefinitions,
} from './types'

/** A libpg_query node. Only the fields read here are relied upon, so the parser's PG major version is free. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = any

export type ParseSql = (sql: string) => Promise<{ stmts: Node[] } | { error: string }>

/** The query is outside what the tracer understands: the whole result degrades to all-nullable. */
class Unsupported extends Error {}

interface Col {
  name: string
  nullable: boolean
  reason?: string
  source?: ColumnSource
  /**
   * The column of a view this one is, read through that view (`relationCols`): whatever the view's column is, a
   * pass-through of a stored column or an expression of it. A cast, COALESCE, aggregate or any other expression of it,
   * and a set operation of arms that disagree on it, is no longer that column and drops it, as it drops `source`.
   */
  via?: ColumnSource
  /**
   * The value's type when it is a `pg_catalog` type: the planner's internal spelling (`int4`, `timestamptz`, `text[]`).
   * Absent when the type is not built in or is not known, and `unknown` for the type of a string literal or a NULL
   * that no other operand has decided yet.
   */
  type?: string
  /**
   * The exact type of the value, modifier included (`exactOf`): the schema, name, modifier and array dimensions that
   * `format_type` and a cast target spell. Present only where it is a fact: the declared type of a catalog column, a
   * cast target, or the result of a construct whose type the tracer knows. Absent means unknown, never "no modifier": a
   * value with no modifier says so (`modifier: ''`), as `price::numeric` does.
   */
  exact?: ExactType
  /**
   * Identifies the column of a range table entry (`Run.single` stamps it). The copies an outer join makes of it keep the
   * id, so a predicate that rejects the column's NULLs finds every copy.
   */
  id?: number
  /**
   * The outer joins whose NULL-extended rows are the only reason this column is nullable: it was proven non-null
   * before each of them made it the nullable side (a LEFT, RIGHT or FULL JOIN with no match). Present only on such a
   * column, which is non-null again in a row where every one of these joins matched (`Facts.joins`). The ids are
   * per range table entry (`Run.single` renumbers them), so a column of one use of a CTE says nothing about another.
   */
  guarded?: number[]
  /**
   * The outer joins that are the reason for `queryNull` of a column that is nullable anyway (a nullable stored column on
   * the nullable side of an outer join). A row where every one of them matched has the data's own NULL only, so the
   * column keeps its nullability and loses `queryNull` there (`Facts.joins`). Numbered like `guarded`.
   */
  joinNull?: number[]
  /**
   * The NULL of the column's own that `queryNull` held before an outer join made it the nullable side (a CASE's, a
   * grouping set's, a set operation arm's), on a column that has `joinNull`. The join's NULL is on top of it: `queryNull`
   * is the whole column's now, unconditional and with no sets to read, and a row where every one of the joins matched has
   * this alone (`Facts.joins`), as the column was read before the join.
   */
  own?: { queryNull: string; conditional?: true; omitted?: Omitted }
  /**
   * The outer joins a non-null value of this column says matched, for a column that no match recovers: a column of `*`
   * that a grouping set leaves out was NULL-ed by the query, not by the join (`starColumn`). Numbered like `guarded`.
   */
  impliesMatch?: number[]
  /**
   * Why the query itself makes this column NULL, set only on a nullable column: a NULL the data cannot take away (a NULL
   * constant, a CASE with no ELSE, the nullable side of an outer join, a grouping set or a set operation arm that leaves
   * it out), whatever the stored columns hold. A nullable stored column and the result of a function or operator that
   * can return NULL for non-NULL input are the data's, and do not set it.
   */
  queryNull?: string
  /**
   * Every NULL the query makes of this column (`queryNull`) is a CASE condition's: the rows where the condition fails.
   * Another CASE can have a value there, so two such columns need not be NULL together, as two outer joins' or a
   * constant's are (a COALESCE of them is NULL where neither side matches).
   */
  conditional?: true
  /**
   * The value is NULL in every row, whatever the data and the grouping set: a NULL constant, and what only NULL gives (a
   * CASE of NULL results, an operator or a cast of a NULL, a column of a CTE or a subquery that is one). A NULL some rows
   * have (an absent ELSE next to a value) is only `queryNull`. It survives a projection, where a per-set fact does not.
   */
  alwaysNull?: true
  /**
   * The grouping sets of the SELECT this column is a column of that leave it out, where that SELECT has GROUPING SETS,
   * ROLLUP or CUBE: what `queryNull` of the column says as a whole (NULL in the rows of a set that omits it) is this per
   * set, and a COALESCE of columns of one SELECT reads it so (`coalesceNull`). Carried by what keeps the NULL of the
   * column set by set (a pass-through, a cast that keeps NULL, a strict operator, a COALESCE); dropped by the rest (a
   * set operation), where the columns of the sets stay no more than a conditional NULL. A CASE keeps the sets that leave
   * out every one of its results (`caseOmission`), and one of a COALESCE or a CASE is read through the conversion to the
   * type of the result (`throughCommon`), which a cast function that is called for NULL does not keep it across. The
   * nullable side of an outer join keeps it in `own` while the join's NULL is on top, and a proof that the join matched
   * gives it back. A verdict with no record is what was made after the sets (a CASE or an outer join in the SELECT that
   * reads them or above it): its NULL is no NULL of any set.
   */
  omitted?: Omitted
}

/** The grouping sets of one SELECT that omit a column, and what the sets that keep it say of it */
interface Omitted {
  /** The SELECT the sets are those of, per use of it (`Run.single` numbers it again for each range table entry) */
  select: number
  /** The number of sets of the SELECT */
  count: number
  /**
   * The sets that leave the column out, as the bits of `Verdict.groupNull`: the column is NULL for certain in them. None
   * (`0n`) is a column every set keeps, whose NULLs were made below the grouping (`belowGrouping`): `kept` is all it says,
   * and what the sets that omit another column prove (`assume`) does not take it back.
   */
  sets: bigint
  /**
   * What the column is in the other sets: the NULLs of the expression it is (`queryNull`, `conditional`), which come
   * from below the grouping. They are those of the sets `in` only, where a COALESCE of columns found them in some of
   * the sets it keeps (`coalesceNull`): absent, every set outside `sets`. A set outside both has a value.
   */
  kept: { queryNull?: string; conditional?: true; in?: bigint }
}

/** A named range table entry. `cols: null` means its columns are unknown (function, unknown relation, ...). */
interface Rel {
  alias: string
  /** schema of an unaliased catalog relation, for `schema.table.column` references */
  schema?: string
  /**
   * The entry reads a catalog table itself, not a view, CTE, subquery or function: its columns are those of one row of
   * the table, which a foreign key of several columns needs to name one row
   */
  plain?: boolean
  cols: Col[] | null
}

interface Scope {
  rels: Rel[]
  /** Columns an unqualified name can resolve to, in `*` order (USING columns merged). */
  visible: Col[]
  open: boolean
}

interface CteEntry {
  name: string
  aliasNames: string[]
  query: Node
  recursive: boolean
  ctx: Ctx
  cols?: Promise<Col[]>
}

interface Ctx {
  ctes: ReadonlyMap<string, CteEntry>
  /** enclosing scopes visible through LATERAL, innermost first */
  outer: Scope[]
  params: string[]
  /**
   * The declared type of each parameter by name and by position (`$1` is `[0]`), when the caller knows it
   * (`proveRoutineResult`): a parameter can be NULL, but its type is known, which a `COALESCE(param, 0)` needs
   */
  paramTypes?: { named: ReadonlyMap<string, string>; positional: readonly string[] }
  functionName?: string
  viewStack: string[]
  /** The query is the definition of a view whose writes can bypass its predicates (`CatalogRelation.predicatesUnenforced`) */
  predicatesUnenforced: boolean
  /** Set for a raw function body only: a view it selects from is read from `pg_get_viewdef` text, which qualifies every name */
  userDefinitions?: UserDefinitions
  /** `CatalogIndex.arrays`: what a cast target naming the array type of a user type, `_name`, is the array of */
  arrays: ReadonlyMap<string, ExactType>
  /** `CatalogIndex.listed`: the types the catalog lists, where a `_name` it does not link is a type of its own */
  listed: ReadonlySet<string> | undefined
}

/** What `Run.groupingKey` makes of an expression */
interface GroupingKey {
  /** The canonical tree of the expression as JSON: equal keys are one expression */
  key: string
  /** The tree the key is of, which `compareTrees` reads */
  tree: unknown
  /** The key with every cast taken off: an expression whose loose key is this one differs from it by its casts only */
  loose: string
  /** It names something the tracer cannot resolve, so it may be any expression */
  unresolved: boolean
}

/** A grouping expression, with the sets that keep it */
interface GroupingItem extends Omit<GroupingKey, 'key'> {
  /** The sets that keep it: bit `i` is the `i`-th set of the query */
  present: bigint
}

/** What the GROUP BY of the SELECT an expression belongs to says about it */
interface Grouping {
  /**
   * GROUPING SETS, ROLLUP or CUBE: every grouping expression (`Run.groupingKey`) with the sets that keep it. A set leaves
   * an expression out when none of the items it keeps is that expression, and the expression is NULL in its rows.
   * `unresolved` is set when a grouping item names something the tracer cannot resolve (a column of a relation whose
   * columns are unknown, a name that is no column and no output alias): it may be any expression.
   */
  sets?: {
    items: ReadonlyMap<string, GroupingItem>
    count: number
    unresolved: boolean
    /** The SELECT the sets are those of (`Omitted.select`) */
    select: number
  }
  /** A plain GROUP BY on an input column: the query has no group without a row */
  nonEmpty: boolean
}

const NO_GROUPING: Grouping = { nonEmpty: false }

type Verdict = Pick<
  Col,
  | 'nullable'
  | 'reason'
  | 'source'
  | 'via'
  | 'type'
  | 'queryNull'
  | 'conditional'
  | 'exact'
  | 'alwaysNull'
  | 'omitted'
> & {
  /**
   * The grouping sets (`Grouping.sets`: bit `i` for the `i`-th) in which the value is NULL for certain because a set
   * leaves a grouping expression it reads out. A NULL in every set (`alwaysNull`) or only in some rows (an absent ELSE)
   * has no bit. Never set on a column: `simple` turns it into `queryNull` where it is not empty, as the sets of one
   * SELECT mean nothing to the query around it.
   */
  groupNull?: bigint
}

const EMPTY: Scope = { rels: [], visible: [], open: false }
const NON_NULL: Verdict = { nullable: false }
const nullable = (reason: string, source?: ColumnSource): Verdict =>
  source ? { nullable: true, reason, source } : { nullable: true, reason }
/** A NULL the query makes itself (`Col.queryNull`) */
const queryNull = (reason: string): Verdict => ({ nullable: true, reason, queryNull: reason })
/** A NULL in every row (`Col.alwaysNull`) */
const alwaysNull = (reason: string): Verdict => ({ ...queryNull(reason), alwaysNull: true })
/**
 * The NULLs the query makes of `v` (`queryNull`, `alwaysNull`, `groupNull`, and per set `omitted`), as the fields of a
 * verdict whose value is NULL where `v` is
 */
const nulls = (
  v: Verdict
): Pick<Verdict, 'queryNull' | 'conditional' | 'alwaysNull' | 'groupNull' | 'omitted'> => ({
  ...(v.queryNull ? { queryNull: v.queryNull } : {}),
  ...(v.queryNull && v.conditional ? { conditional: true as const } : {}),
  ...(v.alwaysNull ? { alwaysNull: v.alwaysNull } : {}),
  ...(v.groupNull ? { groupNull: v.groupNull } : {}),
  ...(v.omitted ? { omitted: v.omitted } : {}),
})
/** Every grouping set of the SELECT, as the bits of `Verdict.groupNull` */
const everySet = (grouping: Grouping): bigint =>
  grouping.sets ? (1n << BigInt(grouping.sets.count)) - 1n : 0n
/** The sets of the SELECT in which `v` is NULL for certain: every one for a value that is NULL in every row */
const nullSets = (v: Verdict, grouping: Grouping): bigint =>
  v.alwaysNull ? everySet(grouping) : (v.groupNull ?? 0n)
/**
 * A type as `format_type` spells it: its schema and name, its modifier (`''` for none, else `(10,2)`) and its array
 * dimensions. Two types are the same one when `sameExact`; `typeKey` is what a lookup of the type, whatever its
 * modifier, goes by.
 */
interface ExactType {
  schema: string
  name: string
  modifier: string
  dims: number
}
/** The key of a type without its modifier: a name with a dot or a bracket in it cannot be mistaken for another */
const typeKey = (t: Pick<ExactType, 'schema' | 'name' | 'dims'>): string =>
  JSON.stringify([t.schema, t.name, t.dims])
const sameExact = (a: ExactType | undefined, b: ExactType | undefined): boolean =>
  a !== undefined && b !== undefined && typeKey(a) === typeKey(b) && a.modifier === b.modifier
/** The key of the cast from one type to another, whatever their modifiers */
const castKey = (from: ExactType, to: ExactType): string =>
  JSON.stringify([typeKey(from), typeKey(to)])
/** The exact type of a value of the built-in type `type` that has no modifier: a constant, the result of an operator */
const exactOfType = (type: string | undefined): { exact?: ExactType } => {
  if (type === undefined || type === UNKNOWN) return {}
  const name = type.replace(/(\[\])+$/, '')
  return {
    exact: { schema: 'pg_catalog', name, modifier: '', dims: (type.length - name.length) / 2 },
  }
}
/**
 * The exact type PostgreSQL gives the inputs of a COALESCE, the results of a CASE or the values of a VALUES column:
 * `select_common_type` for the type, then `select_common_typmod` for the modifier. Inputs that are all of one type keep
 * it, a domain included. Otherwise a domain is read as its base type and an input of no type yet (a string literal, a
 * NULL, the NULL an absent ELSE is: `implicitNull`) is skipped: the type is the base type they share, the widest of
 * several numeric ones, the first of several of `text`, `varchar` and `bpchar` (each converts to the others implicitly,
 * so none replaces the one before it), `text` when none has a type, and unknown for any other mix. The modifier is
 * theirs only where every input is of the common type itself and agrees on it: a domain read as its base, an input of no
 * type and an absent ELSE have none. An input of a type the tracer does not know leaves the type unknown. The inputs are
 * in the order PostgreSQL reads them: that of the arguments, the rows, and for a CASE its ELSE before its results.
 */
function commonExact(
  index: CatalogIndex,
  verdicts: readonly Pick<Verdict, 'exact' | 'type'>[],
  implicitNull = false
): { exact?: ExactType } {
  const typed: ExactType[] = []
  let untyped = implicitNull
  for (const v of verdicts) {
    if (v.exact !== undefined) typed.push(v.exact)
    else if (v.type === UNKNOWN) untyped = true
    else return {}
  }
  const first = typed[0]
  if (first === undefined) return { exact: { ...exactOfType('text').exact! } }
  if (!untyped && typed.every((t) => typeKey(t) === typeKey(first))) {
    const agree = typed.every((t) => t.modifier === first.modifier)
    return { exact: { ...first, modifier: agree ? first.modifier : '' } }
  }
  const bases: ExactType[] = []
  for (const t of typed) {
    const base = baseType(index, t)
    if (base === undefined) return {}
    bases.push(base)
  }
  const head = bases[0]!
  const of = (names: readonly string[]): boolean =>
    bases.every((b) => b.schema === 'pg_catalog' && b.dims === 0 && names.includes(b.name))
  const common = bases.every((b) => typeKey(b) === typeKey(head))
    ? head
    : of(WIDENING)
      ? { ...head, name: WIDENING[Math.max(...bases.map((b) => WIDENING.indexOf(b.name)))]! }
      : of(TEXTUAL)
        ? head
        : undefined
  return common === undefined ? {} : { exact: { ...common, modifier: '' } }
}
/**
 * The `type` and `exact` of what `commonExact` settles on: one type, so the built-in `type` is the exact type's own
 * where that is a built-in one. Where `commonExact` settles nothing the `type` is the join of the inputs' (`joinTypes`).
 */
function commonTyped(
  index: CatalogIndex,
  verdicts: readonly Pick<Verdict, 'exact' | 'type'>[],
  implicitNull = false
): { type?: string; exact?: ExactType } {
  const { exact } = commonExact(index, verdicts, implicitNull)
  const joined = verdicts.reduce<string | undefined>((type, v) => joinTypes(type, v.type), UNKNOWN)
  const own =
    exact?.schema === 'pg_catalog' && BUILTIN_TYPES.has(exact.name)
      ? exact.name + '[]'.repeat(exact.dims)
      : undefined
  const type = exact === undefined ? joined : own
  return { ...(type === undefined ? {} : { type }), ...(exact === undefined ? {} : { exact }) }
}
const BOOL = { type: 'bool', exact: { schema: 'pg_catalog', name: 'bool', modifier: '', dims: 0 } }

/**
 * What a boolean expression being true (or not true) leaves non-null in the row it was evaluated on: the columns that
 * carry these ids (`Col.id`), and the outer joins that matched (`Col.guarded`).
 */
interface Facts {
  ids: Set<number>
  joins: Set<number>
}

const noFacts = (): Facts => ({ ids: new Set(), joins: new Set() })

function addFacts(into: Facts, from: Facts): void {
  for (const id of from.ids) into.ids.add(id)
  for (const join of from.joins) into.joins.add(join)
}

/** The types `pg_catalog` ships, as the planner spells them (`isBuiltinType` of its `Planner/PgType.hs`). */
const BUILTIN_TYPES = new Set([
  'bool', 'bytea', 'char', 'name', 'int8', 'int2', 'int4', 'text', 'oid', 'tid', 'xid', 'cid', 'json', 'xml', 'jsonb',
  'jsonpath', 'float4', 'float8', 'money', 'macaddr', 'macaddr8', 'inet', 'cidr', 'bpchar', 'varchar', 'date', 'time',
  'timestamp', 'timestamptz', 'interval', 'timetz', 'bit', 'varbit', 'numeric', 'uuid', 'pg_lsn', 'tsvector', 'tsquery',
  'gtsvector', 'txid_snapshot', 'pg_snapshot', 'point', 'lseg', 'path', 'box', 'polygon', 'line', 'circle',
  'int2vector', 'oidvector', 'record', 'void', 'regproc', 'regprocedure', 'regoper', 'regoperator', 'regclass',
  'regtype', 'regrole', 'regnamespace', 'regconfig', 'regdictionary', 'regcollation', 'int4range', 'numrange',
  'tsrange', 'tstzrange', 'daterange', 'int8range', 'int4multirange', 'nummultirange', 'tsmultirange',
  'tstzmultirange', 'datemultirange', 'int8multirange',
]) // prettier-ignore

/** What a string literal or a NULL is until another operand decides: the type `unknown`. */
const UNKNOWN = 'unknown'

/**
 * The planner's spelling of a `pg_catalog` type given as `format_type` prints it, `undefined` for any other type (a
 * user type, even one printed without its schema because it is on the search path) and for an absent one.
 */
function builtinType(type: string | undefined): string | undefined {
  if (type === undefined) return undefined
  const { schema, name, dims } = normalizeType(type)
  return schema === undefined && BUILTIN_TYPES.has(name) ? name + '[]'.repeat(dims) : undefined
}

const NUMBERS = ['int2', 'int4', 'int8', 'numeric', 'float4', 'float8']
const TEXTUAL = ['text', 'varchar', 'bpchar']
const NAMED = ['name', ...TEXTUAL]

/**
 * Whether casting a non-NULL value between two built-in types gives a non-NULL value. This mirrors the planner's
 * `castKeepsNonNull` for built-in pairs (`Planner/ResultShape.hs`), where each pair was checked against the
 * PostgreSQL sources: between built-in types the cast functions of `pg_cast` never return NULL except
 * `timestamp_time`, `timestamptz_time` and `timestamptz_timetz` (NULL for infinity), so the allowlist is
 *
 * - a type to itself;
 * - among `int2`, `int4`, `int8`, `numeric`, `float4` and `float8` (out-of-range values raise an error);
 * - any type to `text`, `varchar` or `bpchar` (an output function never returns NULL for a non-NULL value);
 * - among `text`, `varchar`, `bpchar` and `name`.
 *
 * The tracer has no `pg_cast` rows, so a cast with a user type on either side is never proven here (the planner
 * proves a few of them with the catalog). The lists are copied because the planner is Haskell compiled to wasm and
 * exposes no data to the tracer; `test/tracer-casts.test.ts` runs both over the same columns so they cannot drift.
 */
function castKeepsNonNull(from: string, to: string): boolean {
  return (
    from === to ||
    (NUMBERS.includes(from) && NUMBERS.includes(to)) ||
    TEXTUAL.includes(to) ||
    (NAMED.includes(from) && NAMED.includes(to))
  )
}

/** The numeric types in the order the implicit casts widen them: PostgreSQL gives branches of two of them the later one */
const WIDENING = ['int2', 'int4', 'int8', 'numeric', 'float4', 'float8']

/** The type of an expression with two possible types (set operation arms, COALESCE arguments, CASE branches, VALUES rows). */
function joinTypes(a: string | undefined, b: string | undefined): string | undefined {
  if (a === undefined || b === undefined) return undefined
  if (a === b || b === UNKNOWN) return a
  if (a === UNKNOWN) return b
  const wider = Math.max(WIDENING.indexOf(a), WIDENING.indexOf(b))
  return WIDENING.includes(a) && WIDENING.includes(b) ? WIDENING[wider] : undefined
}

/** Types besides the numbers and the text types whose six comparison operators the tracer trusts */
const ORDERED = [
  'bool',
  'bytea',
  'date',
  'time',
  'timetz',
  'timestamp',
  'timestamptz',
  'interval',
  'uuid',
  'oid',
]
const ARITHMETIC = ['+', '-', '*', '/']
const COMPARISONS = ['=', '<>', '<', '<=', '>', '>=']
/** Every operator `operatorType` proves something about: the names a user operator of a function's search path can shadow */
export const OPERATOR_NAMES = [...ARITHMETIC, ...COMPARISONS, '||']

/**
 * The operators the tracer proves non-null over non-null operands. Strictness alone is no proof (a strict function
 * returns NULL for non-null input when it can), so this is an allowlist of `pg_catalog` operators that return NULL
 * only for a NULL operand, and only for operands of one type family (arithmetic: any two numbers): there is then a
 * `pg_catalog` operator, and where an operator of that name is defined along the search path `operator` proves nothing.
 *
 * - `+ - * /` between two numbers (`arithmeticType` is the result), and the unary minus of a number (arithmetic out of
 *   range raises an error instead of returning NULL);
 * - `= <> < <= > >=` between any two numbers (an implicit cast makes them one type), between the text types and `name`,
 *   and between two values of `bool`, `bytea`, a date or time type, `interval`, `uuid` or `oid`: the result is `bool`;
 * - text `||` between the text types: the result is `text`.
 *
 * A string literal that no cast types takes the type of the other operand. `undefined` for any other operator and type.
 */
function operatorType(op: string, types: readonly string[]): string | undefined {
  if (types.length === 1) return op === '-' && NUMBERS.includes(types[0]) ? types[0] : undefined
  const [left, right] = types
  if (ARITHMETIC.includes(op)) return arithmeticType(left, right)
  if (COMPARISONS.includes(op)) return comparable(left, right) ? 'bool' : undefined
  if (op === '||') {
    const text = (t: string): boolean => t === UNKNOWN || TEXTUAL.includes(t)
    return text(left) && text(right) ? 'text' : undefined
  }
  return undefined
}

/**
 * The result of an arithmetic operator over two numbers: the later of the two in `WIDENING`, except that a `float4`
 * meeting another type is a `float8` (the operator of `float4` and `int4` is the `float8` one).
 */
function arithmeticType(left: string, right: string): string | undefined {
  if (!NUMBERS.includes(left) || !NUMBERS.includes(right)) return undefined
  const wider = WIDENING[Math.max(WIDENING.indexOf(left), WIDENING.indexOf(right))]
  return wider === 'float4' && left !== right ? 'float8' : wider
}

function comparisonFamily(type: string): string | undefined {
  if (NUMBERS.includes(type)) return 'number'
  if (NAMED.includes(type)) return 'text'
  return ORDERED.includes(type) ? type : undefined
}

function comparable(left: string, right: string): boolean {
  if (left === UNKNOWN && right === UNKNOWN) return true
  const l = comparisonFamily(left === UNKNOWN ? right : left)
  return l !== undefined && (right === UNKNOWN || left === UNKNOWN || comparisonFamily(right) === l)
}

/**
 * Whether the unqualified `name` of an operator or a function (`names`: the parts of the name as written) may be a
 * definition of the function's search path rather than the builtin one. A `pg_catalog`-qualified name cannot.
 */
function mayBeShadowed(
  ctx: Ctx,
  kind: 'operators' | 'functions',
  names: readonly string[],
  name: string
): boolean {
  const defined = ctx.userDefinitions
  return (
    names.length === 1 &&
    defined !== undefined &&
    (defined.unknownSchema || defined[kind].includes(name))
  )
}

/** The name of a `pg_catalog` operator as an A_Expr writes it (`+`, or `OPERATOR(pg_catalog.+)`), `undefined` for another */
function operatorName(expr: Node): string | undefined {
  if (expr?.kind !== 'AEXPR_OP') return undefined
  const names = strings(expr.name)
  return names.length === 1 || (names.length === 2 && names[0] === 'pg_catalog')
    ? names[names.length - 1]
    : undefined
}

/**
 * The aggregates of a query with a plain GROUP BY that return NULL only for a group without input: `array_agg`,
 * `json_agg` and `jsonb_agg` keep NULL inputs, so a group's first row is enough; the others skip NULL inputs, so they
 * need a non-null first argument.
 */
const KEEPS_NULL_INPUT = ['array_agg', 'json_agg', 'jsonb_agg']
const SKIPS_NULL_INPUT = ['bool_and', 'bool_or', 'every', 'string_agg']
/** The aggregates `groupedAggregate` proves something about (`count` has its own facts, `AggregateOverloads`) */
export const TRUSTED_AGGREGATES = [...KEEPS_NULL_INPUT, ...SKIPS_NULL_INPUT]

/**
 * The type of such an aggregate over arguments `args`, when it is a built-in one. `array_agg` is the array of its
 * input's exact type, a domain's own (`array_agg(d)` is `d[]`, not the array of its base type). `string_agg` has the
 * overloads (text, text) and (bytea, bytea): an argument of no type fits either, so one of each is no overload, and a
 * value and a delimiter that are both of no type give `text`. An argument is read by its exact type, a domain by its base
 * type, and the family is a `pg_catalog` type's: a user type that is named `bytea` or `text` is no member of it. Only an
 * argument whose type the tracer does not have at all is of no known family.
 */
function groupedAggregateType(
  index: CatalogIndex,
  name: string,
  args: readonly Pick<Verdict, 'type' | 'exact'>[]
): Pick<Verdict, 'type' | 'exact'> {
  switch (name) {
    case 'array_agg': {
      const arg = args[0]
      if (arg?.exact !== undefined) {
        // an input that is an array (or a domain over one) makes an array of one more dimension, which is its type
        // again: the tracer does not name it
        const base = baseType(index, arg.exact)
        if (base === undefined || base.dims !== 0 || arg.exact.dims !== 0) return {}
        const exact = { ...arg.exact, modifier: '', dims: 1 }
        return {
          ...(exact.schema === 'pg_catalog' && BUILTIN_TYPES.has(exact.name)
            ? { type: `${exact.name}[]` }
            : {}),
          exact,
        }
      }
      const type = arg?.type
      if (type === undefined || type === UNKNOWN || type.endsWith('[]')) return {}
      return { type: `${type}[]`, ...exactOfType(`${type}[]`) }
    }
    case 'json_agg':
    case 'jsonb_agg': {
      const type = name.slice(0, -4)
      return { type, ...exactOfType(type) }
    }
    case 'string_agg': {
      const families = args.map((v) => {
        const base = v.exact === undefined ? undefined : baseType(index, v.exact)
        const t =
          v.exact === undefined
            ? v.type
            : base?.dims === 0 && base.schema === 'pg_catalog'
              ? base.name
              : undefined
        return t === 'bytea'
          ? t
          : t === UNKNOWN
            ? t
            : t !== undefined && TEXTUAL.includes(t)
              ? 'text'
              : undefined
      })
      if (families.length !== 2 || families.includes(undefined)) return {}
      const typed = new Set(families.filter((f) => f !== UNKNOWN))
      const type = typed.size > 1 ? undefined : (typed.values().next().value ?? 'text')
      return type === undefined ? {} : { type, ...exactOfType(type) }
    }
    default:
      return { type: 'bool', ...exactOfType('bool') }
  }
}

/** Whether a GROUP BY item reads an input column: only then is it no constant the planner can drop */
function mentionsColumn(node: Node): boolean {
  if (node === null || typeof node !== 'object') return false
  if ('ColumnRef' in node) return true
  return !('SubLink' in node) && Object.values(node).some(mentionsColumn)
}

/** The conjuncts of a condition: the operands of its top-level ANDs */
function conjuncts(node: Node): Node[] {
  const bool = node?.BoolExpr
  return bool?.boolop === 'AND_EXPR' ? (bool.args ?? []).flatMap(conjuncts) : [node]
}

/**
 * Whether a scalar subquery always yields exactly one row whose only value is an EXISTS: no FROM, so no row to
 * filter, and nothing that could remove the row (WHERE, HAVING, LIMIT, OFFSET) or add one (set operations, VALUES).
 */
function selectsOnlyExists(subselect: Node): boolean {
  const s = subselect?.SelectStmt
  return (
    s !== undefined &&
    (s.op ?? 'SETOP_NONE') === 'SETOP_NONE' &&
    !s.fromClause?.length &&
    !s.valuesLists?.length &&
    !s.whereClause &&
    !s.havingClause &&
    !s.groupClause?.length &&
    !s.limitCount &&
    !s.limitOffset &&
    s.targetList?.length === 1 &&
    s.targetList[0].ResTarget?.val?.SubLink?.subLinkType === 'EXISTS_SUBLINK'
  )
}

/** A type nothing has decided becomes `text` where a query returns it (PostgreSQL 10 and later). */
const settle = (type: string): string => (type === UNKNOWN ? 'text' : type)

/** The `type` field of a column whose catalog type is `type`: present when it is a `pg_catalog` type. */
function typeOf(type: string | undefined): { type?: string } {
  const builtin = builtinType(type)
  return builtin === undefined ? {} : { type: builtin }
}

/** The `type` and `exact` fields of a column whose catalog type is `type` */
function declared(type: string | undefined): { type?: string; exact?: ExactType } {
  const exact = exactOf(type)
  return { ...typeOf(type), ...(exact === undefined ? {} : { exact }) }
}

/** `col` with the declared type of the catalog column it is, whatever the tracer made of the expression */
function withDeclared(col: Col, type: string | undefined): Col {
  const { type: _type, exact: _exact, ...rest } = col
  return { ...rest, ...declared(type) }
}

/**
 * The modifier of a type as the key of `exactOf` spells it: none (`''`), or one or two whole numbers in parentheses.
 * `numeric(p)` is `numeric(p,0)`, the one modifier PostgreSQL stores the same way. `undefined` for any other shape,
 * which the tracer does not read.
 */
function modifierOf(name: string, modifiers: readonly string[] | undefined): string | undefined {
  if (modifiers === undefined || modifiers.length > 2) return undefined
  if (modifiers.length === 0) return ''
  return `(${name === 'numeric' && modifiers.length === 1 ? `${modifiers[0]},0` : modifiers.join(',')})`
}

/**
 * The exact type of a catalog spelling (`format_type` with a modifier), `pg_catalog` for a built-in name. `undefined`
 * where the spelling does not say which type it is (a bare name that is no built-in one) or its modifier is not a plain
 * pair of whole numbers (`numeric(10,-2)`).
 */
function exactOf(type: string | undefined): ExactType | undefined {
  if (type === undefined) return undefined
  const { schema, name, dims } = normalizeType(type)
  if (schema === undefined && !BUILTIN_TYPES.has(name)) return undefined
  // a quoted name may hold anything, a modifier is what stays in parentheses outside quotes
  const groups = type.replace(/"(?:[^"]|"")*"/g, '').match(/\([^()]*\)/g) ?? []
  const pair = groups.length === 1 ? /^\(\s*(\d+)(?:\s*,\s*(\d+))?\s*\)$/.exec(groups[0]!) : null
  const modifier = modifierOf(
    name,
    groups.length === 0 ? [] : pair ? pair.slice(1).filter((m) => m !== undefined) : undefined
  )
  return modifier === undefined
    ? undefined
    : { schema: schema ?? 'pg_catalog', name, modifier, dims }
}

interface TargetType {
  schema: string
  name: string
  dims: number
}

/**
 * The type a cast target names. A name with a schema is that type, except that `pg_catalog` names the array type of a
 * type `_name` (`pg_catalog._int8` is `int8[]`, as the catalog lists it, `UserDefinitions.catalogTypes`): one it does
 * not list is no type the tracer reads. A bare name is the first schema of the function's search path that defines it,
 * where the catalog lists that: the schemas before `pg_catalog` (`UserDefinitions.types`; a path that does not name it
 * searches it first, so none), then, for a name `pg_catalog` does not own, those after it (`typesAfter`). The names it
 * owns are the builtin ones and the inventory the catalog lists (`catalogTypes`): else it is the `pg_catalog` type of that
 * name, none the tracer reads where `pg_catalog` owns the name and it is neither a builtin type nor an array of one. A
 * catalog without a function's path (a view's definition qualifies every name) has no schema to search. A schema the
 * catalog does not list entirely may define the name, and a name nothing lists that is no built-in one may be a type of
 * any schema: `undefined`. An array is one type whatever rank is written: `int8[][]` is `int8[]`. The array type of a
 * user type the catalog links to its element (`CatalogIndex.arrays`) is the array of that element, as `array_agg` types
 * its result: `_tag` is `tag[]`. A `_name` of a user type that the catalog neither links nor lists is no type the tracer
 * reads: it may be the array of an element the catalog does not tell the array of.
 */
function targetType(typeName: Node, ctx: Ctx): TargetType | undefined {
  if (typeName?.pct_type || typeName?.setof) return undefined
  const names: unknown[] = (typeName?.names ?? []).map((n: Node) => n.String?.sval)
  if (names.length === 0 || names.length > 2 || names.some((n) => typeof n !== 'string'))
    return undefined
  const dims = Math.min(1, typeName.arrayBounds?.length ?? 0)
  const defined = ctx.userDefinitions
  // the type `pg_catalog` has an array type `_name` of, which it has for each type it lists
  const elementOf = (name: string): string | undefined => {
    const element = name.slice(1)
    return name.startsWith('_') &&
      defined?.catalogTypes.includes(name) &&
      (BUILTIN_TYPES.has(element) || defined.catalogTypes.includes(element))
      ? element
      : undefined
  }
  const userType = (schema: string, name: string, listed = false): TargetType | undefined => {
    if (dims > 0) return { schema, name, dims }
    const key = typeKey({ schema, name, dims })
    const element = ctx.arrays.get(key)
    if (element !== undefined) return element
    // a `_name` the catalog links to no element is a type of its own only where it lists the name (a schema's list of
    // its types does): else it may be the array of an element the catalog does not tell the array of (a domain outside
    // the covered schemas), which no cast to it shows to differ from the element's own array
    return name.startsWith('_') && !listed && !ctx.listed?.has(key)
      ? undefined
      : { schema, name, dims }
  }
  if (names.length === 2) {
    const [schema, name] = names as [string, string]
    if (schema !== 'pg_catalog' || !name.startsWith('_')) return userType(schema, name)
    const element = elementOf(name)
    return element === undefined || dims > 0 ? undefined : { schema, name: element, dims: 1 }
  }
  const name = names[0] as string
  if (defined?.types === null) return undefined
  // `pg_catalog` owns its names, the ones the tracer does not read among them: the search for one ends there, after the
  // schemas the path lists before it
  const owned = BUILTIN_TYPES.has(name) || (defined?.catalogTypes.includes(name) ?? false)
  const path = [...(defined?.types ?? []), ...(owned ? [] : (defined?.typesAfter ?? []))]
  for (const searched of path) {
    if (searched.names.includes(name)) return userType(searched.schema, name, true)
    if (!searched.complete) return undefined
  }
  if (BUILTIN_TYPES.has(name)) return { schema: 'pg_catalog', name, dims }
  const element = elementOf(name)
  return element !== undefined && BUILTIN_TYPES.has(element) && dims === 0
    ? { schema: 'pg_catalog', name: element, dims: 1 }
    : undefined
}

/** The type of a cast target when it is a `pg_catalog` type, as the planner spells it: `int4`, `int4[]`. */
function castTarget(typeName: Node, ctx: Ctx): string | undefined {
  const target = targetType(typeName, ctx)
  return target?.schema === 'pg_catalog' && BUILTIN_TYPES.has(target.name)
    ? target.name + '[]'.repeat(target.dims)
    : undefined
}

/**
 * The exact type a cast converts to (`exactOf`), `undefined` when the target does not say which type it is or its
 * modifier is not a list of whole numbers. PostgreSQL drops a cast of a value to the type and modifier it has
 * (`coerce_type_typmod`) and keeps every other one, a bare name over a typed operand (`price::numeric` over
 * `numeric(10,2)`) included, so equal exact types are the identity.
 */
function castExact(typeName: Node, ctx: Ctx): ExactType | undefined {
  const target = targetType(typeName, ctx)
  if (target === undefined) return undefined
  const modifiers: string[] = []
  for (const modifier of (typeName.typmods ?? []) as Node[]) {
    const value = modifier.A_Const ? integerValue(modifier.A_Const) : undefined
    if (value === undefined) return undefined
    modifiers.push(value.toString())
  }
  const modifier = modifierOf(target.name, modifiers)
  return modifier === undefined ? undefined : { ...target, modifier }
}

/**
 * An integer as the PostgreSQL lexer spells it: decimal digits, or a `0x`, `0o` or `0b` prefix and digits of that base,
 * with single underscores between digits (and after the prefix). A sign is no part of it.
 */
const INTEGER_SPELLING = /^(?:0x(?:_?[0-9a-f])+|0o(?:_?[0-7])+|0b(?:_?[01])+|\d+(?:_\d+)*)$/i
/** A number with a fraction or an exponent, whose digits may carry underscores */
const DECIMAL_SPELLING =
  /^(?:\d+(?:_\d+)*\.?(?:\d+(?:_\d+)*)?|\.\d+(?:_\d+)*)(?:e[+-]?\d+(?:_\d+)*)?$/i

/** The value of a whole-number literal, however it is spelled (`ival`, or an `fval` of `INTEGER_SPELLING`) */
function integerValue(constant: Node): bigint | undefined {
  if (constant.ival !== undefined) return BigInt(constant.ival.ival ?? 0)
  if (constant.fval === undefined) return undefined
  const text: string = constant.fval.fval
  const negative = text.startsWith('-')
  const digits = negative ? text.slice(1) : text
  if (!INTEGER_SPELLING.test(digits)) return undefined
  // BigInt reads the prefixes, not the underscores
  const magnitude = BigInt(digits.replaceAll('_', ''))
  return negative ? -magnitude : magnitude
}

/**
 * The type of a literal that is not a string: PostgreSQL types it `int4`, `int8`, `numeric`, `bool` or `bit`. A number
 * the lexer cannot read as an `int4` (`ival`) is an `fval`, which keeps the token as written: a whole number
 * (`INTEGER_SPELLING`, with the sign of a negative one in front) is the narrowest of `int4` (the minimum of `int4`
 * arrives this way), `int8` and `numeric` that holds it, one with a fraction or an exponent is `numeric`. A token of
 * no spelling the tracer knows has no type.
 */
function literalType(constant: Node): string | undefined {
  const value = integerValue(constant)
  if (value !== undefined) {
    return value >= -(2n ** 31n) && value < 2n ** 31n
      ? 'int4'
      : value >= -(2n ** 63n) && value < 2n ** 63n
        ? 'int8'
        : 'numeric'
  }
  if (constant.fval !== undefined) {
    const text: string = constant.fval.fval
    return DECIMAL_SPELLING.test(text.startsWith('-') ? text.slice(1) : text)
      ? 'numeric'
      : undefined
  }
  if (constant.boolval !== undefined) return 'bool'
  if (constant.bsval !== undefined) return 'bit'
  return constant.sval !== undefined ? UNKNOWN : undefined
}

function strings(nodes: Node[] | undefined): string[] {
  return (nodes ?? []).map((n) => n.String?.sval ?? '')
}

function sameSource(a?: ColumnSource, b?: ColumnSource): ColumnSource | undefined {
  return a && b && a.schema === b.schema && a.relation === b.relation && a.column === b.column
    ? a
    : undefined
}

/** What lets a proof that an outer join matched recover the column `c` (`Col.guarded`, `joinNull`, `own`, `impliesMatch`) */
const joinRecovery = (c: Col): Pick<Col, 'guarded' | 'joinNull' | 'own' | 'impliesMatch'> => ({
  ...(c.guarded ? { guarded: c.guarded } : {}),
  ...(c.joinNull ? { joinNull: c.joinNull } : {}),
  ...(c.own ? { own: c.own } : {}),
  ...(c.impliesMatch ? { impliesMatch: c.impliesMatch } : {}),
})

/**
 * What a proof that an outer join matched recovers of the column `c` of a SELECT with the grouping sets `sets`, if any: all
 * of it for a column every set keeps, and for one a set leaves out no more than the proof its own value gives, as the
 * NULL of that set was made by the query, not by the join (`impliesMatch`)
 */
function recovery(
  c: Col,
  sets: Grouping['sets']
): Pick<Col, 'guarded' | 'joinNull' | 'own' | 'impliesMatch'> {
  const kept =
    sets === undefined ||
    (c.id !== undefined && groupingMatch(sets, columnGroupingKey(c.id), true).kept)
  return kept ? joinRecovery(c) : impliesMatch(c)
}

/** The outer joins a non-null value of the column `c` says matched (`Col.impliesMatch`), where no match recovers it */
function impliesMatch(c: Col): Pick<Col, 'impliesMatch'> {
  const matched = [...(c.guarded ?? []), ...(c.joinNull ?? []), ...(c.impliesMatch ?? [])]
  return matched.length ? { impliesMatch: matched } : {}
}

/** `scope` as the nullable side of the outer join `join`: its columns can be NULL-extended */
function nullify(scope: Scope, reason: string, join: number): Scope {
  // the join's NULL is no CASE's: a column that had only a CASE's has another now, and where no row matches every column
  // of the entry is NULL, whatever set of a grouping it was in. The column's own NULL stays apart from the join's (`own`),
  // for a proof that the join matched takes the join's alone and leaves the column what it was
  const mark = ({ conditional, omitted, ...c }: Col): Col =>
    c.guarded
      ? { ...c, guarded: [...c.guarded, join] }
      : c.nullable
        ? c.queryNull === undefined
          ? { ...c, queryNull: reason, joinNull: [join] }
          : c.joinNull
            ? { ...c, joinNull: [...c.joinNull, join] }
            : {
                ...c,
                joinNull: [join],
                own: {
                  queryNull: c.queryNull,
                  ...(conditional ? { conditional } : {}),
                  ...(omitted ? { omitted } : {}),
                },
              }
        : { ...c, nullable: true, reason, queryNull: reason, guarded: [join] }
  return {
    rels: scope.rels.map((r) => ({ ...r, cols: r.cols && r.cols.map(mark) })),
    visible: scope.visible.map(mark),
    open: scope.open,
  }
}

/**
 * `scope` as the rows `facts` hold in see it (a WHERE, an inner join's ON, a CASE result, the right operand of AND or
 * OR): a column of `facts.ids` is non-null, and so is a column whose every outer join matched (`Col.guarded`), whatever
 * else it carries.
 */
function assume(scope: Scope, facts: Facts): Scope {
  if (facts.ids.size === 0 && facts.joins.size === 0) return scope
  const known = (c: Col): boolean =>
    c.nullable &&
    ((c.id !== undefined && facts.ids.has(c.id)) ||
      (c.guarded !== undefined && c.guarded.every((j) => facts.joins.has(j))))
  // A column of some grouping sets that the rows hold non-null has no row in the sets that leave it out: they are no sets
  // of the rows that remain, for the other columns of that SELECT's sets too.
  const gone = new Map<number, bigint>()
  for (const c of [...scope.visible, ...scope.rels.flatMap((r) => r.cols ?? [])]) {
    if (c.omitted && known(c)) {
      gone.set(c.omitted.select, (gone.get(c.omitted.select) ?? 0n) | c.omitted.sets)
    }
  }
  // the column, with the sets that are gone no longer its sets
  const shrink = (c: Col): Col => {
    const sets = c.omitted && gone.get(c.omitted.select)
    if (!c.omitted || !sets) return c
    // a set outside both what the column omits and what it keeps NULL in has a value there: the sets that are gone have
    // no NULL of it
    const everything = (1n << BigInt(c.omitted.count)) - 1n
    const { kept } = c.omitted
    const omitted: Omitted = {
      ...c.omitted,
      sets: c.omitted.sets & ~sets,
      kept: kept.queryNull
        ? { ...kept, in: (kept.in ?? everything & ~c.omitted.sets) & ~sets }
        : kept,
    }
    if (omitted.sets) return { ...c, omitted }
    // no set is left that leaves it out: the NULLs it has from below the grouping are what the query makes of it
    const { queryNull: _queryNull, conditional: _conditional, ...rest } = c
    return {
      ...rest,
      omitted,
      ...(kept.queryNull ? { queryNull: kept.queryNull } : {}),
      ...(kept.queryNull && kept.conditional ? { conditional: true as const } : {}),
    }
  }
  const prove = (c: Col): Col => {
    if (!c.nullable) return c
    if (!known(c)) {
      // the data's own NULLs stay, the outer joins' do not
      if (c.joinNull === undefined || !c.joinNull.every((j) => facts.joins.has(j))) {
        return shrink(c)
      }
      const { joinNull: _joinNull, queryNull: _queryNull, omitted: _omitted, own, ...rest } = c
      return own ? { ...rest, ...own } : rest
    }
    const {
      reason: _reason,
      guarded: _guarded,
      joinNull: _joinNull,
      own: _own,
      queryNull: _queryNull,
      conditional: _conditional,
      alwaysNull: _alwaysNull,
      omitted: _omitted,
      ...rest
    } = c
    return { ...rest, nullable: false }
  }
  return {
    rels: scope.rels.map((r) => ({ ...r, cols: r.cols && r.cols.map(prove) })),
    visible: scope.visible.map(prove),
    open: scope.open,
  }
}

function concat(a: Scope, b: Scope): Scope {
  return {
    rels: [...a.rels, ...b.rels],
    visible: [...a.visible, ...b.visible],
    open: a.open || b.open,
  }
}

function rename(cols: Col[], names: string[]): Col[] {
  return cols.map((c, i) => (i < names.length && names[i] ? { ...c, name: names[i] } : c))
}

/** libpg_query / PostgreSQL's FigureColname, for the names an enclosing query can refer to. */
function figureColname(node: Node): string {
  const kind = Object.keys(node ?? {})[0]
  const n = node?.[kind]
  switch (kind) {
    case 'ColumnRef': {
      const last = n.fields?.[n.fields.length - 1]
      return last?.String?.sval ?? '?column?'
    }
    case 'FuncCall': {
      const names = strings(n.funcname)
      return names[names.length - 1] || '?column?'
    }
    case 'TypeCast': {
      const inner = figureColname(n.arg)
      if (inner !== '?column?') return inner
      const names = strings(n.typeName?.names)
      return names[names.length - 1] || '?column?'
    }
    case 'CoalesceExpr':
      return 'coalesce'
    case 'CaseExpr':
      return 'case'
    case 'MinMaxExpr':
      return n.op === 'IS_LEAST' ? 'least' : 'greatest'
    case 'NullIfExpr':
      return 'nullif'
    case 'RowExpr':
      return 'row'
    case 'A_ArrayExpr':
      return 'array'
    case 'SubLink': {
      const sub = n.subselect?.SelectStmt
      const first = sub?.targetList?.[0]?.ResTarget
      if (n.subLinkType === 'EXISTS_SUBLINK') return 'exists'
      if (n.subLinkType === 'ARRAY_SUBLINK') return 'array'
      return first ? first.name || figureColname(first.val) : '?column?'
    }
    default:
      return '?column?'
  }
}

export interface CatalogIndex {
  lookup(schema: string, name: string): CatalogRelation | undefined
  searchPath: string[]
  aggregateOverloads: AggregateOverloads | undefined
  /**
   * The domains the catalog lists (those of the covered schemas and the reachable ones outside them) by `typeKey`, with
   * the type each is over: `null` where that type is not one the tracer reads
   */
  domains: ReadonlyMap<string, ExactType | null>
  /**
   * The types the catalog lists at all, by `typeKey` of the type itself (no array): one it does not list may be a domain
   * the catalog does not tell of. `undefined`: the catalog does not say, and every type is taken to be listed.
   */
  listed: ReadonlySet<string> | undefined
  /** The casts that are a function with a user type on a side, by `castKey` */
  functionCasts: ReadonlySet<string>
  /** The array type of each user type the catalog links to its element, by `typeKey` of the array type: the element's array */
  arrays: ReadonlyMap<string, ExactType>
}

const indexCache = new WeakMap<TraceCatalog, CatalogIndex>()

export function indexCatalog(catalog: TraceCatalog): CatalogIndex {
  let index = indexCache.get(catalog)
  if (!index) {
    const map = new Map<string, CatalogRelation>()
    for (const relation of catalog.relations)
      map.set(`${relation.schema}\u0000${relation.name}`, relation)
    index = {
      lookup: (schema, name) => map.get(`${schema}\u0000${name}`),
      searchPath: catalog.searchPath ?? ['public'],
      aggregateOverloads: catalog.aggregateOverloads,
      domains: new Map(
        (catalog.aggregateOverloads?.domains ?? []).map((d) => [
          typeKey({ schema: d.schema, name: d.name, dims: 0 }),
          exactOf(d.base) ?? null,
        ])
      ),
      listed:
        catalog.listedTypes &&
        new Set(
          catalog.listedTypes.map((t) => typeKey({ schema: t.schema, name: t.name, dims: 0 }))
        ),
      functionCasts: new Set(
        (catalog.functionCasts ?? []).flatMap((c): string[] => {
          const [source, target] = [exactOf(c.source), exactOf(c.target)]
          return source === undefined || target === undefined ? [] : [castKey(source, target)]
        })
      ),
      arrays: new Map(
        (catalog.arrayTypes ?? []).flatMap((a): [string, ExactType][] => {
          const element = exactOf(a.element)
          return element === undefined || element.dims !== 0
            ? []
            : [[typeKey({ schema: a.schema, name: a.name, dims: 0 }), { ...element, dims: 1 }]]
        })
      ),
    }
    indexCache.set(catalog, index)
  }
  return index
}

/**
 * The type a domain is over, down to one that is none (`CatalogIndex.domains`): the type itself for a `pg_catalog` one,
 * which is never a domain. `undefined` where the tracer cannot tell: the chain ends in a type it cannot read, or in one
 * that no list of the catalog has (`CatalogIndex.listed`), which may be a domain.
 */
function baseType(index: CatalogIndex, type: ExactType): ExactType | undefined {
  for (let depth = 0; depth < 8; depth++) {
    if (type.schema === 'pg_catalog') return type
    const base = index.domains.get(typeKey(type))
    if (base === null) return undefined
    if (base === undefined) {
      return index.listed === undefined || index.listed.has(typeKey({ ...type, dims: 0 }))
        ? type
        : undefined
    }
    type = base
  }
  return undefined
}

class Run {
  /** Traced views, shared by every reference within one `trace` call. */
  private readonly views = new Map<string, Promise<Col[]>>()
  private columnIds = 0
  private joinIds = 0
  private selectIds = 0
  /** What each SELECT (or VALUES) the run read guarantees about its rows; see `rowGuarantee` */
  private readonly guarantees = new WeakMap<Node, string>()

  constructor(
    private readonly parse: ParseSql,
    readonly catalog: CatalogIndex
  ) {}

  async statement(sql: string, ctx: Ctx): Promise<Col[]> {
    return (await this.body(sql, ctx)).cols
  }

  /** The SELECT of a single-statement query and its columns */
  async body(sql: string, ctx: Ctx): Promise<{ select: Node; cols: Col[] }> {
    const parsed = await this.parse(sql)
    if ('error' in parsed) throw new Unsupported(`could not parse the SQL: ${parsed.error}`)
    if (parsed.stmts.length !== 1) {
      throw new Unsupported(`expected a single statement, found ${parsed.stmts.length}`)
    }
    const select = parsed.stmts[0]?.SelectStmt
    if (!select) throw new Unsupported('the statement is not a SELECT')
    return { select, cols: await this.select(select, ctx) }
  }

  /**
   * Why the query returns at least one row whatever the data (`undefined` when it can return none): the guarantee a
   * scalar function result needs, since a function that returns no row yields NULL.
   */
  rowGuarantee(select: Node): string | undefined {
    return this.guarantees.get(select)
  }

  // ---- query context --------------------------------------------------------------------------------------------

  /**
   * The columns of a SELECT. `arm` is for one that is an arm of a set operation: PostgreSQL leaves the type of its
   * untyped literal or NULL undecided there (`unknown`), until the set operation gives its columns their common type.
   */
  private async select(stmt: Node, ctx: Ctx, arm = false): Promise<Col[]> {
    const inner = stmt.withClause ? { ...ctx, ctes: this.withClause(stmt.withClause, ctx) } : ctx
    const op: string = stmt.op ?? 'SETOP_NONE'
    if (op !== 'SETOP_NONE') {
      const left = await this.select(stmt.larg, inner, true)
      const right = await this.select(stmt.rarg, inner, true)
      return this.setOperation(op, left, right)
    }
    if (stmt.valuesLists?.length) {
      if (!stmt.limitCount && !stmt.limitOffset)
        this.guarantees.set(stmt, 'VALUES lists at least one row')
      return this.values(stmt, inner)
    }
    return this.simple(stmt, inner, arm)
  }

  /**
   * Whether a NULL of the arm `arm` of a set operation is a NULL of the type the arms are coerced to, with `other` the
   * arm it meets. The common type is one of theirs, so the NULL is kept where the arm has it as it is (an untyped NULL
   * or literal takes the type of the other), or where its conversion to the type of the other keeps NULL
   * (`preservesNull`).
   */
  private reachesCommon(arm: Col, other: Col): boolean {
    const untyped = (c: Col): boolean => c.type === UNKNOWN && c.exact === undefined
    if (untyped(arm) || untyped(other)) return true
    const exactOf = (c: Col): ExactType | undefined => c.exact ?? exactOfType(c.type).exact
    const [from, to] = [exactOf(arm), exactOf(other)]
    if (from !== undefined && to !== undefined && typeKey(from) === typeKey(to)) return true
    return this.preservesNull(arm, to, undefined)
  }

  /**
   * `arm`, an arm of a set operation, as the column of the operation has it: with what it says of its NULLs where it
   * reaches the common type (`reachesCommon`), without it where a conversion may map its NULL to a value, which is no
   * NULL of the column and nor is the NULL of the join that a proof of a match recovers. What a grouping set leaves out
   * (`Col.omitted`) is the column's in no operation: it is a fact about the rows of those sets, which a set operation
   * may drop or repeat, and the sets are those of one SELECT. The column's own id is the range table entry's.
   */
  private reached(arm: Col, other: Col): Col {
    const { omitted: _omitted, id: _id, ...col } = arm
    if (!this.reachesCommon(arm, other)) {
      const {
        queryNull: _queryNull,
        conditional: _conditional,
        alwaysNull: _alwaysNull,
        guarded: _guarded,
        joinNull: _joinNull,
        own: _own,
        impliesMatch: _impliesMatch,
        source: _source,
        via: _via,
        ...converted
      } = col
      return converted
    }
    if (!col.own) return col
    const { omitted: _inOwn, ...own } = col.own
    return { ...col, own }
  }

  /**
   * The columns of a set operation, one way for every operation: an arm says what it does of its NULLs as it reaches the
   * common type (`reached`). UNION: every arm must prove it. INTERSECT: any arm may. EXCEPT: the left arm decides, and
   * the rows are some of its.
   */
  private setOperation(op: string, left: Col[], right: Col[]): Col[] {
    if (left.length !== right.length) {
      throw new Unsupported('the arms of a set operation have different column counts')
    }
    return left.map((arm, i): Col => {
      const other = right[i]!
      // the arms are coerced to one type, which is only known when both arms agree on it (an untyped literal or NULL
      // takes the type of the other, and is `text` where neither has one), and to one modifier, which is the arms' when
      // they agree on it
      const type = joinTypes(arm.type, other.type)
      const typed = {
        ...(type === undefined ? {} : { type: settle(type) }),
        ...(sameExact(arm.exact, other.exact) ? { exact: arm.exact } : {}),
      }
      const [l, r] = [this.reached(arm, other), this.reached(other, arm)]
      const source = sameSource(l.source, r.source)
      const via = sameSource(l.via, r.via)
      switch (op) {
        case 'SETOP_UNION': {
          const isNullable = arm.nullable || other.nullable
          const reason = (arm.nullable ? arm.reason : other.reason) ?? 'nullable in a UNION arm'
          const own = l.queryNull ?? r.queryNull
          // the NULLs the query makes are a CASE's condition's where the arms that make any have them so
          const conditional = (!l.queryNull || l.conditional) && (!r.queryNull || r.conditional)
          return {
            name: arm.name,
            nullable: isNullable,
            ...(isNullable ? { reason } : {}),
            ...(own ? { queryNull: own } : {}),
            ...(own && conditional ? { conditional: true as const } : {}),
            ...(l.alwaysNull && r.alwaysNull ? { alwaysNull: true as const } : {}),
            ...(source ? { source } : {}),
            ...(via ? { via } : {}),
            ...typed,
          }
        }
        case 'SETOP_INTERSECT': {
          const isNullable = arm.nullable && other.nullable
          // a column that one arm has NULL in every row is NULL in every row that survives, whatever the other arm says
          // of it: that outranks a NULL that is only a CASE's
          const lSure = l.alwaysNull === true
          const sure = isNullable && (lSure || r.alwaysNull === true)
          // else a row is NULL only where both arms have it, and the NULLs of the rows are among those of each arm, so
          // those of either arm being a condition's are enough
          const own = sure ? (lSure ? l.queryNull : r.queryNull) : l.queryNull && r.queryNull
          return {
            name: arm.name,
            nullable: isNullable,
            ...(isNullable ? { reason: arm.reason ?? 'nullable in every INTERSECT arm' } : {}),
            ...(own ? { queryNull: own } : {}),
            ...(own && !sure && (l.conditional || r.conditional)
              ? { conditional: true as const }
              : {}),
            ...(sure ? { alwaysNull: true as const } : {}),
            ...(source ? { source } : {}),
            ...(via ? { via } : {}),
            ...typed,
          }
        }
        default: {
          // a NULL the query makes is one of the rows of the left arm, which the right arm removes where it has the row
          // too: a NULL in the right arm's column can be that row's, so only a column that cannot be NULL leaves it
          const { type: _type, exact: _exact, queryNull, conditional, ...column } = l
          return {
            ...column,
            ...(queryNull && !other.nullable ? { queryNull } : {}),
            ...(queryNull && !other.nullable && conditional ? { conditional } : {}),
            ...typed,
          }
        }
      }
    })
  }

  private async values(stmt: Node, ctx: Ctx): Promise<Col[]> {
    const rows: Node[][] = stmt.valuesLists.map((list: Node) => list.List?.items ?? [])
    const width = rows[0].length
    if (rows.some((row) => row.length !== width))
      throw new Unsupported('VALUES rows differ in width')
    const cols: Col[] = []
    for (let i = 0; i < width; i++) {
      const verdicts: Verdict[] = []
      for (const row of rows) verdicts.push(await this.expr(row[i], EMPTY, ctx, NO_GROUPING))
      const bad = verdicts.find((v) => v.nullable)
      const own = verdicts.find((v) => v.queryNull)?.queryNull
      // the rows are coerced to one type and modifier (`commonExact`)
      const { type, ...common } = commonTyped(this.catalog, verdicts)
      const typed = { ...(type === undefined ? {} : { type: settle(type) }), ...common }
      cols.push({
        name: `column${i + 1}`,
        nullable: !!bad,
        ...(bad ? { reason: bad.reason } : {}),
        ...(own ? { queryNull: own } : {}),
        ...(own && verdicts.every((v) => !v.queryNull || v.conditional)
          ? { conditional: true as const }
          : {}),
        ...(verdicts.every((v) => v.alwaysNull) ? { alwaysNull: true as const } : {}),
        ...typed,
      })
    }
    return cols
  }

  private async simple(stmt: Node, ctx: Ctx, arm: boolean): Promise<Col[]> {
    let scope = EMPTY
    for (const item of stmt.fromClause ?? [])
      scope = concat(scope, await this.fromItem(item, ctx, scope))

    const guarantee = await this.simpleRowGuarantee(stmt, scope, ctx)
    if (guarantee) this.guarantees.set(stmt, guarantee)

    // A WHERE whose conjuncts reject the NULLs of a column proves it non-null in the rows that remain, and says the
    // outer joins that column guards matched
    if (stmt.whereClause && !ctx.predicatesUnenforced)
      scope = assume(scope, await this.nonNullWhenTrue(stmt.whereClause, scope, ctx))

    // Only grouping sets change what a bare grouped column can be. Plain GROUP BY, DISTINCT, HAVING, ORDER BY and
    // LIMIT never turn a column's NULLs into non-NULLs or the reverse.
    const groupClause: Node[] = stmt.groupClause ?? []
    // the columns this SELECT makes of its sets are the columns of one SELECT (`Col.omitted`)
    const select = ++this.selectIds
    const sets = groupClause.some((n: Node) => n.GroupingSet)
      ? await this.groupingSets(stmt, scope, ctx, select)
      : undefined
    const grouping: Grouping = { sets, nonEmpty: !sets && groupClause.some(mentionsColumn) }
    const out: Col[] = []
    for (const target of stmt.targetList ?? []) {
      const rt = target.ResTarget
      const fields: Node[] | undefined = rt.val?.ColumnRef?.fields
      if (fields && fields[fields.length - 1]?.A_Star) {
        for (const c of this.star(fields, scope)) {
          out.push(grouping.sets ? starColumn(c, grouping.sets, select) : c)
        }
        continue
      }
      // the sets are those of this SELECT: to the query around it a NULL some set makes is the query's own, and no CASE's
      const {
        groupNull,
        conditional,
        omitted: inner,
        ...verdict
      } = await this.expr(rt.val, scope, ctx, grouping)
      const omitted =
        groupNull && sets
          ? omission(select, sets.count, groupNull, verdict.queryNull, conditional)
          : inner
      // a column named as it is, as `*` gives it, keeps what lets a proof that an outer join matched recover it, and a
      // column a set leaves out the proof its value gives
      const named = rt.val?.ColumnRef ? this.findColumn(scope, strings(fields)) : undefined
      out.push({
        name: rt.name || figureColname(rt.val),
        ...verdict,
        ...(typeof named === 'object' ? recovery(named, sets) : {}),
        ...(conditional && !groupNull ? { conditional } : {}),
        ...(verdict.queryNull === undefined && groupNull ? { queryNull: GROUPING_REASON } : {}),
        // the sets' NULL is in their rows only, which what cannot read the sets (`omitted`) must not take for the rows of
        // any other NULL: it is a conditional one, unless every set leaves the column out
        ...(groupNull && sets && groupNull !== everySet(grouping)
          ? { conditional: true as const }
          : {}),
        ...(omitted ? { omitted } : {}),
        ...(verdict.type === undefined ? {} : { type: arm ? verdict.type : settle(verdict.type) }),
      })
    }
    return out
  }

  /**
   * Whether a plain SELECT returns a row for any data: nothing removes or multiplies rows, and either it has no FROM
   * and no WHERE (one row), or it is an ungrouped aggregate query (an aggregate in the target list, no GROUP BY, no
   * HAVING: one row even over an empty input). A set operation, LIMIT, OFFSET or a function call that is no builtin
   * aggregate in the target list (which can be set-returning, or a window function) gives no guarantee.
   */
  private async simpleRowGuarantee(
    stmt: Node,
    scope: Scope,
    ctx: Ctx
  ): Promise<string | undefined> {
    if (stmt.groupClause?.length || stmt.havingClause || stmt.limitCount || stmt.limitOffset)
      return undefined
    const found = { aggregates: 0, other: false }
    for (const target of stmt.targetList ?? []) {
      await this.scanForAggregates(target.ResTarget?.val, scope, ctx, found)
    }
    if (found.other) return undefined
    if (!stmt.fromClause?.length) {
      return stmt.whereClause ? undefined : 'a query without FROM or WHERE returns exactly one row'
    }
    return found.aggregates > 0
      ? 'an ungrouped aggregate query returns exactly one row, even over no input'
      : undefined
  }

  /**
   * Counts the builtin aggregates of a target expression and notes any other function call, which could be set
   * returning. A subquery is its own query level: only its test expression belongs to this one. The arguments of an
   * aggregate cannot call a set-returning function.
   */
  private async scanForAggregates(
    node: Node,
    scope: Scope,
    ctx: Ctx,
    found: { aggregates: number; other: boolean }
  ): Promise<void> {
    if (node === null || typeof node !== 'object' || found.other) return
    if (Array.isArray(node)) {
      for (const item of node) await this.scanForAggregates(item, scope, ctx, found)
      return
    }
    if ('SubLink' in node) {
      return this.scanForAggregates(node.SubLink.testexpr, scope, ctx, found)
    }
    if ('FuncCall' in node) {
      if (await this.isBuiltinAggregate(node.FuncCall, scope, ctx)) found.aggregates++
      else found.other = true
      return
    }
    for (const value of Object.values(node)) await this.scanForAggregates(value, scope, ctx, found)
  }

  /** Whether `call` is `count` or one of `TRUSTED_AGGREGATES` and no function of the search path may stand in for it */
  private async isBuiltinAggregate(call: Node, scope: Scope, ctx: Ctx): Promise<boolean> {
    const names = strings(call.funcname)
    const name = names[names.length - 1]
    if (call.over || !(names.length === 1 || (names.length === 2 && names[0] === 'pg_catalog')))
      return false
    if (name === 'count') {
      const overloads = names.length === 1 ? this.catalog.aggregateOverloads : undefined
      return !(overloads && (await this.countOverloaded(call, overloads, scope, ctx)))
    }
    return TRUSTED_AGGREGATES.includes(name) && !mayBeShadowed(ctx, 'functions', names, name)
  }

  /**
   * The output columns of `stmt` as GROUP BY counts them (an ordinal is a position here), a `*` expanded to its columns
   * as it is in the result
   */
  private outputItems(stmt: Node, scope: Scope): OutputItem[] {
    return ((stmt.targetList ?? []) as Node[]).flatMap((t): OutputItem[] => {
      const val: Node | undefined = t.ResTarget?.val
      const fields: Node[] | undefined = val?.ColumnRef?.fields
      if (fields && fields[fields.length - 1]?.A_Star) {
        return this.star(fields, scope).map((c) => ({
          name: c.name,
          ...(c.id === undefined ? {} : { column: c.id }),
        }))
      }
      return [{ name: t.ResTarget?.name || (val ? figureColname(val) : ''), node: val }]
    })
  }

  private star(fields: Node[], scope: Scope): Col[] {
    if (fields.length === 1) {
      if (scope.open) throw new Unsupported('cannot expand * over a relation with unknown columns')
      return scope.visible
    }
    const names = strings(fields.slice(0, -1))
    const rel = this.findRel(scope, names)
    if (!rel?.cols) throw new Unsupported(`cannot expand ${names.join('.')}.*`)
    return rel.cols
  }

  // ---- FROM -----------------------------------------------------------------------------------------------------

  private async fromItem(node: Node, ctx: Ctx, acc: Scope): Promise<Scope> {
    if (node.RangeVar) return this.rangeVar(node.RangeVar, ctx)
    if (node.RangeTableSample)
      return this.fromItem({ RangeVar: node.RangeTableSample.relation?.RangeVar }, ctx, acc)
    if (node.JoinExpr) return this.joinExpr(node.JoinExpr, ctx, acc)
    if (node.RangeSubselect) {
      const rs = node.RangeSubselect
      const alias: string = rs.alias?.aliasname ?? ''
      const sub = rs.subquery?.SelectStmt
      if (!sub) return this.single(alias, null)
      const subCtx = rs.lateral ? { ...ctx, outer: [acc, ...ctx.outer] } : ctx
      const cols = await this.select(sub, subCtx)
      return this.single(alias, rename(cols, strings(rs.alias?.colnames)))
    }
    if (node.RangeFunction) {
      const rf = node.RangeFunction
      const first = rf.functions?.[0]?.List?.items?.[0]?.FuncCall
      const alias: string = rf.alias?.aliasname ?? strings(first?.funcname).pop() ?? ''
      const names = strings(rf.alias?.colnames)
      const defined = (rf.coldeflist ?? []).map((n: Node) => n.ColumnDef?.colname ?? '')
      const columns = names.length ? names : defined
      // Lateral and set-returning functions: whatever they return is nullable.
      return this.single(
        alias,
        columns.length
          ? columns.map((name: string) => ({
              name,
              nullable: true,
              reason: 'column of a function in FROM',
            }))
          : null
      )
    }
    return this.single(node[Object.keys(node)[0]]?.alias?.aliasname ?? '', null)
  }

  private single(alias: string, cols: Col[] | null, schema?: string, plain?: boolean): Scope {
    // the outer joins inside the entry are renumbered: they match per row of this entry alone, so a column of another
    // use of the same CTE or view must not recover through them
    const joins = new Map<number, number>()
    const renumber = (j: number): number => {
      let fresh = joins.get(j)
      if (fresh === undefined) joins.set(j, (fresh = ++this.joinIds))
      return fresh
    }
    // the columns of one SELECT's grouping sets stay the columns of one SELECT in this entry, and of no other use of it
    const selects = new Map<number, number>()
    const reselect = (o: Omitted): Omitted => {
      let fresh = selects.get(o.select)
      if (fresh === undefined) selects.set(o.select, (fresh = ++this.selectIds))
      return { ...o, select: fresh }
    }
    const stamped =
      cols &&
      cols.map((c) => ({
        ...c,
        id: ++this.columnIds,
        ...(c.omitted ? { omitted: reselect(c.omitted) } : {}),
        ...(c.own?.omitted ? { own: { ...c.own, omitted: reselect(c.own.omitted) } } : {}),
        ...(c.guarded ? { guarded: c.guarded.map(renumber) } : {}),
        ...(c.joinNull ? { joinNull: c.joinNull.map(renumber) } : {}),
        ...(c.impliesMatch ? { impliesMatch: c.impliesMatch.map(renumber) } : {}),
      }))
    return {
      rels: [{ alias, schema, plain, cols: stamped }],
      visible: stamped ?? [],
      open: cols === null,
    }
  }

  private async rangeVar(rv: Node, ctx: Ctx): Promise<Scope> {
    const relname: string = rv.relname
    const alias: string | undefined = rv.alias?.aliasname || undefined
    const schemaName: string | undefined = rv.schemaname || undefined
    const colAliases = strings(rv.alias?.colnames)

    let cols: Col[] | null = null
    let schema = schemaName
    let plain = false
    const cte = schemaName ? undefined : ctx.ctes.get(relname)
    if (cte) {
      cols = await this.cte(cte).catch((e) => {
        if (e instanceof Unsupported) return null
        throw e
      })
    } else {
      const found = this.findRelation(schemaName, relname)
      if (found) {
        schema = found.schema
        plain = found.kind === 'table'
        cols = await this.relationCols(found, ctx)
      }
    }
    return this.single(
      alias ?? relname,
      cols && rename(cols, colAliases),
      alias ? undefined : schema,
      plain
    )
  }

  private findRelation(schema: string | undefined, name: string): CatalogRelation | undefined {
    if (schema) return this.catalog.lookup(schema, name)
    for (const candidate of this.catalog.searchPath) {
      const found = this.catalog.lookup(candidate, name)
      if (found) return found
    }
    return undefined
  }

  private async relationCols(rel: CatalogRelation, ctx: Ctx): Promise<Col[]> {
    const key = relationKey(rel.schema, rel.name)
    const label = `${rel.schema}.${rel.name}`
    switch (rel.kind) {
      case 'table':
        return rel.columns.map((c) => ({
          name: c.name,
          nullable: !c.notNull,
          ...(c.notNull ? {} : { reason: 'nullable column' }),
          source: { schema: rel.schema, relation: rel.name, column: c.name },
          ...declared(c.type),
        }))
      case 'view': {
        if (ctx.viewStack.includes(key)) return this.opaque(rel, `view ${label} is part of a cycle`)
        // the columns of the view as the query reads them, each of them the view's column whatever its expression is
        const through = (cols: Col[]): Col[] =>
          cols.map((c) => ({
            ...c,
            via: { schema: rel.schema, relation: rel.name, column: c.name },
          }))
        const traced = Array.isArray(rel.traced) ? rel.traced : rel.traced?.columns
        if (traced && traced.length === rel.columns.length) {
          return through(
            rel.columns.map((c, i) => ({
              name: c.name,
              nullable: traced[i].nullable,
              ...(traced[i].nullable
                ? { reason: traced[i].reason ?? 'nullable in the traced view' }
                : {}),
              ...(traced[i].source ? { source: traced[i].source } : {}),
              ...(traced[i].nullable && traced[i].queryNull
                ? { queryNull: traced[i].queryNull }
                : {}),
              ...declared(c.type),
            }))
          )
        }
        if (rel.definition === undefined) return this.opaque(rel, `view ${label} has no definition`)
        let pending = this.views.get(key)
        if (!pending) {
          pending = this.traceView(rel, key, ctx)
          this.views.set(key, pending)
        }
        return through(await pending)
      }
      default:
        return this.opaque(rel, `${label} is not a table or view`)
    }
  }

  private opaque(rel: CatalogRelation, reason: string): Col[] {
    return rel.columns.map((c) => ({
      name: c.name,
      nullable: true,
      reason,
      ...declared(c.type),
    }))
  }

  private async traceView(rel: CatalogRelation, key: string, ctx: Ctx): Promise<Col[]> {
    try {
      const cols = await this.statement(rel.definition as string, {
        ctes: new Map(),
        outer: [],
        params: [],
        viewStack: [...ctx.viewStack, key],
        predicatesUnenforced: rel.predicatesUnenforced === true,
        arrays: ctx.arrays,
        listed: ctx.listed,
      })
      if (cols.length !== rel.columns.length) {
        throw new Unsupported(
          `the definition returns ${cols.length} columns, the catalog lists ${rel.columns.length}`
        )
      }
      // the catalog's declared type of the view column, modifier included, not the traced expression's
      return rel.columns.map((c, i) => withDeclared({ ...cols[i], name: c.name }, c.type))
    } catch (e) {
      if (e instanceof Unsupported)
        return this.opaque(rel, `view ${rel.schema}.${rel.name} could not be traced: ${e.message}`)
      throw e
    }
  }

  // ---- WITH -----------------------------------------------------------------------------------------------------

  private withClause(wc: Node, ctx: Ctx): Map<string, CteEntry> {
    const map = new Map(ctx.ctes)
    for (const node of wc.ctes ?? []) {
      const cte = node.CommonTableExpr
      map.set(cte.ctename, {
        name: cte.ctename,
        aliasNames: strings(cte.aliascolnames),
        query: cte.ctequery,
        recursive: !!wc.recursive,
        // A CTE sees the ones before it. Lookups of its own name are handled in `cte`.
        ctx: { ...ctx, ctes: new Map(map), outer: [] },
      })
    }
    return map
  }

  private cte(entry: CteEntry): Promise<Col[]> {
    entry.cols ??= this.traceCte(entry)
    return entry.cols
  }

  private async traceCte(entry: CteEntry): Promise<Col[]> {
    const query = entry.query?.SelectStmt
    if (!query) throw new Unsupported(`CTE ${entry.name} is not a SELECT`)
    let ctx = entry.ctx
    if (entry.recursive && query.larg) {
      // The self reference is nullable everywhere, so a UNION arm that reads it cannot prove anything about it.
      const seed = rename(await this.select(query.larg, ctx), entry.aliasNames)
      const placeholder: Col[] = seed.map((c) => ({
        name: c.name,
        nullable: true,
        reason: 'recursive CTE reference',
      }))
      const self: CteEntry = { ...entry, cols: Promise.resolve(placeholder) }
      ctx = { ...ctx, ctes: new Map(ctx.ctes).set(entry.name, self) }
    }
    return rename(await this.select(query, ctx), entry.aliasNames)
  }

  // ---- joins ----------------------------------------------------------------------------------------------------

  private async joinExpr(join: Node, ctx: Ctx, acc: Scope): Promise<Scope> {
    let left = await this.fromItem(join.larg, ctx, acc)
    let right = await this.fromItem(join.rarg, ctx, concat(acc, left))
    const type: string = join.jointype ?? 'JOIN_INNER'
    const matched = (preserved: Scope, nullable: Scope, item: Node): boolean =>
      this.alwaysMatches(join.quals, preserved, nullable, item, ctx)
    // one id per side, shared by all its columns: either its rows matched or the side is NULL-extended
    if (type === 'JOIN_FULL' || (type === 'JOIN_LEFT' && !matched(left, right, join.rarg)))
      right = nullify(right, `nullable side of a ${type.slice(5)} JOIN`, ++this.joinIds)
    if (type === 'JOIN_FULL' || (type === 'JOIN_RIGHT' && !matched(right, left, join.larg)))
      left = nullify(left, `nullable side of a ${type.slice(5)} JOIN`, ++this.joinIds)

    let using: string[] = strings(join.usingClause)
    if (join.isNatural) {
      if (left.open || right.open)
        throw new Unsupported('NATURAL JOIN over a relation with unknown columns')
      const rightNames = new Set(right.visible.map((c) => c.name))
      using = left.visible.map((c) => c.name).filter((n) => rightNames.has(n))
    }

    // USING / NATURAL merge each shared column into one: the left value, the right one for a RIGHT JOIN, and
    // COALESCE of both (never provably non-null here) for a FULL JOIN.
    const merged: Col[] = using.map((name) => {
      const l = left.visible.find((c) => c.name === name)
      const r = right.visible.find((c) => c.name === name)
      if (type === 'JOIN_FULL')
        return { name, nullable: true, reason: 'merged column of a FULL JOIN' }
      const kept = (type === 'JOIN_RIGHT' ? r : l) ?? {
        name,
        nullable: true,
        reason: 'unresolved USING column',
      }
      // both sides are coerced to one type and modifier, which is theirs only where they agree
      if (kept.exact === undefined || sameExact(l?.exact, r?.exact)) return kept
      const { exact: _exact, ...merged } = kept
      return merged
    })
    const usingSet = new Set(using)
    let result: Scope = {
      rels: [...left.rels, ...right.rels],
      visible: [
        ...merged,
        ...left.visible.filter((c) => !usingSet.has(c.name)),
        ...right.visible.filter((c) => !usingSet.has(c.name)),
      ],
      open: left.open || right.open,
    }
    // The surviving rows of an inner join satisfy its ON; an outer join's ON keeps the rows of its preserved side
    if (type === 'JOIN_INNER' && join.quals && !ctx.predicatesUnenforced) {
      result = assume(result, await this.nonNullWhenTrue(join.quals, result, ctx))
    }
    if (join.alias?.aliasname) {
      const cols = rename(result.visible, strings(join.alias.colnames))
      result = this.single(join.alias.aliasname, result.open ? null : cols)
    }
    return result
  }

  /**
   * Whether every row of `preserved` finds a row of `nullable` through `quals`, so that an outer join NULL-extends
   * nothing. The schema proves it when the ON clause is exactly the equalities of one foreign key (every column of it,
   * and no other condition) between non-null stored columns of its table and the columns it references, the key is one
   * every row satisfies (`CatalogRelation.enforcedKeys`), and `item`, the nullable side, is that table read plainly,
   * with no row security to hide the row a key names. Columns that are not null are checked at this point of the
   * query, so one an earlier outer join made NULL proves nothing, and a key of several columns is matched whole and
   * read from one row of its table (one plain range table entry): two aliases of the table, or a subquery, CTE or view
   * that joins it to itself or combines its rows, can pair columns that no row holds. The same goes for a column
   * equated twice (`a.k = r.id AND b.k = r.id`: two rows, two keys). A target read with ONLY is not proven.
   *
   * A function that a statement calls after it deleted the referenced rows, before the foreign key's trigger runs at
   * the end of the statement, can see a reference with no row behind it: this is not handled.
   */
  private alwaysMatches(
    quals: Node,
    preserved: Scope,
    nullable: Scope,
    item: Node,
    ctx: Ctx
  ): boolean {
    const range = item?.RangeVar
    if (!quals || !range || (!range.schemaname && ctx.ctes.has(range.relname))) return false
    // ONLY leaves out the children of the table: a partitioned table stores no row itself, so it finds none
    if (!range.inh) return false
    const target = this.findRelation(range.schemaname || undefined, range.relname)
    if (target?.kind !== 'table' || target.rowSecurity) return false

    // the column of an operand that only `mine` has: one both sides name is ambiguous, and PostgreSQL refuses it
    const own = (operand: Node, mine: Scope, other: Scope): Col | undefined => {
      const fields = operand?.ColumnRef?.fields
      if (!fields) return undefined
      const names = strings(fields)
      const found = this.findColumn(mine, names)
      return typeof found === 'object' && this.findColumn(other, names) === undefined
        ? found
        : undefined
    }
    // the referenced column each referencing column is equated to, and the table the referencing columns belong to
    const pairs = new Map<string, string>()
    let holder: ColumnSource | undefined
    // the range table entries the referencing columns are read from
    const entries = new Set<Rel | undefined>()
    for (const conjunct of conjuncts(quals)) {
      const equality = conjunct.A_Expr
      if (
        operatorName(equality) !== '=' ||
        !equality.lexpr ||
        !equality.rexpr ||
        mayBeShadowed(ctx, 'operators', strings(equality.name), '=')
      )
        return false
      const forward = [
        own(equality.lexpr, preserved, nullable),
        own(equality.rexpr, nullable, preserved),
      ]
      const [from, to] =
        forward[0] && forward[1]
          ? forward
          : [own(equality.rexpr, preserved, nullable), own(equality.lexpr, nullable, preserved)]
      if (!from?.source || from.nullable || !to?.source) return false
      if (
        holder &&
        (holder.schema !== from.source.schema || holder.relation !== from.source.relation)
      )
        return false
      holder = from.source
      entries.add(preserved.rels.find((r) => r.cols?.some((c) => c.id === from.id)))
      const seen = pairs.get(from.source.column)
      if (seen !== undefined && seen !== to.source.column) return false
      pairs.set(from.source.column, to.source.column)
    }
    // several predicates name a row only when their referencing columns are the columns of one row of the holder: the
    // key of several columns, and a column equated twice
    const [entry] = entries
    if (conjuncts(quals).length > 1 && (entries.size !== 1 || !entry?.plain)) return false
    const keys = holder && this.catalog.lookup(holder.schema, holder.relation)?.enforcedKeys
    return (
      keys?.some(
        (key) =>
          key.referencedSchema === target.schema &&
          key.referencedTable === target.name &&
          key.columns.length === pairs.size &&
          new Set(key.columns).size === pairs.size &&
          key.columns.every((column, i) => pairs.get(column) === key.referencedColumns[i])
      ) ?? false
    )
  }

  // ---- expressions ----------------------------------------------------------------------------------------------

  private async expr(node: Node, scope: Scope, ctx: Ctx, grouping: Grouping): Promise<Verdict> {
    const sets = grouping.sets
    if (!sets) return this.evaluate(node, scope, ctx, grouping)
    // A grouping expression is replaced by NULL in the rows of a set that leaves it out, and is itself in the rows of the
    // others (a CASE, a cast or an operator over the grouped columns, a COALESCE of one, a constant)
    const grouped = await this.groupingKey(node, scope, ctx)
    const here = { ...grouping, sets: undefined }
    // an item the tracer cannot resolve names a column or an output column, never a call (`count`)
    const kind = Object.keys(node ?? {})[0]
    const match = groupingMatch(sets, grouped, kind !== 'FuncCall')
    if (match.kept) {
      // an item every set keeps was evaluated below the grouping: its NULLs are those of the rows it groups, in every set
      const verdict = await this.evaluate(node, scope, ctx, here)
      return belowGrouping(verdict, sets)
    }
    if (sets.items.has(grouped.key)) {
      const verdict = await this.evaluate(node, scope, ctx, here)
      return {
        ...verdict,
        nullable: true,
        reason: verdict.reason ?? GROUPING_REASON,
        ...(match.nullIn ? { groupNull: match.nullIn } : {}),
      }
    }
    // The operands still see the sets: an omitted item inside the expression gives it its NULL, a certain one where the
    // match is no more than possible too (`a.id::text` over `ROLLUP (a.id)`)
    const verdict = await this.evaluate(node, scope, ctx, grouping)
    // The rest is no grouping expression, or one that was written another way: a column or an expression that proves
    // non-null whatever it reads may be replaced by NULL, so it is no more than nullable. Where a grouping item could
    // not be resolved, any expression but a call (`count`) may be that item.
    const maybeGrouped = sets.unresolved && kind !== 'FuncCall'
    if (
      !match.possible &&
      !maybeGrouped &&
      kind !== 'ColumnRef' &&
      !GROUPING_SETS_WITHHELD.includes(kind)
    ) {
      return verdict
    }
    return {
      ...verdict,
      nullable: true,
      reason: verdict.reason ?? (match.possible ? GROUPING_REASON : GROUPING_UNKNOWN),
    }
  }

  private async evaluate(node: Node, scope: Scope, ctx: Ctx, grouping: Grouping): Promise<Verdict> {
    const kind = Object.keys(node ?? {})[0]
    const n = node?.[kind]
    switch (kind) {
      case 'ColumnRef':
        return this.columnRef(n, scope, ctx)
      case 'A_Const': {
        if (n.isnull) return { ...alwaysNull('NULL constant'), type: UNKNOWN }
        const type = literalType(n)
        return type === undefined ? NON_NULL : { nullable: false, type, ...exactOfType(type) }
      }
      case 'TypeCast': {
        const target = castTarget(n.typeName, ctx)
        const exact = castExact(n.typeName, ctx)
        const typed = {
          ...(target === undefined ? {} : { type: target }),
          ...(exact === undefined ? {} : { exact }),
        }
        // A string literal is read by the target type's input function, which never yields NULL for a string.
        if (n.arg?.A_Const?.sval !== undefined && !n.arg.A_Const.isnull) {
          return { nullable: false, ...typed }
        }
        const inner = await this.expr(n.arg, scope, ctx, grouping)
        // The cast replaces the value, so the inner provenance is dropped.
        if (inner.nullable) {
          return {
            ...nullable(inner.reason ?? 'cast of a nullable expression'),
            ...(this.preservesNull(inner, exact, n.arg) ? nulls(inner) : {}),
            ...typed,
          }
        }
        // Only the planner's pairs between built-in types are proven: any other cast may call a function of
        // `pg_cast` that returns NULL for a non-NULL value (`timestamptz::time` does for infinity).
        if (target === undefined)
          return { ...nullable('cast to a type that is not built in'), ...typed }
        if (inner.type === undefined) {
          return { ...nullable('cast of a value whose type is not known to be built in'), ...typed }
        }
        return castKeepsNonNull(settle(inner.type), target)
          ? { nullable: false, ...typed }
          : {
              ...nullable(`cast from ${settle(inner.type)} to ${target} can return NULL`),
              ...typed,
            }
      }
      case 'CoalesceExpr': {
        let reason = 'COALESCE without a non-null argument'
        let proven = false
        // COALESCE is NULL in the sets where all its arguments are
        let groupNull = everySet(grouping)
        // the arguments that are not NULL in every row: an argument that is leaves the others to decide
        const live: Verdict[] = []
        const verdicts: Verdict[] = []
        for (const arg of n.args ?? []) verdicts.push(await this.expr(arg, scope, ctx, grouping))
        // each argument as the result reads it, through the conversion to the type of the result
        const read = verdicts.map((v) => this.throughCommon(v, verdicts))
        for (const v of read) {
          if (!v.nullable) proven = true
          else if (!proven) reason = v.reason ?? reason
          if (!v.alwaysNull) live.push(v)
          groupNull &= nullSets(v, grouping)
        }
        const typed = commonTyped(this.catalog, verdicts)
        if (proven) return { nullable: false, ...typed }
        const own = coalesceNull(live, read[0]!)
        return {
          ...nullable(reason),
          ...(own ? { queryNull: own.queryNull } : {}),
          ...(own?.conditional ? { conditional: true as const } : {}),
          ...(own?.omitted ? { omitted: own.omitted } : {}),
          ...(live.length === 0 ? { alwaysNull: true as const } : {}),
          ...(groupNull ? { groupNull } : {}),
          ...typed,
        }
      }
      case 'FuncCall': {
        const names = strings(n.funcname)
        const name = names[names.length - 1]
        // count never returns NULL, as an aggregate, with FILTER, or as a window function.
        if (
          name === 'count' &&
          (names.length === 1 || (names.length === 2 && names[0] === 'pg_catalog'))
        ) {
          // Only the unqualified name looks further than the builtin: PostgreSQL prefers a function or aggregate of
          // the search path whose argument fits the operand better than `count("any")`, and that one may return NULL.
          const overloads = names.length === 1 ? this.catalog.aggregateOverloads : undefined
          if (overloads && (await this.countOverloaded(n, overloads, scope, ctx))) {
            return nullable(
              'a function named count of the search path may be called instead of the builtin aggregate'
            )
          }
          return { nullable: false, type: 'int8', ...exactOfType('int8') }
        }
        if (n.over) return nullable(`window function ${name}()`)
        // a function of the search path may be called instead of the aggregate the name says
        if (mayBeShadowed(ctx, 'functions', names, name)) {
          return nullable(
            `a function named ${name} of the search path may be called instead of the builtin aggregate`
          )
        }
        if (names.length === 1 || (names.length === 2 && names[0] === 'pg_catalog')) {
          const grouped = await this.groupedAggregate(n, name, scope, ctx, grouping)
          if (grouped) return grouped
          // Where the aggregate can be NULL its type is still known, which a COALESCE with a typed fallback
          // (`coalesce(array_agg(x), '{}'::text[])`) needs to know the type of its result
          const typed = TRUSTED_AGGREGATES.includes(name) && n.args?.length && !n.agg_star
          const result = typed
            ? groupedAggregateType(this.catalog, name, await this.operands(n, scope, ctx, grouping))
            : {}
          if (result.type !== undefined || result.exact !== undefined)
            return { ...nullable(`aggregate ${name}()`), ...result }
        }
        const aggregate =
          n.agg_star || n.agg_distinct || n.agg_filter || n.agg_within_group || n.agg_order?.length
        return nullable(aggregate ? `aggregate ${name}()` : `function call ${name}()`)
      }
      case 'ParamRef':
        return {
          ...nullable('function parameter'),
          ...typeOf(ctx.paramTypes?.positional[(n.number ?? 0) - 1]),
        }
      case 'SubLink':
        // EXISTS is true or false, never NULL. A scalar subquery that selects only one yields it in its single row.
        if (n.subLinkType === 'EXISTS_SUBLINK') return { nullable: false, ...BOOL }
        if (n.subLinkType === 'EXPR_SUBLINK' && selectsOnlyExists(n.subselect)) {
          return { nullable: false, ...BOOL }
        }
        return nullable('subquery')
      case 'CaseExpr': {
        // A branch is read where its own condition is true and every condition before it is not. A searched CASE says
        // what that leaves non-null (a joined column once the join matched, `col IS NULL` being false); a simple one
        // (`CASE x WHEN ...`) compares values, which proves nothing about columns.
        const searched = !n.arg
        const before = noFacts()
        // An absent ELSE is a NULL the query makes, of no type of its own: the branches still give the result its type
        let bad: Verdict | undefined = n.defresult ? undefined : queryNull('CASE without an ELSE')
        let own: string | undefined = bad?.queryNull
        // the sets in which every result is NULL (the absent ELSE is NULL in all of them), and whether every one is NULL
        // in every row
        let groupNull = everySet(grouping)
        let always = true
        // whether every NULL a result has is the CASE's: a NULL result is only where its condition holds
        let conditional = true
        const written: Verdict[] = []
        const branches: [result: Node, when?: Node][] = [
          ...(n.args ?? []).map((w: Node): [Node, Node] => [w.CaseWhen?.result, w.CaseWhen?.expr]),
          ...(n.defresult ? [[n.defresult] as [Node]] : []),
        ]
        for (const [result, when] of branches) {
          const facts = noFacts()
          if (searched) {
            addFacts(facts, before)
            if (when) addFacts(facts, await this.nonNullWhenTrue(when, scope, ctx))
          }
          written.push(await this.expr(result, assume(scope, facts), ctx, grouping))
          if (searched && when) addFacts(before, this.notTrueFacts(when, scope))
        }
        // select_common_type reads the ELSE first, then the results in order
        const typed = commonTyped(
          this.catalog,
          n.defresult ? [written.at(-1)!, ...written.slice(0, -1)] : written,
          !n.defresult
        )
        // each result as the CASE reads it, through the conversion to the type of the result
        const results = written.map((v) => this.throughCommon(v, written))
        for (const v of results) {
          // which rows of which set a CASE picks a result of is no more than a condition's: the NULL a column of the sets
          // has in some of them says nothing of the rows this result is read in (one of no sets does)
          const claims = v.omitted === undefined || v.omitted.sets === 0n
          if (v.nullable) {
            bad ??= v
            if (claims) own ??= v.queryNull
          }
          if (v.queryNull && !v.alwaysNull && claims) conditional &&= v.conditional === true
          groupNull &= nullSets(v, grouping)
          always &&= v.alwaysNull === true
        }
        // the sets of one SELECT that leave out every result are NULL for the CASE, whichever result a row picks
        const omitted = bad ? caseOmission(results) : undefined
        if (omitted) {
          return {
            ...nullable(bad!.reason ?? 'CASE branch is nullable'),
            queryNull: own ?? GROUPING_REASON,
            ...(omitted.sets !== (1n << BigInt(omitted.count)) - 1n
              ? { conditional: true as const }
              : {}),
            ...(always ? { alwaysNull: true as const } : {}),
            ...(groupNull ? { groupNull } : {}),
            omitted,
            ...typed,
          }
        }
        return bad
          ? {
              ...nullable(bad.reason ?? 'CASE branch is nullable'),
              ...(own ? { queryNull: own } : {}),
              ...(own && conditional ? { conditional: true as const } : {}),
              ...(always ? { alwaysNull: true as const } : {}),
              ...(groupNull ? { groupNull } : {}),
              ...typed,
            }
          : { nullable: false, ...typed }
      }
      case 'BoolExpr': {
        // AND and OR are three-valued: a false operand decides an AND (a true one an OR) whatever the others are. So the
        // result is NULL only when every operand before the first one that decides is true (false for an OR) and that
        // one is NULL: each operand needs to be non-null only where all those before it are true (false), which is
        // what the columns it reads are assumed to be.
        const args: Node[] = n.args ?? []
        const and = n.boolop === 'AND_EXPR'
        const earlier = noFacts()
        for (const arg of args) {
          const v = await this.expr(arg, assume(scope, earlier), ctx, grouping)
          if (v.nullable) {
            const verdict = nullable(v.reason ?? 'operand of a boolean operator is nullable')
            // NOT of NULL is NULL, so a boolean operand's NULL, the query's included, goes through it (AND and OR may
            // decide without the NULL operand)
            return n.boolop === 'NOT_EXPR' && v.type === 'bool'
              ? { ...verdict, ...BOOL, ...nulls(v) }
              : verdict
          }
          // an operand of another type is coerced to boolean by a cast, which may return NULL for a value that is not
          if (v.type !== 'bool') {
            return nullable('operand of a boolean operator is not known to be a built-in boolean')
          }
          if (and) addFacts(earlier, await this.nonNullWhenTrue(arg, scope, ctx))
          else if (n.boolop === 'OR_EXPR') addFacts(earlier, this.notTrueFacts(arg, scope))
        }
        return { nullable: false, ...BOOL }
      }
      // `IS [NOT] NULL`, `IS [NOT] TRUE / FALSE / UNKNOWN` and `IS [NOT] DISTINCT FROM` answer true or false for any operand
      case 'NullTest':
      case 'BooleanTest':
        return { nullable: false, ...BOOL }
      case 'A_Expr':
        if (n.kind === 'AEXPR_DISTINCT' || n.kind === 'AEXPR_NOT_DISTINCT') {
          return { nullable: false, ...BOOL }
        }
        return this.operator(n, scope, ctx, grouping)
      default:
        return nullable(`${kind ?? 'unknown'} expression is not proven non-null`)
    }
  }

  /** An operator `operatorType` proves over operands that are all non-null. */
  private async operator(expr: Node, scope: Scope, ctx: Ctx, grouping: Grouping): Promise<Verdict> {
    const op = operatorName(expr)
    if (op === undefined) return nullable('operator that is not a plain pg_catalog operator')
    if (mayBeShadowed(ctx, 'operators', strings(expr.name), op)) {
      return nullable(
        `an operator ${op} of the search path may be called instead of the builtin one`
      )
    }
    const verdicts: Verdict[] = []
    for (const operand of [expr.lexpr, expr.rexpr]) {
      if (operand) verdicts.push(await this.expr(operand, scope, ctx, grouping))
    }
    const types = verdicts.map((v) => v.type)
    const type = types.every((t) => t !== undefined)
      ? operatorType(op, types as string[])
      : undefined
    const bad = verdicts.find((v) => v.nullable)
    // the result type is known whether or not the value is NULL: the next operator needs it, and an operator's result
    // has no modifier
    const typed = type === undefined ? {} : { type, ...exactOfType(type) }
    if (bad) {
      // The operators of `operatorType` return NULL for a NULL operand: one the query makes NULL makes the result NULL,
      // and the result is NULL in the sets of any of its operands
      const own = type === undefined ? undefined : verdicts.find((v) => v.queryNull)?.queryNull
      const conditional = verdicts.every((v) => !v.queryNull || v.conditional)
      const groupNull =
        type === undefined ? 0n : verdicts.reduce((sets, v) => sets | nullSets(v, grouping), 0n)
      const omitted = type === undefined ? undefined : strictOmission(verdicts)
      return {
        ...nullable(bad.reason ?? `operand of ${op} is nullable`),
        ...(own ? { queryNull: own } : {}),
        ...(own && conditional ? { conditional: true as const } : {}),
        ...(type !== undefined && verdicts.some((v) => v.alwaysNull)
          ? { alwaysNull: true as const }
          : {}),
        ...(groupNull ? { groupNull } : {}),
        ...(omitted ? { omitted } : {}),
        ...typed,
      }
    }
    return type === undefined
      ? nullable(`operator ${op} over operands that are not known to be of one built-in type`)
      : { nullable: false, ...typed }
  }

  /**
   * `v`, an input of a COALESCE or a CASE of the inputs `all`, as the result reads it. The NULL a grouping set makes of it
   * (`groupNull`, `omitted`, and the `queryNull` they say) is a NULL of the result only where the conversion to the type
   * of the result keeps NULL. That type is one of the inputs', so every other input's type is one `v` may be converted to
   * (`reachesCommon`). A conversion that does not (a cast function that is called for NULL) gives the NULL of the set a
   * value, so the input says nothing of the sets: it has no NULL the query made.
   */
  private throughCommon(v: Verdict, all: readonly Verdict[]): Verdict {
    if (!v.omitted && !v.groupNull) return v
    const arm = { name: '', ...v }
    if (all.every((other) => other === v || this.reachesCommon(arm, { name: '', ...other })))
      return v
    const {
      omitted: _omitted,
      groupNull: _groupNull,
      queryNull: _queryNull,
      conditional: _c,
      ...rest
    } = v
    return rest
  }

  /**
   * Whether the cast of `operand` (the expression `arg`) to the exact type `target` returns NULL for a NULL operand, so
   * that a NULL the query makes of the operand is the result's. A bare NULL is a NULL of the target type. Between two
   * `pg_catalog` types every cast function is strict (an array is cast element by element, a NULL array stays NULL), and
   * a user type is reached by a binary coercion, an I/O conversion (both keep NULL) or a cast function, which may be
   * called for NULL: one that `CatalogIndex.functionCasts` lists is not followed. The cast of a domain is that of its
   * base type, which a type the tracer cannot follow down to one that is none (`baseType`) keeps nothing of. A cast
   * whose side is not known keeps nothing.
   */
  private preservesNull(
    operand: Pick<Verdict, 'exact' | 'type'>,
    target: ExactType | undefined,
    arg: Node
  ): boolean {
    if (arg?.A_Const?.isnull) return true
    const source =
      operand.exact ??
      (operand.type === undefined ? undefined : exactOfType(settle(operand.type)).exact)
    if (source === undefined || target === undefined) return false
    // PostgreSQL removes a cast to the type the value has
    if (sameExact(source, target)) return true
    const from = baseType(this.catalog, source)
    const to = baseType(this.catalog, target)
    if (from === undefined || to === undefined) return false
    if (from.schema === 'pg_catalog' && to.schema === 'pg_catalog') return true
    if (from.dims > 0 || to.dims > 0) return false
    return !this.catalog.functionCasts.has(castKey(from, to))
  }

  /** The verdicts of the arguments of `call` */
  private async operands(
    call: Node,
    scope: Scope,
    ctx: Ctx,
    grouping: Grouping
  ): Promise<Verdict[]> {
    const verdicts: Verdict[] = []
    for (const arg of call.args ?? []) verdicts.push(await this.expr(arg, scope, ctx, grouping))
    return verdicts
  }

  /**
   * An aggregate that returns NULL only for a group without input rows (`KEEPS_NULL_INPUT`, `SKIPS_NULL_INPUT`), in a
   * query whose GROUP BY leaves no group empty. A FILTER can leave a group without input, and `OVER` was ruled out by
   * the caller. Like the builtin `count`, the name is taken to be the builtin aggregate, though a function of the search
   * path may be called instead of it: the catalog facts of `aggregateOverloads` cover `count` only.
   */
  private async groupedAggregate(
    call: Node,
    name: string,
    scope: Scope,
    ctx: Ctx,
    grouping: Grouping
  ): Promise<Verdict | undefined> {
    const skips = SKIPS_NULL_INPUT.includes(name)
    if (!skips && !KEEPS_NULL_INPUT.includes(name)) return undefined
    if (!grouping.nonEmpty || call.agg_filter || call.agg_star || call.agg_within_group)
      return undefined
    if (!call.args?.length) return undefined
    const inputs = await this.operands(call, scope, ctx, grouping)
    if (skips && inputs[0]!.nullable) return undefined
    return { nullable: false, ...groupedAggregateType(this.catalog, name, inputs) }
  }

  /**
   * The columns of `scope` that the top-level conjuncts of `condition` (a WHERE, an inner join's ON, a CASE condition,
   * an operand of AND) leave non-null in the rows that satisfy it: `col IS NOT NULL`, and an operand of an allowlisted
   * comparison that is a bare column, since the comparison of a NULL is not true. A column an OR, a NOT or an outer
   * join's ON mentions is not found, and neither is one whose comparison `operatorType` does not prove for these types:
   * a user type may have a comparison that is true for NULL. The ids are those of `Col.id`; `joins` are the outer
   * joins a column found this way says matched (`Col.guarded`).
   */
  private async nonNullWhenTrue(condition: Node, scope: Scope, ctx: Ctx): Promise<Facts> {
    const facts = noFacts()
    const reject = (operand: Node): void => this.nonNullColumn(operand, scope, facts)
    for (const conjunct of conjuncts(condition)) {
      if (conjunct.NullTest?.nulltesttype === 'IS_NOT_NULL') reject(conjunct.NullTest.arg)
      const comparison = conjunct.A_Expr
      const op = operatorName(comparison)
      if (op === undefined || !COMPARISONS.includes(op) || !comparison.lexpr || !comparison.rexpr)
        continue
      if (mayBeShadowed(ctx, 'operators', strings(comparison.name), op)) continue
      const left = await this.expr(comparison.lexpr, scope, ctx, NO_GROUPING)
      const right = await this.expr(comparison.rexpr, scope, ctx, NO_GROUPING)
      if (
        left.type !== undefined &&
        right.type !== undefined &&
        comparable(left.type, right.type)
      ) {
        reject(comparison.lexpr)
        reject(comparison.rexpr)
      }
    }
    return facts
  }

  /**
   * What `condition` not being true (false or NULL) leaves non-null: `col IS NULL` is never NULL, so when it is not
   * true the column is non-null, and an OR is not true only when none of its operands is. An AND, a NOT and every
   * other condition prove nothing.
   */
  private notTrueFacts(condition: Node, scope: Scope): Facts {
    const facts = noFacts()
    const visit = (node: Node): void => {
      if (node?.NullTest?.nulltesttype === 'IS_NULL')
        this.nonNullColumn(node.NullTest.arg, scope, facts)
      if (node?.BoolExpr?.boolop === 'OR_EXPR') (node.BoolExpr.args ?? []).forEach(visit)
    }
    visit(condition)
    return facts
  }

  /** Adds to `facts` the bare column `operand` names: it is non-null, and so is every outer join it guards */
  private nonNullColumn(operand: Node, scope: Scope, facts: Facts): void {
    const fields: string[] = (operand?.ColumnRef?.fields ?? []).map((f: Node) => f.String?.sval)
    if (fields.length === 0 || fields.some((f) => typeof f !== 'string')) return
    const found = this.findColumn(scope, fields)
    if (typeof found !== 'object' || found.id === undefined) return
    facts.ids.add(found.id)
    // a non-null value of an outer join's nullable column, a stored nullable one included, says the join matched
    const matched = [
      ...(found.guarded ?? []),
      ...(found.joinNull ?? []),
      ...(found.impliesMatch ?? []),
    ]
    for (const join of matched) facts.joins.add(join)
  }

  /** Whether the call `count(...)` may be a function other than the builtin aggregate (see `aggregateOverloaded`). */
  private async countOverloaded(
    call: Node,
    overloads: AggregateOverloads,
    scope: Scope,
    ctx: Ctx
  ): Promise<boolean> {
    // count(*) reads no argument, and no function of any schema takes none
    if (call.agg_star) return false
    if (overloads.unknownSchema) return true
    if (overloads.candidates.length === 0) return false
    const args: Node[] = call.args ?? []
    if (args.length !== 1) return true
    // only its type is read, which grouping sets do not change
    const operand = await this.expr(args[0], scope, ctx, NO_GROUPING)
    // an operand of unknown type (a bare NULL, an expression the tracer does not type) may be anything
    const type =
      operand.source || operand.type !== UNKNOWN ? valueType(operand, this.catalog) : undefined
    return aggregateOverloaded(overloads, type)
  }

  private columnRef(ref: Node, scope: Scope, ctx: Ctx): Verdict {
    const fields: string[] = (ref.fields ?? []).map((f: Node) => f.String?.sval)
    if (fields.length === 0 || fields.some((f) => typeof f !== 'string')) {
      return nullable('unsupported column reference')
    }
    for (const candidate of [scope, ...ctx.outer]) {
      const found = this.findColumn(candidate, fields)
      if (found === 'open') return nullable('column of a relation with unknown columns')
      if (found === 'ambiguous') return nullable('ambiguous column reference')
      if (found) {
        return {
          nullable: found.nullable,
          reason: found.reason,
          source: found.source,
          via: found.via,
          type: found.type,
          exact: found.exact,
          queryNull: found.queryNull,
          conditional: found.conditional,
          alwaysNull: found.alwaysNull,
          omitted: found.omitted,
        }
      }
      // A single name that is a range table entry is a whole-row reference.
      if (fields.length === 1 && candidate.rels.some((r) => r.alias === fields[0])) {
        return nullable('whole-row reference')
      }
    }
    const param =
      fields.length === 1
        ? ctx.params.includes(fields[0])
        : fields.length === 2 && ctx.functionName === fields[0] && ctx.params.includes(fields[1])
    if (!param) return nullable('unresolved column reference')
    return {
      ...nullable('function parameter'),
      ...typeOf(ctx.paramTypes?.named.get(fields[fields.length - 1])),
    }
  }

  /** `findColumn` in `scope`, for the grouping keys */
  private lookup(scope: Scope): ColumnLookup {
    return (fields) => this.findColumn(scope, fields)
  }

  /**
   * The canonical key of a grouping expression, or of an expression of the target list to match it with: its parse tree
   * without positions, where PostgreSQL's matching of `equal()` trees is followed. A column is the column it names (`id`
   * and `a.id` are one key; one that does not resolve to one column of the scope stays as written and makes the key
   * `unresolved`), a whole number is its value, not its spelling, a subquery is read as written, its columns are its own,
   * and a cast to the exact type of its operand, modifier included, is dropped, since PostgreSQL removes it. Any other
   * cast stays, as the type it converts to where the tracer knows that (`int8`, `bigint` and `pg_catalog.int8` are one).
   * One whose target or whose operand's type it does not know may be the identity PostgreSQL removes: it is marked
   * `maybe`, and `compareTrees` reads it either way. A cast between two types it reads that an operator or a function may
   * make on its own is marked `implicit`. `loose` is the key with every cast taken off. The same walk keys the items and
   * the selected expressions, so a cast anywhere inside one, on either side, is read alike.
   */
  private async groupingKey(node: Node, scope: Scope, ctx: Ctx): Promise<GroupingKey> {
    const lookup = this.lookup(scope)
    let unresolved = false
    const walk = async (v: Node, uncast: boolean): Promise<unknown> => {
      if (v === null || typeof v !== 'object') return v
      if (Array.isArray(v)) {
        const items: unknown[] = []
        for (const item of v) items.push(await walk(item, uncast))
        return items
      }
      if (v.TypeCast) {
        const { arg, typeName } = v.TypeCast
        if (uncast) return walk(arg, true)
        const target = castExact(typeName, ctx)
        const operand = (await this.expr(arg, scope, ctx, NO_GROUPING)).exact
        if (sameExact(target, operand)) return walk(arg, false)
        return {
          TypeCast: {
            arg: await walk(arg, false),
            ...(target === undefined ? { typeName: await walk(typeName, false) } : { target }),
            ...(target === undefined || operand === undefined
              ? { maybe: true }
              : mayBeImplicit(operand, target)
                ? { implicit: true }
                : {}),
          },
        }
      }
      // PostgreSQL compares constants by value: `2_147_483_648` and `2147483648` are one integer
      const integer = v.A_Const ? integerValue(v.A_Const) : undefined
      if (integer !== undefined) return { A_Const: { integer: integer.toString() } }
      if (v.SubLink) return JSON.stringify(v, (name, w) => (name === 'location' ? undefined : w))
      if (v.ColumnRef) {
        const fields: unknown[] = (v.ColumnRef.fields ?? []).map((f: Node) => f.String?.sval)
        const found = fields.every((f) => typeof f === 'string')
          ? lookup(fields as string[])
          : undefined
        if (typeof found === 'object' && found.id !== undefined) return columnTag(found.id)
        unresolved = true
      }
      const copy: Record<string, unknown> = {}
      for (const [name, value] of Object.entries(v)) {
        if (name !== 'location') copy[name] = await walk(value, uncast)
      }
      // the type an operator, a function, a COALESCE or a CASE results in is part of what the expression is
      if (!uncast && (v.A_Expr || v.FuncCall || v.CoalesceExpr || v.CaseExpr)) {
        const result = (await this.expr(v, scope, ctx, NO_GROUPING)).exact
        if (result !== undefined) (copy as { [RESULT]?: ExactType })[RESULT] = result
      }
      return copy
    }
    const tree = await walk(node, false)
    return {
      key: JSON.stringify(tree),
      tree,
      loose: JSON.stringify(await walk(node, true)),
      unresolved,
    }
  }

  /**
   * The grouping sets of a SELECT with GROUPING SETS, ROLLUP or CUBE, each as the grouping expressions it keeps: the
   * items of the GROUP BY multiply (`group by a, rollup (b)` has the sets `(a, b)` and `(a)`), `ROLLUP` keeps the
   * prefixes of its units and `CUBE` the subsets, and the items of `SETS` are the sets. An expression some set leaves
   * out is NULL in the rows of that set (`groupingMatch`). An ordinal (`group by 1`) is the expression of the
   * target list it names, and a bare name that is no input column is the output column of that name (an input column
   * wins, as in PostgreSQL).
   */
  private async groupingSets(
    stmt: Node,
    scope: Scope,
    ctx: Ctx,
    select: number
  ): Promise<NonNullable<Grouping['sets']>> {
    const lookup = this.lookup(scope)
    const outputs = this.outputItems(stmt, scope)
    let unresolved = false
    const known = new Map<string, Omit<GroupingItem, 'present'>>()
    const keyOfOutput = async (o: OutputItem): Promise<GroupingKey> =>
      o.node ? this.groupingKey(o.node, scope, ctx) : columnGroupingKey(o.column)
    const keyOf = async (item: Node): Promise<string> => {
      const ordinal = item?.A_Const?.ival?.ival
      let resolved = await keyOfOutput(
        (typeof ordinal === 'number' ? outputs[ordinal - 1] : undefined) ?? { name: '', node: item }
      )
      const bare: unknown[] | undefined = item?.ColumnRef?.fields?.map((f: Node) => f.String?.sval)
      if (bare?.length === 1 && typeof bare[0] === 'string' && lookup([bare[0]]) === undefined) {
        const named = await Promise.all(
          outputs.filter((o) => o.name === bare[0]).map((o) => keyOfOutput(o))
        )
        if (new Set(named.map((o) => o.key)).size === 1) resolved = named[0]
      }
      unresolved ||= resolved.unresolved
      const { key, ...facts } = resolved
      known.set(key, facts)
      return key
    }
    // PostgreSQL allows 4096 sets, and 12 units in a CUBE
    const limit = (count: number): void => {
      if (count > MAX_GROUPING_SETS) throw new Unsupported('too many grouping sets')
    }
    // `(a, b)` inside a ROLLUP, a CUBE or a grouping set is one unit of both
    const unit = async (c: Node): Promise<Set<string>> => {
      if (!c.RowExpr) return new Set([await keyOf(c)])
      const own = new Set<string>()
      for (const arg of (c.RowExpr.args ?? []) as Node[]) own.add(await keyOf(arg))
      return own
    }
    const union = (parts: Set<string>[]): Set<string> => new Set(parts.flatMap((p) => [...p]))
    const sets = async (item: Node): Promise<Set<string>[]> => {
      const set = item?.GroupingSet
      if (!set) return [new Set([await keyOf(item)])]
      const content = (set.content ?? []) as Node[]
      switch (set.kind) {
        case 'GROUPING_SET_EMPTY':
          return [new Set()]
        case 'GROUPING_SET_ROLLUP': {
          const units = await Promise.all(content.map(unit))
          return units.map((_, i) => union(units.slice(0, units.length - i))).concat([new Set()])
        }
        case 'GROUPING_SET_CUBE': {
          if (content.length > MAX_CUBE_UNITS) throw new Unsupported('too many CUBE elements')
          const units = await Promise.all(content.map(unit))
          return Array.from({ length: 1 << units.length }, (_, mask) =>
            union(units.filter((_, i) => mask & (1 << i)))
          )
        }
        default: {
          // SETS: a nested ROLLUP, CUBE or SETS gives its sets, `(a, b)` is the set of both
          const all: Set<string>[] = []
          for (const c of content) {
            all.push(...(c.RowExpr ? [await unit(c)] : await sets(c)))
            limit(all.length)
          }
          return all
        }
      }
    }
    // the sets of the whole GROUP BY: each set of an item with each set of the others
    let members: Set<string>[] = [new Set()]
    for (const item of (stmt.groupClause ?? []) as Node[]) {
      const own = await sets(item)
      limit(members.length * own.length)
      members = members.flatMap((m) => own.map((o) => union([m, o])))
    }
    const items = new Map<string, GroupingItem>()
    members.forEach((m, i) => {
      for (const key of m) {
        const item = items.get(key) ?? { ...known.get(key)!, present: 0n }
        item.present |= 1n << BigInt(i)
        items.set(key, item)
      }
    })
    return { items, count: members.length, unresolved, select }
  }

  private findRel(scope: Scope, qualifier: string[]): Rel | undefined {
    if (qualifier.length === 1) return scope.rels.find((r) => r.alias === qualifier[0])
    if (qualifier.length === 2)
      return scope.rels.find((r) => r.alias === qualifier[1] && r.schema === qualifier[0])
    return undefined
  }

  private findColumn(scope: Scope, fields: string[]): Col | 'open' | 'ambiguous' | undefined {
    const name = fields[fields.length - 1]
    if (fields.length === 1) {
      const matches = scope.visible.filter((c) => c.name === name)
      if (matches.length === 1) return matches[0]
      if (matches.length > 1) return 'ambiguous'
      return scope.open ? 'open' : undefined
    }
    const rel = this.findRel(scope, fields.slice(0, -1))
    if (!rel) return undefined
    if (!rel.cols) return 'open'
    const matches = rel.cols.filter((c) => c.name === name)
    return matches.length === 1 ? matches[0] : matches.length > 1 ? 'ambiguous' : undefined
  }
}

/** PostgreSQL's limits on the grouping sets of a query, and on the elements of a CUBE */
const MAX_GROUPING_SETS = 4096
const MAX_CUBE_UNITS = 12
const GROUPING_REASON = 'grouping column under GROUPING SETS, ROLLUP or CUBE'
const GROUPING_UNKNOWN = 'expression of grouping columns under GROUPING SETS, ROLLUP or CUBE'
/**
 * The expressions that prove non-null whatever their operands are, which a grouping expression of GROUPING SETS,
 * ROLLUP or CUBE the key does not match could lose. An operator or a cast of a column is nullable through the column.
 */
const GROUPING_SETS_WITHHELD = [
  'CoalesceExpr',
  'CaseExpr',
  'BoolExpr',
  'NullTest',
  'BooleanTest',
  'SubLink',
]

type ColumnLookup = (fields: string[]) => Col | 'open' | 'ambiguous' | undefined

/**
 * An output column of a SELECT as GROUP BY counts it: an expression, or one column of a `*`. `column` is the id of that
 * column (the `*` column has no node), absent where the column has no identity.
 */
interface OutputItem {
  name: string
  node?: Node
  column?: number
}

/** What `groupingKey` makes of the column `id` */
const columnTag = (id: number): string => `#${id}`

/** What `groupingKey` makes of a bare column: the tag of its id, or an unresolved key for a column without one */
function columnGroupingKey(id: number | undefined): GroupingKey {
  const tag = id === undefined ? '' : columnTag(id)
  const key = JSON.stringify(tag)
  return { key, tree: tag, loose: key, unresolved: id === undefined }
}

/**
 * A column of `*` in a query with grouping sets: a bare column, which a grouping expression of every set keeps, and which
 * is NULL, by the query, in the rows of a set that leaves it out
 */
function starColumn(c: Col, sets: NonNullable<Grouping['sets']>, select: number): Col {
  const match = c.id === undefined ? undefined : groupingMatch(sets, columnGroupingKey(c.id), true)
  if (match?.kept) return belowGrouping(c, sets)
  // a join that matched no longer recovers the column in the rows of a set that leaves it out, but a non-null value of it
  // still says the join matched
  const {
    guarded: _guarded,
    joinNull: _joinNull,
    own: _own,
    conditional,
    omitted: inner,
    impliesMatch: _impliesMatch,
    ...rest
  } = c
  const omitted = match?.nullIn
    ? omission(select, sets.count, match.nullIn, c.queryNull, conditional)
    : inner
  return {
    ...rest,
    // the NULL a set makes is no CASE's
    ...(conditional && !match?.nullIn ? { conditional } : {}),
    ...impliesMatch(c),
    nullable: true,
    reason: c.reason ?? (match?.possible ? GROUPING_REASON : GROUPING_UNKNOWN),
    ...(match?.nullIn ? { queryNull: GROUPING_REASON } : {}),
    // a conditional NULL to what cannot read the sets, unless every set leaves the column out (`simple`)
    ...(match?.nullIn && match.nullIn !== everySet({ sets, nonEmpty: false })
      ? { conditional: true as const }
      : {}),
    ...(omitted ? { omitted } : {}),
  }
}

/**
 * The NULL a COALESCE makes of its arguments `live` (those that are not NULL in every row; `first` is the first argument,
 * which decides when none is): the query's own where every argument that can be NULL has one that is. Of two of them
 * that are a CASE condition's one can have a value where the other has not (two CASE without an ELSE), which an outer
 * join's or a constant's NULL has not, so those make no NULL of the COALESCE. A single argument's NULLs are the
 * COALESCE's, a condition's included, and the result is then conditional.
 *
 * Arguments that are columns of one SELECT's grouping sets (`Col.omitted`) are read set by set, as the rows of one set
 * are all they say: a set that omits an argument has NULL for it, and one that keeps it has what it keeps, from below
 * the grouping (`Omitted.kept`, in the sets `kept.in` says). The NULL is the query's where some set leaves no argument
 * that can have a value, or none that two of them could cover. The sets that leave none are the ones the result omits
 * (`Verdict.omitted`), so a COALESCE of it reads them in turn. An argument that is the NULL of what is made after the
 * grouping (a CASE over the columns of the sets, an outer join of the SELECT, a verdict with no record) is no NULL of a
 * set: it is a value there, so it never makes the argument the lone one of a set, whose NULL the result keeps
 * (`Omitted.kept`), and a set it stands in is not one the result leaves out.
 */
function coalesceNull(
  live: readonly Verdict[],
  first: Verdict
): { queryNull: string; conditional: boolean; omitted?: Omitted } | undefined {
  const origin = live.find((v) => v.omitted)?.omitted
  if (!origin || live.some((v) => v.omitted && v.omitted.select !== origin.select)) {
    const reason = (live[0] ?? first).queryNull
    return reason && live.every((v) => v.queryNull && (live.length === 1 || !v.conditional))
      ? { queryNull: reason, conditional: live.length === 1 && live[0]!.conditional === true }
      : undefined
  }
  const everything = (1n << BigInt(origin.count)) - 1n
  // the sets in which the result is NULL for certain, and the ones in which it is the NULL of the one argument that can
  // have a value there
  let certain = 0n
  let sure: string | undefined
  let lone: string | undefined
  let loneSets = 0n
  for (let set = 0; set < origin.count; set++) {
    // what each argument is in this set: nothing where it is left out, and where it is kept the NULL it has from below
    // the grouping there (`Omitted.kept`) or a value. An argument of no sets was made after them (a CASE over the columns
    // of the sets, an outer join): what it makes NULL is no NULL of the set, and a value may stand where it has none, so it
    // is a value here, whatever the query says of its NULLs.
    const bit = 1n << BigInt(set)
    const facts = live.flatMap((v): { queryNull?: string; conditional?: true }[] => {
      if (!v.omitted) return [{}]
      if (v.omitted.sets & bit) return []
      const { kept } = v.omitted
      return [kept.in === undefined || kept.in & bit ? kept : {}]
    })
    if (facts.every((f) => f.queryNull && !f.conditional)) {
      certain |= bit
      sure ??= facts[0]?.queryNull ?? GROUPING_REASON
    } else if (facts.length === 1 && facts[0]!.queryNull) {
      lone ??= facts[0]!.queryNull
      loneSets |= bit
    }
  }
  const kept: Omitted['kept'] = lone
    ? {
        queryNull: lone,
        conditional: true,
        ...(loneSets === (everything & ~certain) ? {} : { in: loneSets }),
      }
    : {}
  const omitted: Omitted = { select: origin.select, count: origin.count, sets: certain, kept }
  // an unconditional NULL is every row's: one a set makes is in that set's rows only
  if (sure) return { queryNull: sure, conditional: certain !== everything, omitted }
  return lone ? { queryNull: lone, conditional: true, omitted } : undefined
}

/**
 * What an expression that is NULL wherever an operand is (a strict operator, a cast that keeps NULL) is of the grouping
 * sets of one SELECT, from its operands: NULL in the sets that leave one of them out, and in the others where one of
 * them is, from below the grouping (`Omitted.kept`, in the sets it says). A NULL made after the sets (an operand that is
 * no column of them, a CASE's) is no NULL of any set. Operands of several SELECTs (a join of two grouped CTEs, a
 * self-join) cannot be read set by set together: the expression has no sets, and its NULL stays the conditional one the
 * columns have.
 */
function strictOmission(verdicts: readonly Verdict[]): Omitted | undefined {
  const origin = verdicts.find((v) => v.omitted)?.omitted
  if (!origin || verdicts.some((v) => v.omitted && v.omitted.select !== origin.select)) {
    return undefined
  }
  const everything = (1n << BigInt(origin.count)) - 1n
  let sets = 0n
  // the sets in which an operand has an unconditional NULL, and those where it has a conditional one
  let sure = 0n
  let maybe = 0n
  let reason: string | undefined
  let conditionalReason: string | undefined
  for (const v of verdicts) {
    // an operand that is no column of the sets was made after them: its NULL is no set's
    if (!v.omitted) continue
    sets |= v.omitted.sets
    const fact = v.omitted.kept
    if (!fact.queryNull) continue
    const bits = v.omitted.kept.in ?? everything & ~v.omitted.sets
    if (fact.conditional) {
      maybe |= bits
      conditionalReason ??= fact.queryNull
    } else {
      sure |= bits
      reason ??= fact.queryNull
    }
  }
  const reach = (sure | maybe) & ~sets
  // an unconditional NULL outranks a conditional one only where every set that has one has an unconditional one
  const kept: Omitted['kept'] = reach
    ? {
        queryNull: reason ?? conditionalReason!,
        ...((sure & reach) === reach ? {} : { conditional: true as const }),
        ...(reach === (everything & ~sets) ? {} : { in: reach }),
      }
    : {}
  return { select: origin.select, count: origin.count, sets, kept }
}

/**
 * The sets of one SELECT that leave out every result of a CASE (`results`, the implicit ELSE and the results that are NULL
 * in every row aside): the CASE is NULL in them whichever result a row picks. Results of several SELECTs, or one that is
 * no column of the sets, leave no set to name, and the sets that are no result's are not the CASE's. A result that every
 * set keeps (`Omitted.sets` of none) leaves no set out either.
 */
function caseOmission(results: readonly Verdict[]): Omitted | undefined {
  const live = results.filter((v) => !v.alwaysNull)
  const origin = live.find((v) => v.omitted)?.omitted
  if (!origin || live.some((v) => v.omitted?.select !== origin.select)) return undefined
  const sets = live.reduce((common, v) => common & v.omitted!.sets, origin.sets)
  return sets === 0n ? undefined : { select: origin.select, count: origin.count, sets, kept: {} }
}

/**
 * The sets of the SELECT `select` that leave a column out (`nullIn`), and what the column is in the others. One that was a
 * column of another SELECT's sets has those of this one only: the rest of it is what its NULLs say.
 */
function omission(
  select: number,
  count: number,
  nullIn: bigint,
  queryNull: string | undefined,
  conditional: true | undefined
): Omitted {
  const kept = queryNull ? { queryNull, ...(conditional ? { conditional } : {}) } : {}
  return { select, count, sets: nullIn, kept }
}

/**
 * `v`, the value of an item every set of the SELECT keeps, as a column of its sets: its NULLs were made below the grouping,
 * in every set that keeps it (an `Omitted` of no sets). That is what tells them from a NULL made after the sets, which no
 * set made, and which the omission of another column of the sets does not make the NULL of the rows it is read in.
 */
function belowGrouping<V extends Verdict | Col>(v: V, sets: NonNullable<Grouping['sets']>): V {
  return v.queryNull && !v.omitted
    ? { ...v, omitted: omission(sets.select, sets.count, 0n, v.queryNull, v.conditional) }
    : v
}

/** Whether two trees of `groupingKey` are one expression, differ, or may be either where the tracer cannot read a cast */
type Likeness = 'same' | 'different' | 'unknown'

/** The likeness of expressions that differ where any part does: one part that differs decides, else one that may */
function together(parts: readonly Likeness[]): Likeness {
  return parts.includes('different') ? 'different' : parts.includes('unknown') ? 'unknown' : 'same'
}

/**
 * The key of a tree of `Run.groupingKey` that holds the exact type an operator or a function call results in, where the
 * tracer knows it: not a field of the JSON the key is made of, so no part of what makes two trees one expression
 */
const RESULT = Symbol('result')
const resultOf = (tree: unknown): ExactType | undefined =>
  typeof tree === 'object' && tree !== null ? (tree as { [RESULT]?: ExactType })[RESULT] : undefined

interface CastTree {
  arg: unknown
  target?: ExactType
  typeName?: unknown
  maybe?: true
  implicit?: true
}

/**
 * Whether PostgreSQL may insert the conversion from `from` to `to` itself where an operator or a function takes an
 * operand of the other type: an implicit cast, `pg_cast` and the casts of the user's own. Only the pairs known to need a
 * written cast are not: a narrowing among the numbers (or a change of modifier), and the numbers to and from the text
 * types. Any other pair may be one.
 */
function mayBeImplicit(from: ExactType, to: ExactType): boolean {
  if (from.schema !== 'pg_catalog' || to.schema !== 'pg_catalog' || from.dims || to.dims)
    return true
  const [f, t] = [WIDENING.indexOf(from.name), WIDENING.indexOf(to.name)]
  if (f >= 0 && t >= 0) return f < t
  return !((f >= 0 && TEXTUAL.includes(to.name)) || (t >= 0 && TEXTUAL.includes(from.name)))
}

const castOf = (tree: unknown): CastTree | undefined =>
  typeof tree === 'object' && tree !== null && 'TypeCast' in tree
    ? (tree as { TypeCast: CastTree }).TypeCast
    : undefined

/** The expressions a tree may be: a cast that may be the identity PostgreSQL removes is its operand or the cast */
function readings(tree: unknown): unknown[] {
  const cast = castOf(tree)
  if (cast?.maybe !== true) return [tree]
  const { maybe: _maybe, ...rest } = cast
  return [...readings(cast.arg), { TypeCast: rest }]
}

/**
 * Whether two trees of `Run.groupingKey` are one expression, PostgreSQL's `equal()`, node by node: one that differs
 * anywhere is another expression, whatever else the tracer could not read. A cast it could not read (`maybe`) is read
 * both ways, and a target it could not read may be any type, so the two are only `unknown` where nothing else shows them
 * to differ. `nested` is for a tree that is an operand of an expression: an operator or a function may convert it itself
 * (`implicit`), so a cast one side has and the other lacks is no difference then (`abs(n)::numeric + 1.5::float8` is
 * `abs(n)::float8 + 1.5::float8` for a numeric `n`). At the root, which no operator converts, two casts to different
 * types are two expressions of different types, whatever they convert, and a cast that only one side has is a difference.
 */
function compareTrees(a: unknown, b: unknown, nested = false): Likeness {
  if (JSON.stringify(a) === JSON.stringify(b)) return 'same'
  // an operator or a function call that results in another type is another expression, whatever conversion its operands
  // may be given
  const [resultA, resultB] = [resultOf(a), resultOf(b)]
  if (resultA !== undefined && resultB !== undefined && !sameExact(resultA, resultB))
    return 'different'
  const [left, right] = [castOf(a)?.target, castOf(b)?.target]
  if (!nested && left !== undefined && right !== undefined && typeKey(left) !== typeKey(right))
    return 'different'
  const [as, bs] = [readings(a), readings(b)]
  const parts = as.flatMap((x) => bs.map((y) => compareReadings(x, y, nested)))
  return parts.every((p) => p === 'same')
    ? 'same'
    : parts.every((p) => p === 'different')
      ? 'different'
      : 'unknown'
}

/**
 * `compareTrees` of two readings, neither of which is a cast that may be the identity. Where `nested`, a cast that
 * converts the way an operator or a function may (`implicit`) may be that conversion, which the other side does not
 * write: one layer of either side may be no difference, so the pair is `unknown` where the rest of the trees is not
 * different (`abs(n)::numeric + 1.5::float8` is `abs(n)::float8 + 1.5::float8` for a numeric `n`; `sin(x::numeric::float8)`
 * is `sin(x::numeric)`).
 */
function compareReadings(a: unknown, b: unknown, nested: boolean): Likeness {
  const [x, y] = [castOf(a), castOf(b)]
  if (x !== undefined || y !== undefined) {
    let direct: Likeness = 'different'
    if (x !== undefined && y !== undefined) {
      const target =
        x.target !== undefined && y.target !== undefined
          ? sameExact(x.target, y.target)
            ? 'same'
            : 'different'
          : JSON.stringify(x.typeName ?? x.target) === JSON.stringify(y.typeName ?? y.target)
            ? 'same'
            : 'unknown'
      // the cast takes its operand as it is written: no operator or function converts what is below it, so what the
      // relaxation allows above is no excuse for a conversion that one side writes below it and the other does not
      direct = together([target, compareTrees(x.arg, y.arg, false)])
    }
    if (!nested || direct === 'same') return direct
    const peeled: Likeness[] = []
    // the relaxation is for the one conversion the operator or function inserts: what is left once it is removed is
    // compared as written, so a second hop is a difference
    if (x?.implicit) peeled.push(together(['unknown', compareTrees(x.arg, b, false)]))
    if (y?.implicit) peeled.push(together(['unknown', compareTrees(a, y.arg, false)]))
    return [direct, ...peeled].every((l) => l === 'different') ? 'different' : 'unknown'
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return 'different'
    return together(a.map((item, i) => compareTrees(item, b[i], nested)))
  }
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    const fields = Object.keys(a)
    if (fields.length !== Object.keys(b).length) return 'different'
    const [left, right] = [a as Record<string, unknown>, b as Record<string, unknown>]
    // a node (`NullTest`) says whether its fields are operands that an operator or a function may convert; a field goes on
    // with that. A `NullTest` takes its operand as it is: PostgreSQL converts none, so `x::int8 IS NULL` is not `x IS NULL`.
    return together(
      fields.map((f) =>
        Object.hasOwn(right, f)
          ? compareTrees(left[f], right[f], /^[A-Z]/.test(f) ? f !== 'NullTest' : nested)
          : 'different'
      )
    )
  }
  return a === b ? 'same' : 'different'
}

/**
 * How an expression (its `Run.groupingKey`) relates to the grouping items, set by set. PostgreSQL merges the items it
 * finds equal, and an expression is the item it equals. An item is the expression, is another one, or may be either: one
 * with an unresolved column, or one that `compareTrees` cannot tell from the expression, which differs from it by casts
 * only where a cast the tracer cannot read stands. What is not known never shows two expressions to differ.
 *  - `kept`: the expression is an item of every set, so a grouping set never replaces it by NULL
 *  - `nullIn`: the sets in which it is NULL for certain, as the bits of `Verdict.groupNull`: it is an item the set leaves
 *    out and no item of the set may be it
 *  - `possible`: it may be an item that some set leaves out, one that differs from it by casts only included: the
 *    tracer proves no non-null value on a cast it reads, only a certain NULL
 */
function groupingMatch(
  sets: NonNullable<Grouping['sets']>,
  expression: GroupingKey,
  mayBeUnresolved: boolean
): { kept: boolean; nullIn: bigint; possible: boolean } {
  const all = (1n << BigInt(sets.count)) - 1n
  const own = sets.items.get(expression.key)
  if (own?.present === all) return { kept: true, nullIn: 0n, possible: false }
  // the sets that keep an item that may be the expression, and so keep it
  let unknown = 0n
  let possible = own !== undefined
  for (const [other, item] of sets.items) {
    if (other === expression.key) continue
    if (item.unresolved) {
      if (!mayBeUnresolved) continue
      unknown |= item.present
      possible ||= item.present !== all
    } else if (item.loose === expression.loose) {
      // it differs from the expression by casts only: it may be the expression, whatever the casts are, and it is for
      // certain another one only where the tracer reads the difference
      possible ||= item.present !== all
      if (compareTrees(item.tree, expression.tree) !== 'different') unknown |= item.present
    }
  }
  return { kept: false, nullIn: own ? all & ~own.present & ~unknown : 0n, possible }
}

function fallback(input: TraceInput, error: string): TraceResult {
  return { columns: input.columns.map(() => ({ nullable: true, reason: error })), error }
}

/** Runs one trace. Never throws for SQL it cannot handle. */
export async function runTrace(parse: ParseSql, input: TraceInput): Promise<TraceResult> {
  const run = new Run(parse, indexCatalog(input.catalog))
  try {
    const cols = await run.statement(input.sql, {
      ctes: new Map(),
      outer: [],
      params: (input.parameters ?? []).filter((p) => p !== ''),
      functionName: input.functionName,
      viewStack: [],
      predicatesUnenforced: input.predicatesUnenforced === true,
      userDefinitions: input.catalog.userDefinitions,
      arrays: run.catalog.arrays,
      listed: run.catalog.listed,
    })
    if (cols.length !== input.columns.length) {
      return fallback(
        input,
        `the query returns ${cols.length} columns, expected ${input.columns.length}`
      )
    }
    const outputTypes = input.outputTypes
    const declared = outputTypes
      ? cols.map((c, i) => coerceToOutput(c, outputTypes[i], run.catalog))
      : cols
    return { columns: declared.map(toTraced) }
  } catch (e) {
    return fallback(
      input,
      e instanceof Unsupported ? e.message : `internal error: ${(e as Error).message}`
    )
  }
}

/**
 * What the value is proven by, from the top of the expression the proof rests on (the tracer rules themselves are in
 * `Run.expr`; this only names the family for a manifest).
 */
function valueBasis(target: Node): string {
  const kind = Object.keys(target ?? {})[0]
  const n = target?.[kind]
  if (kind === 'TypeCast') return valueBasis(n.arg)
  switch (kind) {
    case 'CaseExpr':
      return 'every CASE branch, the ELSE included, is non-null'
    case 'CoalesceExpr':
      return 'COALESCE has a non-null argument'
    case 'FuncCall':
      return 'count() never returns NULL'
    case 'SubLink':
      return 'EXISTS is true or false'
    case 'NullTest':
    case 'BooleanTest':
      return 'IS [NOT] NULL, IS [NOT] TRUE and the like are true or false'
    case 'A_Expr':
      return n.kind === 'AEXPR_DISTINCT' || n.kind === 'AEXPR_NOT_DISTINCT'
        ? 'IS [NOT] DISTINCT FROM is true or false'
        : 'operator over non-null operands'
    case 'BoolExpr':
      return 'boolean expression that no operand can turn into NULL'
    default:
      return 'non-null expression'
  }
}

/** See `Tracer.proveRoutineResultNonNull`. */
export async function proveRoutineResult(
  parse: ParseSql,
  overload: RoutineOverload,
  catalog: TraceCatalog
): Promise<ProofResult> {
  const unproven = (basis: string): ProofResult => ({ nonNull: false, basis })
  if (overload.language !== 'sql') return unproven(`language ${overload.language} is not traced`)
  if (overload.source === null) return unproven('the body is not a plain SQL string')
  if (overload.returns.kind !== 'scalar')
    return unproven('the result is a row type: its columns are traced')
  const outputs = overload.outColumns ?? [{ name: overload.name, type: overload.returns.type }]
  if (outputs.length !== 1) return unproven('the function has several output columns')
  if (overload.returns.type === 'void') return unproven('the function returns void')
  // PostgREST passes a JSON `null` as SQL NULL, and a STRICT function then returns NULL without running its body: the
  // call is never proven non-null. The body is still traced, for the NULL it makes for non-NULL arguments.
  const strict = overload.strict && overload.args.length > 0
  const blocked = (basis: string): ProofResult =>
    unproven(
      strict ? 'STRICT function: a NULL argument returns NULL without running the body' : basis
    )
  const run = new Run(parse, indexCatalog(catalog))
  try {
    const { select, cols } = await run.body(overload.source, {
      ctes: new Map(),
      outer: [],
      params: overload.args.map((a) => a.name).filter((n) => n !== ''),
      paramTypes: {
        named: new Map(overload.args.filter((a) => a.name !== '').map((a) => [a.name, a.type])),
        positional: overload.args.map((a) => a.type),
      },
      functionName: overload.name,
      viewStack: [],
      predicatesUnenforced: false,
      userDefinitions: catalog.userDefinitions,
      arrays: run.catalog.arrays,
      listed: run.catalog.listed,
    })
    if (cols.length !== 1) return blocked(`the query returns ${cols.length} columns, expected 1`)
    const column = coerceToOutput(cols[0]!, outputs[0]!.type, run.catalog)
    if (column.nullable || strict) {
      return {
        ...blocked(column.reason ?? 'not proven non-null'),
        ...(column.queryNull ? { queryNull: column.queryNull } : {}),
      }
    }
    const target = select.valuesLists?.length
      ? select.valuesLists[0].List?.items?.[0]
      : select.targetList?.[0]?.ResTarget?.val
    // `SETOF` scalars: each element is the value of a returned row, and the set may be empty
    if (overload.returns.setof) {
      return {
        nonNull: true,
        basis: `${valueBasis(target)}; every element is the value of a returned row`,
      }
    }
    const rows = run.rowGuarantee(select)
    if (rows === undefined) {
      return unproven(
        'the value is non-null but the query can return no row, which makes the result NULL'
      )
    }
    return { nonNull: true, basis: `${valueBasis(target)}; ${rows}` }
  } catch (e) {
    return blocked(e instanceof Unsupported ? e.message : `internal error: ${(e as Error).message}`)
  }
}

/** Whether two spellings of a type name the same type (modifiers and `format_type` spellings aside). */
function sameType(a: string, b: string): boolean {
  const x = normalizeType(a)
  const y = normalizeType(b)
  return x.schema === y.schema && x.name === y.name && x.dims === y.dims
}

/**
 * The column as the caller reads it, once PostgreSQL has coerced the selected value to the output's declared type
 * (an assignment coercion). A value of that very type arrives unchanged. Any other value is no longer the one the
 * tracer followed: it loses its `source` and `via`, and it stays non-null only where `castKeepsNonNull` proves the
 * coercion never yields NULL. A domain is another type than its base type, so a domain output over the selected type is
 * such a coercion too.
 */
function coerceToOutput(col: Col, declared: string | undefined, catalog: CatalogIndex): Col {
  if (declared === undefined) return col
  const from = valueType(col, catalog)
  if (from !== undefined && sameType(from, declared)) return col
  const { source: _source, via: _via, ...rest } = col
  const target = builtinType(declared)
  const origin = builtinType(from)
  if (target !== undefined && origin !== undefined && castKeepsNonNull(origin, target)) return rest
  if (col.nullable) return rest
  return {
    ...rest,
    nullable: true,
    reason:
      from === undefined
        ? `the type of the value is not known to be the declared output type ${declared}`
        : `coerced from ${from} to the declared output type ${declared}, which can return NULL`,
  }
}

/**
 * The type of the value of a column as the catalog or the tracer spells it: the declared type of the table column
 * a pass-through column comes from (a user type included), else the built-in type the tracer inferred. `undefined`
 * when neither is known.
 */
function valueType(col: Pick<Col, 'source' | 'type'>, catalog: CatalogIndex): string | undefined {
  if (col.source) {
    const relation = catalog.lookup(col.source.schema, col.source.relation)
    return relation?.columns.find((c) => c.name === col.source!.column)?.type
  }
  return col.type === undefined ? undefined : settle(col.type)
}

function toTraced(c: Col): TracedColumn {
  return {
    nullable: c.nullable,
    ...(c.source ? { source: c.source } : {}),
    ...(c.via ? { via: c.via } : {}),
    ...(c.nullable ? { reason: c.reason ?? 'not proven non-null' } : {}),
    ...(c.nullable && c.queryNull ? { queryNull: c.queryNull } : {}),
  }
}
