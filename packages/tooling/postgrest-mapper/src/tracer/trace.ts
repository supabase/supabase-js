import { relationKey } from '../keys'
import { domainChain, normalizeType } from '../printer/pg-types'
import { BUILTIN_TYPES } from './builtin-types'
import { aggregateOverloaded } from './overloads'
import type { RoutineOutput, RoutineOverload } from '../schema/routines'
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
   * The NULL of the column's own that `queryNull` held before an outer join made it the nullable side (a CASE's, a set
   * operation arm's), on a column that has `joinNull`. The join's NULL is on top of it: `queryNull` is the whole column's
   * now, unconditional, and a row where every one of the joins matched has this alone (`Facts.joins`), as the column was
   * read before the join.
   */
  own?: { queryNull: string; conditional?: true }
  /**
   * Why the query itself makes this column NULL, set only on a nullable column: a NULL the data cannot take away (a NULL
   * constant, a CASE with no ELSE, the nullable side of an outer join, a set operation arm that has one), whatever the
   * stored columns hold. A nullable stored column and the result of a function or operator that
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
   * The value is NULL in every row, whatever the data: a NULL constant, and what only NULL gives (a CASE of NULL results,
   * an operator or a cast of a NULL, a column of a CTE or a subquery that is one). A NULL some rows have (an absent ELSE
   * next to a value) is only `queryNull`.
   */
  alwaysNull?: true
  /**
   * The query made this column NULL where `withoutNulls` took the evidence away (a selection or a conversion that may leave
   * the row out): its NULL is still the query's, in a row no other column's NULL is known to be in, whatever stored
   * column is behind it. A nullable column with this flag is no NULL of the data (`unknownNull`)
   */
  lostNull?: true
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
  /**
   * The entry is positively known to return its rows: a stored table, or a derived table, CTE or view whose query does
   * (`Run.returnsRows`). Absent is the default and says nothing is known: a function in FROM, a sampled table, a
   * materialized view or a relation the catalog does not list, an input the tracer could not read, a selection (LIMIT,
   * OFFSET, FETCH), a filter that reads no data, a side of an outer join that may have no match. A SELECT over an entry
   * without it makes no NULL of its own that the refusal of a declaration can rest on (`Run.simple`).
   */
  rows?: true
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
  /** The CTE has a SEARCH or CYCLE clause: its columns are those of the query and more, which the tracer does not count */
  extended: boolean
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

/** What the GROUP BY of the SELECT an expression belongs to says about it */
interface Grouping {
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
  | 'guarded'
  | 'joinNull'
  | 'own'
  | 'lostNull'
>

const EMPTY: Scope = { rels: [], visible: [], open: false }
const NON_NULL: Verdict = { nullable: false }
const nullable = (reason: string, source?: ColumnSource): Verdict =>
  source ? { nullable: true, reason, source } : { nullable: true, reason }
/** A NULL the query makes itself (`Col.queryNull`) */
const queryNull = (reason: string): Verdict => ({ nullable: true, reason, queryNull: reason })
/** A NULL in every row (`Col.alwaysNull`) */
const alwaysNull = (reason: string): Verdict => ({ ...queryNull(reason), alwaysNull: true })
/** The NULLs the query makes of `v` (`queryNull`, `alwaysNull`), as the fields of a verdict whose value is NULL where `v` is */
const nulls = (v: Verdict): Pick<Verdict, 'queryNull' | 'conditional' | 'alwaysNull'> => ({
  ...(v.queryNull ? { queryNull: v.queryNull } : {}),
  ...(v.queryNull && v.conditional ? { conditional: true as const } : {}),
  ...(v.alwaysNull ? { alwaysNull: v.alwaysNull } : {}),
})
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
    bases.every((b) => b.schema === 'pg_catalog' && b.dims === head.dims && names.includes(b.name))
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

/** The types whose `=` has the two of them for operands in `pg_catalog`: the exact match of an operator lookup */
const EXACT_EQUALITY = new Set([
  'bool', 'int2', 'int4', 'int8', 'float4', 'float8', 'numeric', 'text', 'bpchar', 'uuid', 'date', 'time', 'timetz',
  'timestamp', 'timestamptz', 'interval', 'bytea', 'jsonb',
]) // prettier-ignore

/**
 * Whether the `=` that `IS [NOT] DISTINCT FROM` calls for two values is a builtin one, which is true or false for any
 * two values that are not NULL. Along the search path of a function body, that is where no operator `=` of the path's
 * schemas may be chosen instead (`mayBeShadowed`), or where both operands are of one builtin type and `pg_catalog` is
 * searched before every schema of the path: the operator lookup takes the first operator of the path whose operand types
 * are exactly those, which is then the `pg_catalog` one. A view's text keeps no operator for it (`pg_get_viewdef` writes
 * the keyword alone), so there both operands must be of a builtin type, or untyped: only a type of the application can
 * have an operator of its own, a domain included (the operator lookup tries the exact types before it reduces a domain
 * to its base type), and an untyped literal or NULL takes the type of the other operand.
 */
function builtinEquality(index: CatalogIndex, ctx: Ctx, operands: readonly Verdict[]): boolean {
  const defined = ctx.userDefinitions
  if (defined !== undefined) {
    if (!mayBeShadowed(ctx, 'operators', ['='], '=')) return true
    if (defined.unknownSchema || defined.types === null || defined.types.length > 0) return false
    const types = new Set(
      operands.flatMap((v) => {
        if (v.exact !== undefined)
          return v.exact.schema === 'pg_catalog' && v.exact.dims === 0 ? [v.exact.name] : ['']
        return v.type === UNKNOWN ? [] : [v.type ?? '']
      })
    )
    return types.size === 0 || (types.size === 1 && EXACT_EQUALITY.has([...types][0]!))
  }
  const builtin = operands.every((v) => {
    if (v.exact === undefined) {
      const name = v.type?.replace(/(\[\])+$/, '')
      return (
        v.type === UNKNOWN || (name !== undefined && name !== 'record' && BUILTIN_TYPES.has(name))
      )
    }
    // the type itself, not what a domain is over: an operator of the domain's own is chosen before the domain is reduced
    // (`parse_oper.c`, `oper_select_candidate`'s exact match), and the text of the view does not say which one it was
    return v.exact.schema === 'pg_catalog' && v.exact.name !== 'record'
  })
  return builtin && !userEqualityMayApply(index, operands)
}

/**
 * Whether an operator `=` outside `pg_catalog`, whatever its schema, may be the one a view's `IS [NOT] DISTINCT FROM` of
 * these (builtin or untyped) operands called: the text of the view does not say which, and the operator lookup takes an
 * exact match of both operand types before any other, a user operator of any schema being as good as a `pg_catalog` one
 * (the search path the view was created under is not known). An operator applies when each of its sides may be an
 * operand's type, an untyped operand being any, and when the operators were not acquired it may.
 */
function userEqualityMayApply(index: CatalogIndex, operands: readonly Verdict[]): boolean {
  if (index.userEqualities === undefined) return true
  const types = operands.flatMap((v) => {
    if (v.exact !== undefined) return v.exact.dims === 0 ? [typeKey(v.exact)] : [undefined]
    if (v.type === UNKNOWN) return []
    const exact = exactOf(v.type)
    return [exact && exact.dims === 0 ? typeKey(exact) : undefined]
  })
  // an operand of a type that cannot be read, or an array, may be matched by any operator
  const open = types.length === 0 || types.includes(undefined)
  return index.userEqualities.some(
    (o) =>
      open ||
      ((o.source === undefined || types.includes(o.source)) &&
        (o.target === undefined || types.includes(o.target)))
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
 * The A_Expr kinds that cannot call an operator that returns a set. PostgreSQL refuses one under `ANY`, `ALL`, `IS [NOT]
 * DISTINCT FROM` and `NULLIF`, and in `IN` and `BETWEEN`, whose comparisons are coerced to a boolean or are the arguments
 * of AND and OR (`parse_oper.c`, `parse_coerce.c`). Only an operator, `LIKE`, `ILIKE` and `SIMILAR TO` can.
 */
const SET_FREE_KINDS = [
  'AEXPR_OP_ANY',
  'AEXPR_OP_ALL',
  'AEXPR_DISTINCT',
  'AEXPR_NOT_DISTINCT',
  'AEXPR_NULLIF',
  'AEXPR_IN',
  'AEXPR_BETWEEN',
  'AEXPR_NOT_BETWEEN',
  'AEXPR_BETWEEN_SYM',
  'AEXPR_NOT_BETWEEN_SYM',
]

/**
 * Whether the operator of an A_Expr is a `pg_catalog` one, which returns one value: the operator of a user is a function,
 * and may return a set. `LIKE` and `ILIKE` name theirs `~~` and `~~*`.
 */
function onlyBuiltinOperators(ctx: Ctx, expr: Node): boolean {
  if (SET_FREE_KINDS.includes(expr.kind)) return true
  const names = strings(expr.name)
  if (names.length === 2) return names[0] === 'pg_catalog'
  return names.length === 1 && !mayBeShadowed(ctx, 'operators', names, names[0]!)
}

/**
 * The aggregates of a query with a plain GROUP BY that return NULL only for a group without input: `array_agg`,
 * `json_agg` and `jsonb_agg` keep NULL inputs, so a group's first row is enough; the others skip NULL inputs, so they
 * need a non-null first argument.
 */
const KEEPS_NULL_INPUT = ['array_agg', 'json_agg', 'jsonb_agg']
const SKIPS_NULL_INPUT = ['bool_and', 'bool_or', 'every', 'string_agg']
const SKIPS_NULL_INPUT_TYPE: Record<string, ExactType | undefined> = {
  bool_and: exactOfType('bool').exact,
  bool_or: exactOfType('bool').exact,
  every: exactOfType('bool').exact,
}
/**
 * The parameter type of the first argument of `SKIPS_NULL_INPUT`, which the argument is converted to: `bool` for the
 * boolean aggregates. `string_agg` takes `text` or `bytea`: its argument's own type when it is one of them (nothing is
 * converted), else none, which the argument may reach through any cast function of a user.
 */
function skippedInputType(name: string, input: Verdict): ExactType | undefined {
  if (name !== 'string_agg') return SKIPS_NULL_INPUT_TYPE[name]
  const own = input.exact ?? exactOfType(input.type).exact
  const takes =
    own?.schema === 'pg_catalog' && own.dims === 0 && ['text', 'bytea'].includes(own.name)
  return takes ? { ...own, modifier: '' } : undefined
}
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

/** A type nothing has decided becomes `text` where a query returns it (PostgreSQL 10 and later). */
const settle = (type: string): string => (type === UNKNOWN ? 'text' : type)

/**
 * Whether a catalog spelling is an interval with fields (`interval day`). `normalizeType` reads it as `interval` to match
 * an overload, but the fields are a modifier PostgreSQL applies on assignment (`interval day` clears the time): a value
 * converted to it is not the one of plain `interval`.
 */
const fieldedInterval = (type: string): boolean => {
  const { schema, name } = normalizeType(type)
  return schema === undefined && name === 'interval' && /^ *interval +[a-z]/i.test(type)
}

/**
 * The `type` field of a column whose catalog type is `type`: present when it is a `pg_catalog` type. A spelling the tracer
 * does not read for an exact type (`exactOf`) gives no type either, so that no conversion from it is read from the type
 * alone (`builtinType` still reads it, to tell a cast that keeps a value non-null).
 */
function typeOf(type: string | undefined): { type?: string } {
  const builtin = type !== undefined && fieldedInterval(type) ? undefined : builtinType(type)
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
  // The type stays unread, so that no provenance or conditional NULL crosses the conversion (a precision loss: a domain
  // or cast over a field-qualified interval is unread too, and `castMayApply` treats it as any type). `typeOf` agrees
  if (fieldedInterval(type)) return undefined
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
 * `numeric(10,2)`) included, so a conversion between equal exact types keeps the value (and its NULL).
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

/** What lets a proof that an outer join matched recover the column `c` (`Col.guarded`, `joinNull`, `own`) */
const joinRecovery = (
  c: Pick<Col, 'guarded' | 'joinNull' | 'own'>
): Pick<Col, 'guarded' | 'joinNull' | 'own'> => ({
  ...(c.guarded ? { guarded: c.guarded } : {}),
  ...(c.joinNull ? { joinNull: c.joinNull } : {}),
  ...(c.own ? { own: c.own } : {}),
})

/**
 * Whether the query makes `v` NULL in the row it is read in, whatever the data holds: a constant's or an arm's NULL, and no
 * CASE's (`conditional`). The NULLs of two columns are one NULL of a row only where one row has both.
 */
const nullInRow = (v: Pick<Col, 'queryNull' | 'conditional' | 'alwaysNull'>): boolean =>
  v.alwaysNull === true || (v.queryNull !== undefined && v.conditional !== true)

/**
 * A NULL that nothing says is the query's or the data's: a nullable column with no evidence and no stored column behind
 * it. The query may make it in the very row where another column has its NULL (a CASE whose evidence a conversion lost),
 * so a row or an arm that has one cannot be said to have the NULLs of its other columns alone: they stay conditional,
 * where the columns of the row are summed up (`Run.setOperation`, `Run.values`). A refusal missed, never a valid
 * declaration refused.
 */
const unknownNull = (
  v: Pick<Col, 'nullable' | 'queryNull' | 'alwaysNull' | 'source' | 'lostNull'>
): boolean =>
  v.nullable &&
  v.queryNull === undefined &&
  v.alwaysNull !== true &&
  (v.source === undefined || v.lostNull === true)

/** `*` or `rel.*` */
const starRef = (node: Node): boolean => node?.ColumnRef?.fields?.at(-1)?.A_Star !== undefined

/**
 * `(expr).*`: a star spreads one item over as many columns as the row it names has (a VALUES row's `*` too), so the item
 * is not one column whose position the tracer can follow
 */
const expandsRow = (node: Node): boolean => {
  const indirection: Node[] | undefined = node?.A_Indirection?.indirection
  return indirection !== undefined && indirection.at(-1)?.A_Star !== undefined
}

/**
 * Whether the two columns of an INTERSECT can hold one value in some data, so that a row of one arm is a row of the
 * other. A NULL the query makes, and a nullable stored column, can be NULL (`INTERSECT` compares NULLs as equal); a stored
 * column can be any value another expression has. Two constants meet only where they are NULL: `SELECT 1 INTERSECT SELECT
 * 1` returns a row, and is a missed refusal, accepted (the tracer does not compare constants).
 */
const meets = (a: Col, b: Col): boolean => {
  const canBeNull = (c: Col) =>
    c.alwaysNull === true || c.queryNull !== undefined || (c.nullable && c.source !== undefined)
  return (
    (canBeNull(a) && canBeNull(b)) ||
    ((a.source !== undefined || b.source !== undefined) && !a.alwaysNull && !b.alwaysNull)
  )
}

/** Whether `c` carries a NULL the query made (an outer join's, a CASE without a value, a literal), not one the data holds */
const carriesQueryNull = (c: Col): boolean => c.queryNull !== undefined || c.alwaysNull === true

/** `scope` with no entry known to return its rows (`Rel.rows`): what a filter or a sample may leave none of */
const withoutRows = (scope: Scope): Scope => ({
  ...scope,
  rels: scope.rels.map(({ rows: _rows, ...rel }) => rel),
})

/**
 * Whether a value of the data decides `node`: a column, a parameter, a stored relation or the number of rows of a group.
 * What reads none is decided by the query alone (`WHERE false`, `CASE WHEN true`, `EXISTS (SELECT 1 WHERE false)`), and
 * its outcome is the same for any data: the tracer does not evaluate it, so nothing it removes or selects is established.
 */
function readsData(node: Node): boolean {
  if (node === null || typeof node !== 'object') return false
  if (Array.isArray(node)) return node.some(readsData)
  if ('ColumnRef' in node || 'ParamRef' in node || 'RangeVar' in node) return true
  if ('FuncCall' in node && node.FuncCall.agg_star) return true
  return Object.values(node).some(readsData)
}

/** The columns `node` names, a subquery's included: what a predicate can reject the NULLs of */
function columnRefs(node: Node, found: Node[] = []): Node[] {
  if (node === null || typeof node !== 'object') return found
  if (Array.isArray(node)) {
    for (const item of node) columnRefs(item, found)
    return found
  }
  if ('ColumnRef' in node) found.push(node.ColumnRef)
  else for (const value of Object.values(node)) columnRefs(value, found)
  return found
}

/** The reason of a column of a SELECT with GROUPING SETS, ROLLUP or CUBE (`Run.simple`) */
const GROUPING_BOUNDARY = 'output of a SELECT with GROUPING SETS, ROLLUP or CUBE'

/** `c` as a SELECT with GROUPING SETS, ROLLUP or CUBE outputs it: nullable, with its type, and no proof or refusal */
const opaque = ({ name, type, exact }: Col): Col => ({
  name,
  nullable: true,
  reason: GROUPING_BOUNDARY,
  ...(type === undefined ? {} : { type }),
  ...(exact === undefined ? {} : { exact }),
})

/** `scope` with `f` applied to every column, in the range table entries and in the visible columns alike */
const mapColumns = (scope: Scope, f: (c: Col) => Col): Scope => ({
  rels: scope.rels.map((r) => ({ ...r, cols: r.cols && r.cols.map(f) })),
  visible: scope.visible.map(f),
  open: scope.open,
})

/**
 * `scope` as the nullable side of the outer join `join`: its columns can be NULL-extended. The NULL is the query's
 * (`queryNull`) only where the join is known to find no match for a row some data has (`mayBeEmpty`: its side can return
 * none, and then every row of the preserved side is extended). Otherwise the columns are as nullable, and a match
 * proves a column that was proven before as it did, but no refusal rests on the join: a side that returns a row for any
 * data (`SELECT count(*) ...`, `SELECT 'b' LIMIT 1`) matches a condition that reads no column of the other side whatever
 * the data is. A precision loss, accepted: the condition that reads the preserved side and fails for some of its rows
 * (`ON o.id = 1` over a constant) extends them, and withholds a refusal that is valid
 */
function nullify(scope: Scope, reason: string, join: number, established: boolean): Scope {
  // the join's NULL is no CASE's: a column that had only a CASE's has another now, and where no row matches every column
  // of the entry is NULL. The column's own NULL stays apart from the join's (`own`), for a proof that the join matched
  // takes the join's alone and leaves the column what it was
  const mark = (col: Col): Col => {
    const { conditional, ...c } = col
    if (!established)
      return c.guarded
        ? { ...col, guarded: [...c.guarded, join] }
        : c.nullable
          ? col
          : { ...col, nullable: true, reason, guarded: [join] }
    return c.guarded
      ? // a column that lost its NULL (an EXCEPT removes the row) has this join's, which a match of this join alone removes:
        // the joins the proof needs stay the ones it did
        c.queryNull === undefined
        ? {
            ...c,
            queryNull: reason,
            joinNull: [...(c.joinNull ?? []), join],
            guarded: [...c.guarded, join],
          }
        : { ...c, guarded: [...c.guarded, join] }
      : c.nullable
        ? c.queryNull === undefined
          ? { ...c, queryNull: reason, joinNull: [join] }
          : c.joinNull
            ? { ...c, joinNull: [...c.joinNull, join] }
            : {
                ...c,
                joinNull: [join],
                own: { queryNull: c.queryNull, ...(conditional ? { conditional } : {}) },
              }
        : { ...c, nullable: true, reason, queryNull: reason, guarded: [join] }
  }
  return mapColumns(scope, mark)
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
  const prove = (c: Col): Col => {
    if (!c.nullable) return c
    if (known(c)) {
      const {
        reason: _reason,
        guarded: _guarded,
        joinNull: _joinNull,
        own: _own,
        queryNull: _queryNull,
        conditional: _conditional,
        alwaysNull: _alwaysNull,
        lostNull: _lostNull,
        ...rest
      } = c
      return { ...rest, nullable: false }
    }
    // the data's own NULLs stay, the outer joins' do not
    if (c.joinNull === undefined || !c.joinNull.every((j) => facts.joins.has(j))) return c
    const { joinNull: _joinNull, queryNull: _queryNull, own, ...rest } = c
    return own ? { ...rest, ...own } : rest
  }
  return mapColumns(scope, prove)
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

/**
 * PostgreSQL's FigureColname, for the names an enclosing query can refer to: the name an expression gives its column and
 * how strongly. A weak name (strength 1: a cast's type name, `case`) gives way to the stronger one of the expression
 * it wraps, as a cast of a cast takes the name of the first (`x::text::varchar` is `x`) and never of its target type, and
 * a cast of a function call keeps the function's name.
 */
function figureName(node: Node): { name?: string; strength: number } {
  const kind = Object.keys(node ?? {})[0]
  const n = node?.[kind!]
  const strong = (name: string) => ({ name, strength: 2 })
  switch (kind) {
    case 'ColumnRef': {
      // the last field that is a name: a star names nothing
      const last = [...(n.fields ?? [])].reverse().find((f: Node) => f.String)
      return last ? strong(last.String.sval) : { strength: 0 }
    }
    case 'A_Indirection': {
      const last = [...(n.indirection ?? [])].reverse().find((f: Node) => f.String)
      return last ? strong(last.String.sval) : figureName(n.arg)
    }
    case 'FuncCall': {
      const names = strings(n.funcname)
      return strong(names[names.length - 1] ?? '?column?')
    }
    case 'A_Expr':
      return n.kind === 'AEXPR_NULLIF' ? strong('nullif') : { strength: 0 }
    case 'TypeCast': {
      const inner = figureName(n.arg)
      if (inner.strength <= 1 && n.typeName) {
        const names = strings(n.typeName.names)
        return { name: names[names.length - 1], strength: 1 }
      }
      return inner
    }
    case 'CollateClause':
      return figureName(n.arg)
    case 'GroupingFunc':
      return strong('grouping')
    case 'SubLink': {
      if (n.subLinkType === 'EXISTS_SUBLINK') return strong('exists')
      if (n.subLinkType === 'ARRAY_SUBLINK') return strong('array')
      if (n.subLinkType !== 'EXPR_SUBLINK') return { strength: 0 }
      // the name of the subquery's one column, which is the first column of its leftmost query
      let sub = n.subselect?.SelectStmt
      while (sub?.larg) sub = sub.larg
      if (sub?.valuesLists?.length) return strong('column1')
      const first = sub?.targetList?.[0]?.ResTarget
      // PostgreSQL names the column by the target it transformed, and a star is expanded first: the name is the first
      // column it expands to, which the tracer does not resolve here. The star's relation (`r` of `r.*`) is no column's
      // name, and the name it gave could bind an outer `r` (a parameter) to this column. The column is unnamed
      // (`?column?`, which no unquoted name binds), a precision loss: a filter on the column the star expands to proves
      // nothing. An explicit alias is read as before
      if (first && !first.name && (starRef(first.val) || expandsRow(first.val)))
        return strong('?column?')
      return strong(first ? first.name || figureName(first.val).name || '?column?' : '?column?')
    }
    case 'CaseExpr': {
      const inner = figureName(n.defresult)
      return inner.strength <= 1 ? { name: 'case', strength: 1 } : inner
    }
    case 'A_ArrayExpr':
      return strong('array')
    case 'RowExpr':
      return strong('row')
    case 'CoalesceExpr':
      return strong('coalesce')
    case 'MinMaxExpr':
      return strong(n.op === 'IS_LEAST' ? 'least' : 'greatest')
    case 'SQLValueFunction':
      // CURRENT_TIME(3) is `current_time`
      return strong(
        String(n.op)
          .replace(/^SVFOP_/, '')
          .replace(/_N$/, '')
          .toLowerCase()
      )
    case 'XmlExpr':
    case 'XmlSerialize':
      // named by an XML function: no name the tracer reads, and no weaker name may replace it
      return strong('?column?')
    default:
      return { strength: 0 }
  }
}

function figureColname(node: Node): string {
  return figureName(node).name ?? '?column?'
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
  /**
   * The casts that are a function with a user type on a side, by `typeKey` of each side. A side the tracer cannot read is
   * open (`undefined`): the cast is taken to be from, or to, any type. `undefined` itself: not acquired
   */
  functionCasts: readonly IndexedCast[] | undefined
  /** Every cast with a user type on a side, whatever its method (`functionCasts` are some of them). `undefined`: not acquired */
  casts: readonly IndexedCast[] | undefined
  /** The operators `=` outside `pg_catalog` by `typeKey` of each side, `undefined` for one that may be any type. Absent: not acquired */
  userEqualities: readonly IndexedCast[] | undefined
  /** The array type of each user type the catalog links to its element, by `typeKey` of the array type: the element's array */
  arrays: ReadonlyMap<string, ExactType>
}

/** A cast by `typeKey` of its sides, `undefined` for one the tracer cannot read */
interface IndexedCast {
  source: string | undefined
  target: string | undefined
}

const indexCache = new WeakMap<TraceCatalog, CatalogIndex>()

const indexed = (casts: readonly { source?: string; target?: string }[] = []): IndexedCast[] =>
  casts.map((c) => {
    const [source, target] = [exactOf(c.source), exactOf(c.target)]
    return { source: source && typeKey(source), target: target && typeKey(target) }
  })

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
      functionCasts: catalog.casts && indexed(catalog.casts.filter((c) => c.method === 'f')),
      casts: catalog.casts && indexed(catalog.casts),
      userEqualities:
        catalog.userEqualities &&
        indexed(catalog.userEqualities.map((o) => ({ source: o.left, target: o.right }))),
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
  // a domain the catalog lists with a base it does not read ends the chain unread
  let unread = false
  const chain = domainChain(type, typeKey, (t) => {
    if (t.schema === 'pg_catalog') return undefined
    const base = index.domains.get(typeKey(t))
    if (base === null) unread = true
    return base ?? undefined
  })
  const last = chain[chain.length - 1]!
  if (unread || (last.schema !== 'pg_catalog' && index.domains.has(typeKey(last)))) return undefined
  if (last.schema === 'pg_catalog') return last
  // a type no list of the catalog has may be a domain it does not tell of
  return index.listed === undefined || index.listed.has(typeKey({ ...last, dims: 0 }))
    ? last
    : undefined
}

/**
 * `v` without the NULLs the query makes of it (`queryNull`, `alwaysNull`): a value the conversion it is read through may
 * map NULL to, or a selection may leave out, which is no NULL of the result. The copy that a proof of an outer join's
 * match restores (`own`) is one of them: it would bring the NULL back.
 */
function withoutNulls<T extends Verdict>(v: T): T {
  const {
    queryNull: _queryNull,
    conditional: _conditional,
    alwaysNull: _alwaysNull,
    own: _own,
    ...rest
  } = v
  // the column stays the query's NULL where it was one, whatever stored column it is: `lostNull` says so, for the
  // columns of a row or an arm that sum up what is NULL together (`unknownNull`)
  const lost = v.queryNull !== undefined || v.alwaysNull === true || v.lostNull === true
  return (lost ? { ...rest, lostNull: true } : rest) as T
}

/** A bare NULL or string literal: it has no type until the conversion it is read through gives it one */
const undecided = (v: Pick<Verdict, 'type' | 'exact'>): boolean =>
  v.type === UNKNOWN && v.exact === undefined

/**
 * Whether a cast function of a user (`CatalogIndex.functionCasts`, or `casts` of any method) may be the conversion from
 * `source` to `target`, the types a domain is over (`baseType`) or `undefined` where the tracer cannot read the type: such
 * a type stands for any type on its side, as an unreadable side of a listed cast does.
 */
function castMayApply(
  index: CatalogIndex,
  source: ExactType | undefined,
  target: ExactType | undefined,
  casts: readonly IndexedCast[] | undefined = index.functionCasts
): boolean {
  // casts not acquired: none is known not to exist
  if (casts === undefined) return true
  const [s, t] = [source && typeKey(source), target && typeKey(target)]
  return casts.some(
    (c) =>
      (s === undefined || c.source === undefined || c.source === s) &&
      (t === undefined || c.target === undefined || c.target === t)
  )
}

/**
 * What a value keeps when PostgreSQL converts it to the exact type `to` (a set operation, a VALUES column, a COALESCE or a
 * CASE reads its inputs through the conversion to its common type, and a routine its output through the one to the type it
 * declares). One rule for every conversion, from what the tracer knows of the value (its `exact` type, else the built-in
 * `type` that says no modifier):
 *
 * - `identity`: the value is the one it was, so what says which one it is holds (`source`, `via`): both types are known
 *   and the same one, a target with no modifier changing nothing;
 * - `transparent`: the conversion keeps NULL as NULL and a value as a value, so what only says when the value is NULL
 *   holds (the NULLs the query makes, `nullable: false`, and the outer joins whose match recovers a value, which cross
 *   together): identity, or both types known and no cast function of a user can be the conversion (`castMayApply`; a
 *   cast between two `pg_catalog` types never is one). A bare NULL or literal has no type until it is converted, and its
 *   NULL is the result's;
 * - `keepsNonNull`: a value that is not NULL is not after the conversion: transparent, or no cast function of a user can
 *   be the conversion (a type the tracer does not read matches any type, so it cannot tell). That function may return NULL
 *   for a value that is not.
 *
 * A conversion that is none of these reads the value as converted: the NULLs it makes are no longer told of (a refusal
 * missed, never a value proven that PostgreSQL can make NULL).
 */
function crossing(
  index: CatalogIndex,
  v: Pick<Verdict, 'type' | 'exact'>,
  to: ExactType | undefined
): { identity: boolean; transparent: boolean; keepsNonNull: boolean } {
  const from = v.exact ?? exactOfType(v.type).exact
  const identity =
    from !== undefined &&
    to !== undefined &&
    typeKey(from) === typeKey(to) &&
    (to.modifier === '' || to.modifier === from.modifier)
  if (identity || undecided(v)) return { identity, transparent: true, keepsNonNull: true }
  const [source, target] = [from && baseType(index, from), to && baseType(index, to)]
  const mayCall = castMayApply(index, source, target)
  const transparent =
    source !== undefined &&
    target !== undefined &&
    ((source.schema === 'pg_catalog' && target.schema === 'pg_catalog') || !mayCall)
  return { identity, transparent, keepsNonNull: transparent || !mayCall }
}

/**
 * `v` as the conversion to the exact type `to` leaves it (`crossing`): itself for an identity. Else without what says
 * which value it is, and, unless the conversion is transparent, without the NULLs the query makes of it and the outer
 * joins that recover it (a value that a conversion may map NULL to is no NULL of the result, and the join facts say when
 * a NULL it was is one). A value that was not NULL is nullable where a cast function may convert it.
 */
function cross<T extends Verdict>(index: CatalogIndex, v: T, to: ExactType | undefined): T {
  const { identity, transparent, keepsNonNull } = crossing(index, v, to)
  if (identity) return v
  const { source: _source, via: _via, ...converted } = v
  if (transparent) return converted as T
  const { guarded: _guarded, joinNull: _joinNull, own: _own, ...plain } = converted
  const read = withoutNulls(plain as T)
  return v.nullable || keepsNonNull
    ? read
    : { ...read, nullable: true, reason: 'converted by a cast function that may return NULL' }
}

class Run {
  /** Traced views, shared by every reference within one `trace` call. */
  private readonly views = new Map<string, Promise<Col[]>>()
  /** The views whose query is positively known to return its rows (`Rel.rows`), by key: known once `relationCols` has read them */
  private readonly rowViews = new Set<string>()
  /** The SELECTs, VALUES lists and set operations positively known to return their rows (`Run.returnsRows`) */
  private readonly rowsStmts = new WeakSet<Node>()
  /** The views whose query can return no row for some data (`mayBeEmpty`), by `relationKey` */
  private readonly emptyViews = new Set<string>()
  private columnIds = 0
  private joinIds = 0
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

  /**
   * Whether the query returns exactly one row for any data (a query without FROM or WHERE, an ungrouped aggregate: a
   * VALUES list guarantees only its first), so that the first row a function that returns one value or row consumes is
   * the only one, and a NULL the query makes of it is the call's
   */
  returnsOneRow(select: Node): boolean {
    return this.rowGuarantee(select) !== undefined && !select.valuesLists?.length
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
      const cols = this.setOperation(op, left, right)
      // The rows the evidence of the columns is in are returned only where the operation is known to keep them. An arm
      // that is not known to return its rows has no evidence left (`simple`), so each rule asks for what it keeps:
      //  - UNION returns every row of its arms, so the evidence of one arm that returns its own is returned;
      //  - INTERSECT returns the rows both arms have: both must return theirs, and one tuple must be in both. The tracer
      //    follows the columns one by one, which is no tuple (`VALUES (NULL, 1), (1, NULL) INTERSECT SELECT NULL, NULL`
      //    returns none though each column meets), so only a single column is one: the NULL it has in the row of one arm is
      //    in the row of the intersection where the other arm can have the same value there (`meets`: `SELECT 1 INTERSECT
      //    SELECT 2` returns none). A precision loss, accepted: the several columns of the tuple both arms have;
      //  - EXCEPT returns the rows of the left arm that the right arm has not: a column that keeps a NULL says it
      //    (`setOperation`: the right arm cannot have that NULL), and no other is known to return any row.
      const [leftRows, rightRows] = [this.returnsRows(stmt.larg), this.returnsRows(stmt.rarg)]
      const rows =
        op === 'SETOP_UNION'
          ? leftRows || rightRows
          : op === 'SETOP_INTERSECT'
            ? leftRows && rightRows && left.length === 1 && meets(left[0]!, right[0]!)
            : leftRows && cols.some((c) => c.queryNull !== undefined || c.alwaysNull === true)
      if (rows && !(stmt.limitCount || stmt.limitOffset)) this.rowsStmts.add(stmt)
      return this.selected(stmt, rows ? cols : cols.map(withoutNulls))
    }
    if (stmt.valuesLists?.length) {
      const guarantee = await this.guaranteesRow(stmt, EMPTY, inner)
      if (guarantee) this.guarantees.set(stmt, guarantee)
      const cols = await this.values(stmt, inner)
      // a VALUES list lists at least one row, and every row of it is returned
      if (!(stmt.limitCount || stmt.limitOffset)) this.rowsStmts.add(stmt)
      return this.selected(stmt, cols)
    }
    // an arm that is no set operation has its own LIMIT too: `(SELECT NULL LIMIT 0)` leaves none of its rows to the union.
    // A SELECT that is no arm keeps what it had (the residual of `s77_limited_outer_join`)
    const cols = await this.simple(stmt, inner, arm)
    return arm ? this.selected(stmt, cols) : cols
  }

  /**
   * `cols`, the columns of a set operation, a VALUES list or an arm of a set operation, as `stmt`'s own LIMIT, OFFSET or
   * FETCH leaves them. The NULL a column has in the rows of one arm or one row is the query's only where that row is
   * returned, and the selection may leave it out (the sort that goes with it can put it last): the column is as nullable
   * as it was, and no NULL of the query is left to refuse a declaration with. `guaranteesRow` reads the same clauses.
   * The columns a derived table or a CTE exports are such columns whatever its query is: the outer query reads the rows
   * the LIMIT kept.
   */
  private selected(stmt: Node, cols: Col[]): Col[] {
    return stmt.limitCount || stmt.limitOffset ? cols.map(withoutNulls) : cols
  }

  /**
   * Whether `stmt` is positively known to return its rows, for some data: the rows the columns it exports carry a NULL of
   * the query in. Nothing says it by default (`rowsStmts` holds the ones the tracer established): a selection (LIMIT,
   * OFFSET, FETCH), an input that returns no row (a function in FROM, a sampled table, a materialized view, an input
   * that could not be read), a filter that reads no data or that no stored column decides, a call that may return a set,
   * a DISTINCT ON, or an intersection or a difference that no tuple of the arms is known to survive is not known to.
   */
  returnsRows(stmt: Node): boolean {
    return this.rowsStmts.has(stmt)
  }

  /**
   * The columns of a set operation, one way for every operation: an arm says what it does as it reaches the common type
   * (`cross`). UNION: every arm must prove it. INTERSECT: any arm may. EXCEPT: the left arm decides, and
   * the rows are some of its.
   */
  private setOperation(op: string, left: Col[], right: Col[]): Col[] {
    if (left.length !== right.length) {
      throw new Unsupported('the arms of a set operation have different column counts')
    }
    // the arms are coerced to one type and modifier (`commonExact`: an untyped literal or NULL takes the type of the
    // other, and is `text` where neither has one)
    const common = left.map((arm, i) => commonTyped(this.catalog, [arm, right[i]!]))
    // the column's own id is the range table entry's
    const read = (cols: Col[]) =>
      cols.map(({ id: _id, ...col }, i) => cross(this.catalog, col, common[i]!.exact))
    const [lefts, rights] = [read(left), read(right)]
    // an arm has the NULLs of the query in one row where it makes the NULL of every column that either arm does. A column
    // counts by what its arms made before the conversion: where the conversion lost its NULLs (`cross`) the arm cannot
    // be said to have them in one row, and its other columns' NULLs stay conditional (a refusal missed, never a valid
    // declaration refused). So do a column that is nullable for no reason the tracer reads (`unknownNull`): the NULL of
    // a CASE the conversion made no longer evidence is in some row of its arm. A precision loss, accepted
    const made = (i: number) =>
      [left[i]!, right[i]!].some((c) => c.queryNull || c.alwaysNull || unknownNull(c))
    const nulls = (cols: Verdict[]) => cols.every((c, i) => !made(i) || nullInRow(c))
    const together = nulls(lefts) || nulls(rights)
    return left.map((arm, i): Col => {
      const { type, ...shared } = common[i]!
      const typed = { ...(type === undefined ? {} : { type: settle(type) }), ...shared }
      const [l, r] = [lefts[i]!, rights[i]!]
      const source = sameSource(l.source, r.source)
      const via = sameSource(l.via, r.via)
      switch (op) {
        case 'SETOP_UNION': {
          const isNullable = l.nullable || r.nullable
          const reason = (l.nullable ? l.reason : r.reason) ?? 'nullable in a UNION arm'
          const own = l.queryNull ?? r.queryNull
          // the NULLs the query makes are a CASE's condition's where the arms that make any have them so, and where no
          // arm has them in one row: the NULLs of two columns are one NULL only where one row of the union has both
          const conditional =
            ((!l.queryNull || l.conditional) && (!r.queryNull || r.conditional)) || !together
          return {
            name: arm.name,
            nullable: isNullable,
            ...(isNullable ? { reason } : {}),
            ...(own ? { queryNull: own } : {}),
            ...(own && !(l.alwaysNull && r.alwaysNull) && conditional
              ? { conditional: true as const }
              : {}),
            ...(l.alwaysNull && r.alwaysNull ? { alwaysNull: true as const } : {}),
            ...(isNullable && (l.lostNull || r.lostNull) ? { lostNull: true as const } : {}),
            ...(source ? { source } : {}),
            ...(via ? { via } : {}),
            ...typed,
          }
        }
        case 'SETOP_INTERSECT': {
          const isNullable = l.nullable && r.nullable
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
            ...(isNullable ? { reason: l.reason ?? 'nullable in every INTERSECT arm' } : {}),
            ...(own ? { queryNull: own } : {}),
            ...(own && !sure && (l.conditional || r.conditional)
              ? { conditional: true as const }
              : {}),
            ...(sure ? { alwaysNull: true as const } : {}),
            ...(isNullable && (l.lostNull || r.lostNull) ? { lostNull: true as const } : {}),
            ...(source ? { source } : {}),
            ...(via ? { via } : {}),
            ...typed,
          }
        }
        default: {
          // a NULL the query makes is one of the rows of the left arm, which the right arm removes where it has the row
          // too: a NULL in the right arm's column can be that row's, so only a column that cannot be NULL leaves it (and
          // the copy of the column's own that a proof of a match restores with it)
          const {
            type: _type,
            exact: _exact,
            queryNull,
            conditional,
            own,
            alwaysNull,
            ...column
          } = l
          const keeps = queryNull !== undefined && !r.nullable
          return {
            ...column,
            ...(keeps ? { queryNull } : {}),
            ...(keeps && conditional ? { conditional } : {}),
            ...(keeps && own ? { own } : {}),
            ...(keeps && alwaysNull ? { alwaysNull } : {}),
            ...(!keeps && (queryNull !== undefined || alwaysNull)
              ? { lostNull: true as const }
              : {}),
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
    // an item that is a star spreads over the columns of a row (`VALUES (rel.*, 1)`), and `width` counts it as one
    if (rows.some((row) => row.some((item) => expandsRow(item) || starRef(item))))
      throw new Unsupported('cannot expand * in a VALUES list')
    const columns: {
      column: ReturnType<typeof commonTyped>
      verdicts: Verdict[]
      read: Verdict[]
    }[] = []
    for (let i = 0; i < width; i++) {
      const verdicts: Verdict[] = []
      for (const row of rows) verdicts.push(await this.expr(row[i], EMPTY, ctx, NO_GROUPING))
      // the rows are coerced to one type and modifier (`commonExact`), and each row is read through that conversion
      const column = commonTyped(this.catalog, verdicts)
      columns.push({
        column,
        verdicts,
        read: verdicts.map((v) => cross(this.catalog, v, column.exact)),
      })
    }
    // the NULL of a column is in its row: the NULLs of two columns are one NULL only where a row has both. A column counts
    // by the NULLs its rows made before the conversion: where it lost them (`cross`) no row of it is a NULL row, and the
    // NULLs of the other columns stay conditional (a refusal missed, never a valid declaration refused). So do a column
    // whose NULL nothing reads (`unknownNull`). A precision loss, accepted
    const made = columns.filter(({ verdicts }) =>
      verdicts.some((v) => v.queryNull || v.alwaysNull || unknownNull(v))
    )
    const nullRow = rows.some((_, r) => made.every(({ read }) => nullInRow(read[r]!)))
    return columns.map(({ column, read }, i): Col => {
      const bad = read.find((v) => v.nullable)
      const own = read.find((v) => v.queryNull)?.queryNull
      const alwaysNull = read.every((v) => v.alwaysNull)
      const { type, ...common } = column
      const typed = { ...(type === undefined ? {} : { type: settle(type) }), ...common }
      return {
        name: `column${i + 1}`,
        nullable: !!bad,
        ...(bad ? { reason: bad.reason } : {}),
        ...(own ? { queryNull: own } : {}),
        ...(own && !alwaysNull && (!nullRow || read.every((v) => !v.queryNull || v.conditional))
          ? { conditional: true as const }
          : {}),
        ...(alwaysNull ? { alwaysNull: true as const } : {}),
        ...(bad && read.some((v) => v.lostNull) ? { lostNull: true as const } : {}),
        ...typed,
      }
    })
  }

  private async simple(stmt: Node, ctx: Ctx, arm: boolean): Promise<Col[]> {
    let scope = EMPTY
    for (const item of stmt.fromClause ?? [])
      scope = concat(scope, await this.fromItem(item, ctx, scope))

    const guarantee = await this.guaranteesRow(stmt, scope, ctx)
    if (guarantee) this.guarantees.set(stmt, guarantee)

    // Whether the rows of every input are positively known to be returned (`returnsRows`): the NULLs the query makes of
    // its columns are the query's only in rows that are
    let rows = scope.rels.every((r) => r.rows === true)

    // A WHERE whose conjuncts reject the NULLs of a column proves it non-null in the rows that remain, and says the
    // outer joins that column guards matched. Whether it keeps the rows the NULLs of the query are in is read from the
    // columns as they enter it: the facts it holds are the rows that remain, and the NULL of another column is in a row
    // the predicate may have removed (`keepsRows`)
    if (stmt.whereClause) {
      rows &&= this.keepsRows(stmt.whereClause, scope)
      if (!ctx.predicatesUnenforced)
        scope = assume(scope, await this.nonNullWhenTrue(stmt.whereClause, scope, ctx))
    }

    // GROUPING SETS, ROLLUP and CUBE make a boundary: a set leaves out the items it does not keep, so a column that reads
    // one is NULL in its rows, and the tracer follows none of that. Each column of the SELECT is only nullable, whatever
    // it is. A plain GROUP BY, DISTINCT, HAVING, ORDER BY and LIMIT never turn a column's NULLs into non-NULLs or the
    // reverse.
    const groupClause: Node[] = stmt.groupClause ?? []
    const boundary = groupClause.some((n: Node) => n.GroupingSet)
    const grouping: Grouping = { nonEmpty: groupClause.some(mentionsColumn) }
    const out: Col[] = []
    for (const target of stmt.targetList ?? []) {
      const rt = target.ResTarget
      const fields: Node[] | undefined = rt.val?.ColumnRef?.fields
      if (fields && fields[fields.length - 1]?.A_Star) {
        out.push(...this.star(fields, scope))
        continue
      }
      // `(expr).*` expands into the attributes of a row the tracer does not read: its width is not one column
      if (expandsRow(rt.val)) throw new Unsupported('cannot expand (expression).*')
      const verdict = await this.expr(rt.val, scope, ctx, grouping)
      out.push({
        name: rt.name || figureColname(rt.val),
        ...verdict,
        ...(verdict.type === undefined ? {} : { type: arm ? verdict.type : settle(verdict.type) }),
        // what nothing decided becomes `text` here, the exact type of a `text` value too
        ...(!arm && verdict.type === UNKNOWN && verdict.exact === undefined
          ? exactOfType('text')
          : {}),
      })
    }
    const cols = boundary ? out.map(opaque) : out
    // A NULL the query makes is a refusal's only in a row the query returns, and a SELECT is known to return one only
    // where nothing that decides it is unknown (`returnsRows`): every input returns its rows, no HAVING removes them or
    // selects among them (DISTINCT ON) or calls a function that may return a set (any call but an aggregate and a window
    // function: a row it generates none for is a row removed), and neither do the WHERE and the ON of an inner join
    // (`keepsRows`). Otherwise the columns are as nullable as they were and have no NULL of the query's (a refusal
    // missed, never a value proven). A precision loss, accepted: it withholds the refusal for an input a LIMIT leaves a
    // row (`SELECT NULL FROM (SELECT 1 LIMIT 1) q`), for an ungrouped aggregate that returns its row whatever the input,
    // for a filter that reads no data (`WHERE true AND false`), for a call that is no set (`lower(x)`), and for every
    // view the caller traced itself; a query that knew which rows an input keeps could recover them
    if (stmt.havingClause) rows &&= this.keepsRows(stmt.havingClause, scope)
    // DISTINCT ON keeps the first row of each group the sort puts first: the row a NULL is in may be the one it leaves out
    const distinctOn = (stmt.distinctClause ?? []).some((n: Node) => n && Object.keys(n).length > 0)
    if (rows && (boundary || distinctOn || (await this.callsSet(stmt, scope, ctx)))) rows = false
    if (!rows) return cols.map(withoutNulls)
    if (!(stmt.limitCount || stmt.limitOffset)) this.rowsStmts.add(stmt)
    return cols
  }

  /**
   * Whether the rows a WHERE, a HAVING or the ON of an inner join lets through are known to be some of the rows that the
   * columns' NULLs are in, for some data. `scope` is read as the columns enter the predicate, before the facts it holds
   * are assumed: a column that carries a NULL of the query is rejected in the rows that NULL is in (the outer join's
   * NULL-extended rows, a CASE without a value), and the facts that remove the evidence of that column leave the NULL
   * another column has in the row it was in. Each conjunct must be decided by the data, and by stored columns alone
   * (`readsStoredData`): one that reads none is the same for any data (`WHERE false` returns no row, `WHERE true` removes
   * none) and is not evaluated here, except the constant `true`, and one that reads the columns of a VALUES list, a
   * constant or an expression selects among rows that no data changes. And no conjunct may read a column that carries a
   * NULL of the query, nor one whose NULL the tracer lost: the predicate that no rule of the tracer reads
   * (`nonNullWhenTrue`: an operator or a conversion whose type it lost) may be one that rejects exactly those rows. The
   * two that keep them are the test that selects them (`col IS NULL` of a stored column: the anti-join) and an `OR` one of
   * whose operands keeps them (`a.id IS NOT NULL OR o.id = 3` keeps the row of `o` that no `a` matched). Whether the
   * conjuncts can all hold in one row is not asked (`WHERE o.id = 1 AND o.id = 2` returns none whatever the data): a
   * contradictory filter, the contrived edge the tracer does not model anywhere. A precision loss, accepted: the evidence
   * of a column that is not read is withheld with the one that is (`WHERE i.id IS NOT NULL` over the outer join that made
   * `i.id` NULL)
   */
  private keepsRows(quals: Node, scope: Scope): boolean {
    return conjuncts(quals).every((conjunct) => this.keeps(conjunct, scope))
  }

  private keeps(node: Node, scope: Scope): boolean {
    if (node?.A_Const?.boolval?.boolval === true) return true
    if (!readsData(node)) return false
    const or = node?.BoolExpr?.boolop === 'OR_EXPR'
    if (or) return (node.BoolExpr.args ?? []).some((arg: Node) => this.keeps(arg, scope))
    const and = node?.BoolExpr?.boolop === 'AND_EXPR'
    if (and) return (node.BoolExpr.args ?? []).every((arg: Node) => this.keeps(arg, scope))
    const test = node?.NullTest
    if (test?.nulltesttype === 'IS_NULL' && test.arg?.ColumnRef) {
      const found = this.findColumn(scope, strings(test.arg.ColumnRef.fields))
      // a column that is never NULL has no row to select; a stored one that is NULL in some rows selects exactly those
      if (typeof found === 'object') return found.nullable && found.source !== undefined
    }
    return this.readsStoredData(node, scope)
  }

  /**
   * Whether every column or row `node` names is a stored column that carries no NULL of the query (`Col.queryNull`,
   * `alwaysNull`), a subquery's included: the rows it lets through are the data's choice, and the NULL of any other
   * column is in a row the data can choose. A column with no `source` (a VALUES list's, a constant's, an expression's, a
   * set operation's of arms that read different columns) has the values the query gave it, whatever the data holds
   */
  private readsStoredData(node: Node, scope: Scope): boolean {
    const stored = (c: Col): boolean =>
      c.source !== undefined && !carriesQueryNull(c) && !c.lostNull
    return columnRefs(node).every((ref) => {
      const fields: Node[] = ref.fields ?? []
      const names = strings(fields)
      if (fields[fields.length - 1]?.A_Star) {
        const rels = names.length === 1 ? scope.rels : [this.findRel(scope, names.slice(0, -1))]
        return rels.every((r) => r?.cols?.every(stored) ?? false)
      }
      const found = this.findColumn(scope, names)
      if (typeof found === 'object') return stored(found)
      // a name that is no column may be a row of an entry (`WHERE r IS NOT NULL`)
      if (found !== undefined) return false
      const rel = this.findRel(scope, names)
      return rel === undefined || (rel.cols?.every(stored) ?? false)
    })
  }

  /**
   * Whether the target list, the sort, DISTINCT ON or a window of `stmt` calls a function that may return a set. A call
   * that does turns a row into as many as its set has elements, and into none where the set is empty: the row a NULL is in
   * can be the one that leaves (`generate_series(1, n)` of a row where `n` is 0), whether or not the arguments read data.
   * The tracer does not know which functions return sets, so every call is one but a builtin aggregate and a window
   * function, which return the one value of their group. A precision loss, accepted: a call that is no set (`lower(x)`,
   * `now()`) withholds the NULLs of its query too.
   */
  private async callsSet(stmt: Node, scope: Scope, ctx: Ctx): Promise<boolean> {
    const found = { set: false }
    await this.scanForCalls(
      [stmt.targetList, stmt.sortClause, stmt.distinctClause, stmt.windowClause],
      scope,
      ctx,
      found
    )
    return found.set
  }

  private async scanForCalls(
    node: Node,
    scope: Scope,
    ctx: Ctx,
    found: { set: boolean }
  ): Promise<void> {
    if (node === null || typeof node !== 'object' || found.set) return
    if (Array.isArray(node)) {
      for (const item of node) await this.scanForCalls(item, scope, ctx, found)
      return
    }
    // a subquery is its own query level: only its test expression belongs to this one
    if ('SubLink' in node) return this.scanForCalls(node.SubLink.testexpr, scope, ctx, found)
    if ('FuncCall' in node) {
      const call = node.FuncCall
      if (!call.over && !(await this.isBuiltinAggregate(call, scope, ctx))) {
        found.set = true
        return
      }
    }
    for (const value of Object.values(node)) await this.scanForCalls(value, scope, ctx, found)
  }

  /**
   * Why a SELECT or a VALUES list returns a row for any data (`undefined` when it can return none): the one decision
   * every conclusion that assumes a row rests on (the result of a function, a scalar subquery). Nothing may remove or
   * multiply rows (a set operation, LIMIT, OFFSET, GROUP BY, HAVING), and either the query has no FROM and no WHERE
   * (one row), or it is an ungrouped aggregate query (an aggregate in the target list: one row even over an empty
   * input), or it is a VALUES list. A function call that is no builtin aggregate in the target list, the sort, DISTINCT
   * ON or a window (which can be set-returning, or a window function) gives no guarantee: a set-returning function
   * there can return no row, and then no row is left. So does anything else that calls a function of a user: an
   * operator of any kind that is no `pg_catalog` one, and a name in functional notation (`rel.f`, `(expr).f`).
   */
  private async guaranteesRow(stmt: Node, scope: Scope, ctx: Ctx): Promise<string | undefined> {
    if ((stmt.op ?? 'SETOP_NONE') !== 'SETOP_NONE' || stmt.limitCount || stmt.limitOffset)
      return undefined
    const hidden = { aggregates: 0, other: false }
    await this.scanForAggregates(
      [stmt.sortClause, stmt.distinctClause, stmt.windowClause],
      scope,
      ctx,
      hidden
    )
    if (hidden.other) return undefined
    if (stmt.valuesLists?.length) return 'VALUES lists at least one row'
    if (stmt.groupClause?.length || stmt.havingClause) return undefined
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
   * Whether a scalar subquery yields exactly one row whose only value is an EXISTS, which is true or false: it returns a
   * row (`guaranteesRow`) and has no FROM to multiply it, so the subquery is never NULL.
   */
  private async selectsOnlyExists(subselect: Node, scope: Scope, ctx: Ctx): Promise<boolean> {
    const s = subselect?.SelectStmt
    return (
      s !== undefined &&
      !s.fromClause?.length &&
      !s.valuesLists?.length &&
      s.targetList?.length === 1 &&
      s.targetList[0].ResTarget?.val?.SubLink?.subLinkType === 'EXISTS_SUBLINK' &&
      // the enclosing query is the scope of the names its sort and window read
      (await this.guaranteesRow(s, EMPTY, { ...ctx, outer: [scope, ...ctx.outer] })) !== undefined
    )
  }

  /**
   * Counts the builtin aggregates of a target expression and notes any other function call, which could be set
   * returning: a call of one, an operator of a user (any A_Expr kind), a name in functional notation. A subquery is its
   * own query level: only its test expression belongs to this one. The arguments of an aggregate cannot call a
   * set-returning function.
   */
  private async scanForAggregates(
    node: Node,
    scope: Scope,
    ctx: Ctx,
    found: { aggregates: number; other: boolean },
    inCase = false
  ): Promise<void> {
    if (node === null || typeof node !== 'object' || found.other) return
    if (Array.isArray(node)) {
      for (const item of node) await this.scanForAggregates(item, scope, ctx, found, inCase)
      return
    }
    if ('SubLink' in node) {
      return this.scanForAggregates(node.SubLink.testexpr, scope, ctx, found, inCase)
    }
    if ('FuncCall' in node) {
      if (await this.isBuiltinAggregate(node.FuncCall, scope, ctx)) found.aggregates++
      else found.other = true
      return
    }
    // PostgreSQL refuses a set-returning call anywhere in a CASE or a COALESCE (`parse_expr.c`): what is spelled there
    // is not one, whatever it resolves to
    if (
      !inCase &&
      (('A_Expr' in node && !onlyBuiltinOperators(ctx, node.A_Expr)) ||
        ('ColumnRef' in node && this.mayCallFunction(node.ColumnRef, scope, ctx)) ||
        ('A_Indirection' in node && node.A_Indirection.indirection?.some((i: Node) => i.String)))
    ) {
      found.other = true
      return
    }
    const inside = inCase || 'CaseExpr' in node || 'CoalesceExpr' in node
    for (const value of Object.values(node))
      await this.scanForAggregates(value, scope, ctx, found, inside)
  }

  /**
   * Whether a qualified name is a call of a function in functional notation (`rel.f` is `f(rel)`): it names no column
   * of the query or of an enclosing one, and is no `function.parameter`. `rel.*` is no call.
   */
  private mayCallFunction(ref: Node, scope: Scope, ctx: Ctx): boolean {
    const fields: unknown[] = (ref.fields ?? []).map((f: Node) => f.String?.sval)
    if (fields.length < 2 || fields.some((f) => typeof f !== 'string')) return false
    const names = fields as string[]
    if (names.length === 2 && ctx.functionName === names[0] && ctx.params.includes(names[1]!))
      return false
    return [scope, ...ctx.outer].every((candidate) => {
      const found = this.findColumn(candidate, names)
      return found === undefined || found === 'open'
    })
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
    // a sample reads some pages of the table (`TABLESAMPLE SYSTEM (0)` reads none): its columns are the table's, and its
    // rows are not known to be returned. A precision loss, accepted
    if (node.RangeTableSample) {
      const sampled = await this.fromItem(
        { RangeVar: node.RangeTableSample.relation?.RangeVar },
        ctx,
        acc
      )
      return withoutRows(sampled)
    }
    if (node.JoinExpr) return this.joinExpr(node.JoinExpr, ctx, acc)
    if (node.RangeSubselect) {
      const rs = node.RangeSubselect
      const alias: string = rs.alias?.aliasname ?? ''
      const sub = rs.subquery?.SelectStmt
      if (!sub) return this.single(alias, null, undefined, undefined, true)
      const subCtx = rs.lateral ? { ...ctx, outer: [acc, ...ctx.outer] } : ctx
      // the columns a LIMIT, OFFSET or FETCH exports leave out the rows that made them NULL (`selected`)
      const cols = this.selected(sub, await this.select(sub, subCtx))
      return this.single(
        alias,
        rename(cols, strings(rs.alias?.colnames)),
        undefined,
        undefined,
        this.returnsRows(sub)
      )
    }
    if (node.RangeFunction) {
      const rf = node.RangeFunction
      const first = rf.functions?.[0]?.List?.items?.[0]?.FuncCall
      const alias: string = rf.alias?.aliasname ?? strings(first?.funcname).pop() ?? ''
      // The width of what a function returns is known where the query says it: a column definition list names every
      // column. An alias list renames the first columns only (`f() AS t(a)` over a function of two), and an unread
      // function has as many as it has: no width, so no position of what follows it can be followed (`SELECT t.*, 1`)
      const defined = (rf.coldeflist ?? []).map((n: Node) => n.ColumnDef?.colname ?? '')
      // Lateral and set-returning functions: whatever they return is nullable, and they may return no row (`generate_series(1,
      // 0)`): its rows are not known to be returned, as those of a relation the catalog does not list
      return this.single(
        alias,
        defined.length
          ? defined.map((name: string) => ({
              name,
              nullable: true,
              reason: 'column of a function in FROM',
            }))
          : null
      )
    }
    // any other item the tracer does not read (a table function such as XMLTABLE) may have no row either
    return this.single(node[Object.keys(node)[0]]?.alias?.aliasname ?? '', null)
  }

  private single(
    alias: string,
    cols: Col[] | null,
    schema?: string,
    plain?: boolean,
    rows?: boolean
  ): Scope {
    // the outer joins inside the entry are renumbered: they match per row of this entry alone, so a column of another
    // use of the same CTE or view must not recover through them
    const joins = new Map<number, number>()
    const renumber = (j: number): number => {
      let fresh = joins.get(j)
      if (fresh === undefined) joins.set(j, (fresh = ++this.joinIds))
      return fresh
    }
    const stamped =
      cols &&
      cols.map((c) => ({
        ...c,
        id: ++this.columnIds,
        ...(c.guarded ? { guarded: c.guarded.map(renumber) } : {}),
        ...(c.joinNull ? { joinNull: c.joinNull.map(renumber) } : {}),
      }))
    return {
      rels: [{ alias, schema, plain, ...(rows ? { rows: true as const } : {}), cols: stamped }],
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
    // Only what the tracer read and knows to return its rows is one that does (`Rel.rows`): a CTE or a view whose query
    // is, and a stored table. A CTE or view it cannot read, a relation the catalog does not list (a private view no
    // exposed relation reads) and one that is neither a table nor a view (a materialized view holds the rows of its last
    // refresh, which no data of the tables changes) are not. A precision loss, accepted
    let rows = false
    const cte = schemaName ? undefined : ctx.ctes.get(relname)
    if (cte) {
      cols = await this.cte(cte).catch((e) => {
        if (e instanceof Unsupported) return null
        throw e
      })
      rows = cols !== null && !!cte.query?.SelectStmt && this.returnsRows(cte.query.SelectStmt)
    } else {
      const found = this.findRelation(schemaName, relname)
      if (found) {
        schema = found.schema
        plain = found.kind === 'table'
        cols = await this.relationCols(found, ctx)
        rows =
          found.kind === 'table' ||
          (found.kind === 'view' && this.rowViews.has(relationKey(found.schema, found.name)))
      }
    }
    return this.single(
      alias ?? relname,
      cols && rename(cols, colAliases),
      alias ? undefined : schema,
      plain,
      rows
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
        // a view the tracer cannot read is not known to return its rows, as a CTE it cannot read is not (`rangeVar`)
        const unread = (reason: string): Col[] => this.opaque(rel, reason)
        if (ctx.viewStack.includes(key)) return unread(`view ${label} is part of a cycle`)
        // the columns of the view as the query reads them, each of them the view's column whatever its expression is
        const through = (cols: Col[]): Col[] =>
          cols.map((c) => ({
            ...c,
            via: { schema: rel.schema, relation: rel.name, column: c.name },
          }))
        const traced = Array.isArray(rel.traced) ? rel.traced : rel.traced?.columns
        if (traced && traced.length === rel.columns.length) {
          // a trace the caller already has does not say whether its query returns its rows: the view is not known to
          return through(
            rel.columns.map((c, i) => ({
              name: c.name,
              nullable: traced[i].nullable,
              ...(traced[i].nullable
                ? { reason: traced[i].reason ?? 'nullable in the traced view' }
                : {}),
              ...(traced[i].source ? { source: traced[i].source } : {}),
              ...declared(c.type),
            }))
          )
        }
        if (rel.definition === undefined) return unread(`view ${label} has no definition`)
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
      const viewCtx: Ctx = {
        ctes: new Map(),
        outer: [],
        params: [],
        viewStack: [...ctx.viewStack, key],
        predicatesUnenforced: rel.predicatesUnenforced === true,
        arrays: ctx.arrays,
        listed: ctx.listed,
      }
      const { select, cols: read } = await this.body(rel.definition as string, viewCtx)
      // the columns the view exports leave out what its LIMIT, OFFSET or FETCH removes, as a derived table's do
      if (this.returnsRows(select)) this.rowViews.add(key)
      if (this.stmtMayBeEmpty(select, viewCtx)) this.emptyViews.add(key)
      const cols = this.selected(select, read)
      if (cols.length !== rel.columns.length) {
        throw new Unsupported(
          `the definition returns ${cols.length} columns, the catalog lists ${rel.columns.length}`
        )
      }
      // the catalog's declared type of the view column, modifier included, not the traced expression's
      return rel.columns.map((c, i) => withDeclared({ ...cols[i], name: c.name }, c.type))
    } catch (e) {
      if (e instanceof Unsupported) {
        return this.opaque(rel, `view ${rel.schema}.${rel.name} could not be traced: ${e.message}`)
      }
      throw e
    }
  }

  // ---- WITH -----------------------------------------------------------------------------------------------------

  private withClause(wc: Node, ctx: Ctx): Map<string, CteEntry> {
    const map = new Map(ctx.ctes)
    // In a recursive WITH every CTE is visible to every member (PostgreSQL sorts them by dependency), the ones below a
    // member too. The member that reads one defined after it has the name of a sibling, never the relation of that name
    // the catalog lists, so every name is reserved by an entry the tracer cannot read (the query is none, which `cte`
    // leaves opaque) until its own is made. A precision loss: a forward reference is not traced, as a CTE it cannot read
    // is not
    if (wc.recursive) {
      for (const node of wc.ctes ?? []) {
        const name: string = node.CommonTableExpr.ctename
        map.set(name, {
          name,
          aliasNames: [],
          query: undefined,
          recursive: true,
          extended: false,
          ctx: { ...ctx, outer: [] },
        })
      }
    }
    for (const node of wc.ctes ?? []) {
      const cte = node.CommonTableExpr
      map.set(cte.ctename, {
        name: cte.ctename,
        aliasNames: strings(cte.aliascolnames),
        query: cte.ctequery,
        recursive: !!wc.recursive,
        extended: !!(cte.search_clause || cte.cycle_clause),
        // A CTE sees the ones before it, and in a recursive WITH the ones after it as unreadable. Lookups of its own name
        // are handled in `cte`.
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
    // SEARCH adds a column to the CTE, and CYCLE two (the mark and the path), after the columns of the query: a position
    // counted over the query's columns alone names another column than the one PostgreSQL does. The CTE is opaque, as one
    // of unknown columns is (a refusal and a proof missed)
    if (entry.extended) throw new Unsupported(`CTE ${entry.name} has a SEARCH or CYCLE clause`)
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
    return rename(this.selected(query, await this.select(query, ctx)), entry.aliasNames)
  }

  // ---- joins ----------------------------------------------------------------------------------------------------

  private async joinExpr(join: Node, ctx: Ctx, acc: Scope): Promise<Scope> {
    let left = await this.fromItem(join.larg, ctx, acc)
    let right = await this.fromItem(join.rarg, ctx, concat(acc, left))
    const type: string = join.jointype ?? 'JOIN_INNER'
    // An outer join returns a row for each row of the side it preserves, whether or not the other side returns any (a
    // `LEFT JOIN` over an empty side NULL-extends every row): the NULLs its nullable side makes are in the rows the
    // preserved side returns, so that side needs its rows known and the other does not. A FULL JOIN preserves both, each
    // NULL-extended by the rows of the other, so both do.
    const known = (scope: Scope): Scope => ({
      ...scope,
      rels: scope.rels.map((r) => ({ ...r, rows: true as const })),
    })
    const returns = (scope: Scope): boolean => scope.rels.every((r) => r.rows === true)
    if (type === 'JOIN_LEFT' && returns(left)) right = known(right)
    if (type === 'JOIN_RIGHT' && returns(right)) left = known(left)
    const matched = (preserved: Scope, nullable: Scope, item: Node): boolean =>
      this.alwaysMatches(join.quals, preserved, nullable, item, ctx)
    // one id per side, shared by all its columns: either its rows matched or the side is NULL-extended
    if (type === 'JOIN_FULL' || (type === 'JOIN_LEFT' && !matched(left, right, join.rarg)))
      right = nullify(
        right,
        `nullable side of a ${type.slice(5)} JOIN`,
        ++this.joinIds,
        this.mayBeEmpty(join.rarg, ctx)
      )
    if (type === 'JOIN_FULL' || (type === 'JOIN_RIGHT' && !matched(right, left, join.larg)))
      left = nullify(
        left,
        `nullable side of a ${type.slice(5)} JOIN`,
        ++this.joinIds,
        this.mayBeEmpty(join.larg, ctx)
      )

    let using: string[] = strings(join.usingClause)
    if (join.isNatural) {
      if (left.open || right.open)
        throw new Unsupported('NATURAL JOIN over a relation with unknown columns')
      const rightNames = new Set(right.visible.map((c) => c.name))
      using = left.visible.map((c) => c.name).filter((n) => rightNames.has(n))
    }

    // USING / NATURAL merge each shared column into one: the left value, the right one for a RIGHT JOIN, and
    // COALESCE of both (never provably non-null here) for a FULL JOIN. A column PostgreSQL converts is another value than
    // the one it came from: it is nullable where its side is, with no NULL the query made of it, no stored column it
    // is and no outer join that matched to recover it, and an id of its own so that a predicate on it proves it and
    // nothing else
    const merged: Col[] = using.map((name) => {
      const l = left.visible.find((c) => c.name === name)
      const r = right.visible.find((c) => c.name === name)
      if (type === 'JOIN_FULL') {
        const reason = 'merged column of a FULL JOIN'
        return { name, nullable: true, reason, id: ++this.columnIds }
      }
      const unresolved: Col = { name, nullable: true, reason: 'unresolved USING column' }
      const kept = (type === 'JOIN_RIGHT' ? r : l) ?? unresolved
      // both sides are coerced to one type and modifier, which is theirs only where they agree
      if (sameExact(l?.exact, r?.exact)) return kept
      const { type: common, ...exact } = l && r ? commonTyped(this.catalog, [l, r]) : {}
      // the value of the side the merge reads, converted: nullable where a cast function may make a NULL of it. An inner
      // join reads the side that needs no conversion where there is one (`buildMergedJoinVar`), so either of them: the
      // column is non-null only where both are
      const sides = type === 'JOIN_INNER' ? [l ?? unresolved, r ?? unresolved] : [kept]
      const converted = sides.map((side) => cross(this.catalog, side, exact.exact))
      const read: Verdict = converted.find((side) => side.nullable) ?? converted[0]!
      return {
        name,
        nullable: read.nullable,
        ...(read.reason === undefined ? {} : { reason: read.reason }),
        ...(common === undefined ? {} : { type: settle(common) }),
        ...exact,
        id: ++this.columnIds,
      }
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
    // The surviving rows of an inner join satisfy its ON; an outer join's ON keeps the rows of its preserved side. An ON
    // that is not known to keep the rows the NULLs are in leaves no entry known to return its rows (`keepsRows`). USING
    // and NATURAL have no ON in the tree but are the same filter, an equality of each merged column: not assumed (the
    // columns merge into one), and where a side's column carries a NULL of the query the equality rejects the very rows
    // that NULL is in, so no entry is known to return its rows then. A precision loss, accepted: the evidence of every
    // column is withheld, though only that of the rows the equality rejects is gone
    if (type === 'JOIN_INNER') {
      if (join.quals) {
        if (!this.keepsRows(join.quals, result)) result = withoutRows(result)
        if (!ctx.predicatesUnenforced)
          result = assume(result, await this.nonNullWhenTrue(join.quals, result, ctx))
      } else if (
        using.some((name) =>
          [left, right].some((side) =>
            side.visible.some((c) => c.name === name && carriesQueryNull(c))
          )
        )
      )
        result = withoutRows(result)
    }
    if (join.alias?.aliasname) {
      const cols = rename(result.visible, strings(join.alias.colnames))
      result = this.single(
        join.alias.aliasname,
        result.open ? null : cols,
        undefined,
        undefined,
        result.rels.every((r) => r.rows === true)
      )
    }
    return result
  }

  /**
   * Whether the FROM item `item` can return no row for some data, as the tracer reads it: a table (it can hold none), a
   * view, CTE or derived table whose query reads one and returns a row for no input alone (`stmtMayBeEmpty`), a join that
   * has no row where its side that decides it has none. A function in FROM, a sampled one, and what the tracer did not
   * read are not known to: the NULLs of an outer join over it are no refusal's (`nullify`)
   */
  private mayBeEmpty(item: Node, ctx: Ctx): boolean {
    if (item?.RangeTableSample)
      return this.mayBeEmpty({ RangeVar: item.RangeTableSample.relation?.RangeVar }, ctx)
    if (item?.RangeSubselect) {
      const sub = item.RangeSubselect.subquery?.SelectStmt
      return !!sub && this.stmtMayBeEmpty(sub, ctx)
    }
    if (item?.JoinExpr) {
      const [l, r] = [
        this.mayBeEmpty(item.JoinExpr.larg, ctx),
        this.mayBeEmpty(item.JoinExpr.rarg, ctx),
      ]
      switch (item.JoinExpr.jointype ?? 'JOIN_INNER') {
        case 'JOIN_LEFT':
          return l
        case 'JOIN_RIGHT':
          return r
        case 'JOIN_FULL':
          return l && r
        default:
          return l || r
      }
    }
    const range = item?.RangeVar
    if (!range) return false
    const cte = range.schemaname ? undefined : ctx.ctes.get(range.relname)
    if (cte) {
      // a recursive one reads itself
      return (
        !cte.recursive &&
        !!cte.query?.SelectStmt &&
        this.stmtMayBeEmpty(cte.query.SelectStmt, cte.ctx)
      )
    }
    const found = this.findRelation(range.schemaname || undefined, range.relname)
    return (
      found?.kind === 'table' ||
      (found?.kind === 'view' && this.emptyViews.has(relationKey(found.schema, found.name)))
    )
  }

  /**
   * Whether `stmt`, a query the tracer has read, can return no row for some data: it reads an input that can return none
   * and returns a row for no input alone (`guarantees`: a query without FROM, an ungrouped aggregate, a VALUES list). A
   * UNION returns none where both its arms do; any other set operation is not known to. A query with its own WITH is not
   * either: its names are no ones of the caller's
   */
  private stmtMayBeEmpty(stmt: Node, ctx: Ctx): boolean {
    if (stmt.withClause) return false
    const op: string = stmt.op ?? 'SETOP_NONE'
    if (op === 'SETOP_UNION')
      return this.stmtMayBeEmpty(stmt.larg, ctx) && this.stmtMayBeEmpty(stmt.rarg, ctx)
    if (op !== 'SETOP_NONE' || stmt.valuesLists?.length || this.guarantees.has(stmt)) return false
    return (stmt.fromClause ?? []).some((item: Node) => this.mayBeEmpty(item, ctx))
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
        // The cast replaces the value, so the inner provenance is dropped. What says when the value is NULL crosses a
        // transparent cast, and so does what says when an outer join recovers it, together, where the cast never makes a
        // NULL of a value. A cast that may (`timestamptz` to `time`) keeps neither of an outer join's: the join that
        // matched is no proof of the value, and its NULL is no refusal of a declaration the cast's value may satisfy
        if (inner.nullable) {
          const transparent = crossing(this.catalog, inner, exact).transparent
          const keeps =
            transparent &&
            target !== undefined &&
            inner.type !== undefined &&
            castKeepsNonNull(settle(inner.type), target)
          const recovery = joinRecovery(inner)
          const carries = transparent && (keeps || Object.keys(recovery).length === 0)
          return {
            ...nullable(inner.reason ?? 'cast of a nullable expression'),
            ...(carries ? nulls(inner) : {}),
            ...(keeps ? recovery : {}),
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
        // the arguments that are not NULL in every row: an argument that is leaves the others to decide
        const live: Verdict[] = []
        const verdicts: Verdict[] = []
        for (const arg of n.args ?? []) verdicts.push(await this.expr(arg, scope, ctx, grouping))
        // each argument as the result reads it, through the conversion to the type of the result
        const typed = commonTyped(this.catalog, verdicts)
        const read = verdicts.map((v) => cross(this.catalog, v, typed.exact))
        for (const v of read) {
          if (!v.nullable) proven = true
          else if (!proven) reason = v.reason ?? reason
          if (!v.alwaysNull) live.push(v)
        }
        if (proven) return { nullable: false, ...typed }
        // The NULL the query makes is the one every argument that can be NULL has: of two that are a CASE condition's one
        // can have a value where the other has not (two CASE without an ELSE), which an outer join's or a constant's NULL
        // has not, so those make no NULL of the COALESCE. A single argument's NULLs are the COALESCE's, a condition's
        // included.
        const reason0 = (live[0] ?? read[0]!).queryNull
        const sure =
          reason0 && live.every((v) => v.queryNull && (live.length === 1 || !v.conditional))
        return {
          ...nullable(reason),
          ...(sure ? { queryNull: reason0 } : {}),
          ...(sure && live.length === 1 && live[0]!.conditional
            ? { conditional: true as const }
            : {}),
          ...(live.length === 0 ? { alwaysNull: true as const } : {}),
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
          ...declared(ctx.paramTypes?.positional[(n.number ?? 0) - 1]),
        }
      case 'SubLink':
        // EXISTS is true or false, never NULL. A scalar subquery that selects only one yields it in its single row.
        if (n.subLinkType === 'EXISTS_SUBLINK') return { nullable: false, ...BOOL }
        if (
          n.subLinkType === 'EXPR_SUBLINK' &&
          (await this.selectsOnlyExists(n.subselect, scope, ctx))
        ) {
          return { nullable: false, ...BOOL }
        }
        return nullable('subquery')
      case 'CaseExpr': {
        // A branch is read where its own condition is true and every condition before it is not. A searched CASE says
        // what that leaves non-null (a joined column once the join matched, `col IS NULL` being false); a simple one
        // (`CASE x WHEN ...`) compares values, which proves nothing about columns.
        const searched = !n.arg
        const before = noFacts()
        // The NULL a CASE makes, and the NULLs of its results, are in a row only where its conditions go one way or the
        // other, which is established where every condition reads the data (a column, a parameter or a table): a constant
        // one (`WHEN true`) takes its branch or none in every row, so that CASE makes no NULL of its own and a branch
        // behind it may never be read. Otherwise it is possibly NULL and no more: evidence withheld, never a valid
        // declaration refused (`s87_case_const_*`). A precision loss, accepted: `WHEN false THEN ... ELSE NULL`
        const reachable = (n.args ?? []).every(
          (w: Node) => readsData(w.CaseWhen?.expr) || (!searched && readsData(n.arg))
        )
        // An absent ELSE is a NULL the query makes, of no type of its own: the branches still give the result its type
        let bad: Verdict | undefined = n.defresult
          ? undefined
          : reachable
            ? queryNull('CASE without an ELSE')
            : nullable('CASE without an ELSE')
        let own: string | undefined = bad?.queryNull
        // whether every result is NULL in every row
        let always = true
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
        const results = written.map((v) => {
          const converted = cross(this.catalog, v, typed.exact)
          return reachable ? converted : withoutNulls(converted)
        })
        for (const v of results) {
          if (v.nullable) {
            bad ??= v
            own ??= v.queryNull
          }
          always &&= v.alwaysNull === true
        }
        // A NULL of the CASE is only where its conditions go the way that gives it (an absent ELSE: where none holds; a
        // result: where its own does), so it is the NULL of a row only if there is an ELSE and every result has its NULL
        // in a row whichever branch the row takes. An absent ELSE, or a result whose NULL is the data's, a join's or
        // another CASE's, leaves it conditional, which `nullInRow` and the combining of arms read
        const conditional = !(n.defresult && results.every(nullInRow))
        return bad
          ? {
              ...nullable(bad.reason ?? 'CASE branch is nullable'),
              ...(own ? { queryNull: own } : {}),
              ...(own && conditional ? { conditional: true as const } : {}),
              ...(always ? { alwaysNull: true as const } : {}),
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
      // `IS [NOT] NULL` and `IS [NOT] TRUE / FALSE / UNKNOWN` answer true or false for any operand
      case 'NullTest':
      case 'BooleanTest':
        return { nullable: false, ...BOOL }
      case 'A_Expr':
        if (n.kind === 'AEXPR_DISTINCT' || n.kind === 'AEXPR_NOT_DISTINCT') {
          // a NULL operand is decided without a call, but two that are not are compared by the equality operator, and
          // the NULL it returns is the result's (execExprInterp.c, EEOP_DISTINCT). No evidence of a NULL: unknown
          // is not one
          const left = await this.expr(n.lexpr, scope, ctx, grouping)
          const right = await this.expr(n.rexpr, scope, ctx, grouping)
          return builtinEquality(this.catalog, ctx, [left, right])
            ? { nullable: false, ...BOOL }
            : {
                ...nullable(
                  'IS [NOT] DISTINCT FROM may call an equality operator that returns NULL'
                ),
                ...BOOL,
              }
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
      // The operators of `operatorType` return NULL for a NULL operand: one the query makes NULL makes the result NULL
      const own = type === undefined ? undefined : verdicts.find((v) => v.queryNull)?.queryNull
      const conditional = verdicts.every((v) => !v.queryNull || v.conditional)
      return {
        ...nullable(bad.reason ?? `operand of ${op} is nullable`),
        ...(own ? { queryNull: own } : {}),
        ...(own && conditional ? { conditional: true as const } : {}),
        ...(type !== undefined && verdicts.some((v) => v.alwaysNull)
          ? { alwaysNull: true as const }
          : {}),
        ...typed,
      }
    }
    return type === undefined
      ? nullable(`operator ${op} over operands that are not known to be of one built-in type`)
      : { nullable: false, ...typed }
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
    // the aggregate skips the NULLs of the argument it receives: the value converted to the parameter type, which is
    // nullable where a cast function of a user may make a NULL of it. A parameter type the tracer cannot tell
    // (`skippedInputType`) is unknown, which no cast function of the argument's type may leave
    if (skips && cross(this.catalog, inputs[0]!, skippedInputType(name, inputs[0]!)).nullable)
      return undefined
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
    for (const join of [...(found.guarded ?? []), ...(found.joinNull ?? [])]) facts.joins.add(join)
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
        // the join ids are those of this scope: an outer scope's are no fact of this query's conditions. So the NULL an
        // outer join of an enclosing query makes of the column is left behind: nothing here could say the join matched
        const outerJoin =
          candidate !== scope && (found.guarded !== undefined || found.joinNull !== undefined)
        return {
          nullable: found.nullable,
          reason: found.reason,
          source: found.source,
          via: found.via,
          type: found.type,
          exact: found.exact,
          ...(outerJoin ? {} : { queryNull: found.queryNull, conditional: found.conditional }),
          alwaysNull: found.alwaysNull,
          ...(found.lostNull ? { lostNull: true as const } : {}),
          ...(candidate === scope ? joinRecovery(found) : {}),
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
      ...declared(ctx.paramTypes?.named.get(fields[fields.length - 1])),
    }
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

function fallback(input: TraceInput, error: string): TraceResult {
  return {
    columns: input.columns.map(() => ({ nullable: true, reason: error })),
    adaptation: 'unknown',
    error,
  }
}

/** Runs one trace. Never throws for SQL it cannot handle. */
export async function runTrace(parse: ParseSql, input: TraceInput): Promise<TraceResult> {
  const run = new Run(parse, indexCatalog(input.catalog))
  try {
    const { select, cols } = await run.body(input.sql, {
      ctes: new Map(),
      outer: [],
      params: (input.parameters ?? []).filter((p) => p !== ''),
      paramTypes: input.parameterTypes && {
        named: new Map(
          (input.parameters ?? []).flatMap((p, i): [string, string][] =>
            p === '' ? [] : [[p, input.parameterTypes![i]!]]
          )
        ),
        positional: input.parameterTypes,
      },
      functionName: input.functionName,
      viewStack: [],
      predicatesUnenforced: input.predicatesUnenforced === true,
      userDefinitions: input.catalog.userDefinitions,
      arrays: run.catalog.arrays,
      listed: run.catalog.listed,
    })
    const body = input.body
    if (body?.mode === 'unknown') return fallback(input, 'the columns of the result are not known')
    // the row type the one selected expression converts to as a whole, and the type each column converts to
    const composite =
      body?.mode === 'whole' ? body.type : body?.mode === 'attributes' ? body.composite : undefined
    const outputTypes =
      body?.mode === 'datum' ? [body.type] : body?.mode === 'attributes' ? body.types : undefined
    // One selected expression of a function that returns a row type is one whole datum where it is that type or converts
    // to it, which is the only reading of a domain over one and of an expression when the attributes are not one: the
    // attributes are not followed, so none is proven or has a source. The NULLs the query makes of the datum are still
    // told: where the datum is NULL, the row the caller reads has every attribute NULL. So is one expression of a
    // function of two or more declared columns (OUT, `RETURNS TABLE`): PostgreSQL accepts the body only where that is a
    // composite or a `record`, and the columns are its attributes.
    // Only a NULL that is positively in a row returned is told: a datum that is NULL whatever the data holds (`alwaysNull`)
    // of a query that returns its row for any data (`rowGuarantee`). `SELECT NULL LIMIT 0` and `SELECT NULL WHERE false`
    // return no row, and a CASE or a VALUES list may make a NULL the rows returned do not have: a refusal missed where the
    // NULL is in a row the query selects out or makes conditionally, never a valid declaration refused. A precision loss,
    // accepted.
    if (
      cols.length === 1 &&
      (body?.mode === 'whole' ||
        (body?.mode === 'attributes' &&
          (composite !== undefined ? input.columns.length !== 1 : input.columns.length > 1)))
    ) {
      const datum =
        composite !== undefined ? cross(run.catalog, cols[0]!, exactOf(composite)) : cols[0]!
      return {
        adaptation: 'whole',
        columns: input.columns
          .map((name) => ({
            name,
            ...nullable('the value is one whole row: its attributes are not followed'),
            ...(datum.alwaysNull && run.rowGuarantee(select) !== undefined ? nulls(datum) : {}),
          }))
          .map(toTraced),
      }
    }
    if (cols.length !== input.columns.length) {
      return fallback(
        input,
        `the query returns ${cols.length} columns, expected ${input.columns.length}`
      )
    }
    const declared = outputTypes
      ? cols.map((c, i) => coerceToOutput(c, outputTypes[i], run.catalog))
      : cols
    // one expression of a function that returns a row type is converted to the whole row type first, where it is that
    // type or a cast to it can apply: what the tracer follows of the value is then not what the attributes hold
    const whole =
      composite !== undefined && cols.length === 1 && mayBeWhole(run.catalog, cols[0]!, composite)
    // No NULL of the query is told of the attribute. A datum of the row type that is NULL is a row NULL in it, but the datum
    // is the expression, and it may be no row returned (a CASE leaves it out, a LIMIT removes its row): a refusal of the
    // declaration that the attribute is never NULL would then refuse a valid one. A missed refusal, documented.
    // A function that returns one row type returns the first row of its query: a NULL some rows have is not the one the
    // caller reads (`ORDER BY`, a second arm), and only a NULL that every row has (`alwaysNull`), or one of a query that
    // returns one row, is told, as for a scalar (`proveRoutineResult`). A missed refusal, accepted: the NULL of the first
    // row, which is the one the call returns
    const first = input.setof === false && !run.returnsOneRow(select)
    return {
      adaptation: whole ? 'whole' : 'positional',
      columns: (whole
        ? declared.map((c) => ({
            name: c.name,
            ...nullable(
              'the value may be the whole row, or be converted to it: its attributes are not followed'
            ),
          }))
        : declared.map((c) => (first && c.alwaysNull !== true ? withoutNulls(c) : c))
      ).map(toTraced),
    }
  } catch (e) {
    return fallback(
      input,
      e instanceof Unsupported ? e.message : `internal error: ${(e as Error).message}`
    )
  }
}

/**
 * Whether the one expression `col` of a function that returns the row type `composite` may be the whole row rather than
 * its lone attribute (`check_sql_fn_retval` converts it to the row type first, by an assignment coercion): it is of that
 * type, or a cast of any method may convert it, an I/O or binary one as well as a function, and `casts` is not what that
 * says of NULL. A type the tracer cannot read, or casts it was not given, may be anything. An untyped literal is `text`.
 */
function mayBeWhole(index: CatalogIndex, col: Col, composite: string): boolean {
  if (index.casts === undefined) return true
  const from =
    col.exact ?? exactOfType(col.type).exact ?? (undecided(col) ? exactOf('text') : undefined)
  const to = exactOf(composite)
  const [source, target] = [from && baseType(index, from), to && baseType(index, to)]
  if (source === undefined || target === undefined) return true
  return typeKey(source) === typeKey(target) || castMayApply(index, source, target, index.casts)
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
  output: RoutineOutput,
  catalog: TraceCatalog
): Promise<ProofResult> {
  const unproven = (basis: string): ProofResult => ({ nonNull: false, basis })
  if (overload.language !== 'sql') return unproven(`language ${overload.language} is not traced`)
  if (overload.source === null) return unproven('the body is not a plain SQL string')
  // what the function declares, read from the descriptor every other reader of its result reads
  const { body, declared } = output
  if (declared.kind === 'record' || declared.kind === 'composite')
    return unproven('the result is a row type: its columns are traced')
  if (body.mode === 'attributes' && body.types.length !== 1)
    return unproven('the function has several output columns')
  if (declared.kind === 'void') return unproven('the function returns void')
  if (body.mode !== 'datum' && body.mode !== 'attributes')
    return unproven('the columns of the result are not known')
  const resultType = body.mode === 'datum' ? body.type : body.types[0]!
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
    const column = coerceToOutput(cols[0]!, resultType, run.catalog)
    if (column.nullable || strict) {
      // A scalar function returns the value of the first row its query selects (NULL where there is none): a NULL that
      // some rows have, the query's CASE, outer join or set operation, is in the row the function consumes for some
      // data only, which the tracer does not establish (the order and the rows are the data's). A NULL is the call's where
      // the query returns that one row (a query without FROM or WHERE, an ungrouped aggregate: `rowGuarantee`, no VALUES
      // list) or the query makes it in every row. A refusal missed, documented by `s73_scalar_first_null` and
      // `s87_case_data_scalar`; a set returns every row, whose NULL is the NULL of one
      const exported = declared.setof || column.alwaysNull === true || run.returnsOneRow(select)
      return {
        ...blocked(column.reason ?? 'not proven non-null'),
        ...(column.queryNull && exported && refusable(column)
          ? { queryNull: column.queryNull }
          : {}),
      }
    }
    const target = select.valuesLists?.length
      ? select.valuesLists[0].List?.items?.[0]
      : select.targetList?.[0]?.ResTarget?.val
    // `SETOF` scalars: each element is the value of a returned row, and the set may be empty
    if (declared.setof) {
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

/**
 * The column as the caller reads it, once PostgreSQL has coerced the selected value to the output's declared type
 * (an assignment coercion): the conversion `cross` follows, so a value of that very type arrives unchanged and any other
 * is no longer the one the tracer followed. It stays non-null only where `castKeepsNonNull` proves the coercion never
 * yields NULL. A domain is another type than its base type, so a domain output over the selected type is such a
 * coercion too.
 */
function coerceToOutput(col: Col, declared: string | undefined, catalog: CatalogIndex): Col {
  if (declared === undefined) return col
  const to = exactOf(declared)
  if (crossing(catalog, col, to).identity) return col
  const converted = cross(catalog, col, to)
  const from = valueType(col, catalog)
  const [origin, target] = [builtinType(from), builtinType(declared)]
  if (
    col.nullable ||
    (target !== undefined && origin !== undefined && castKeepsNonNull(origin, target))
  )
    return converted
  return {
    ...converted,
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

/**
 * Whether a refusal may rest on the NULL the query makes of `c`: one a CASE makes where no condition holds
 * (`Col.conditional`) is not established, however much the conditions read the data (`WHEN count(*) IS NOT NULL` is true
 * in every row), unless every row has it (`alwaysNull`). A refusal missed, never a valid declaration refused
 */
const refusable = (c: Pick<Col, 'queryNull' | 'conditional' | 'alwaysNull'>): boolean =>
  c.queryNull !== undefined && (c.conditional !== true || c.alwaysNull === true)

function toTraced(c: Col): TracedColumn {
  return {
    nullable: c.nullable,
    ...(c.source ? { source: c.source } : {}),
    ...(c.via ? { via: c.via } : {}),
    ...(c.nullable ? { reason: c.reason ?? 'not proven non-null' } : {}),
    ...(c.nullable && c.queryNull && refusable(c) ? { queryNull: c.queryNull } : {}),
  }
}
