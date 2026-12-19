import type { RoutineBody, RoutineOutput, RoutineOverload } from '../schema/routines'

/** Where an output column's value comes from: a column of a base table, unchanged. */
export interface ColumnSource {
  schema: string
  relation: string
  column: string
}

/** The verdict for one output column. */
export interface TracedColumn {
  /** `false` only when the tracing rules prove the column can never be NULL. */
  nullable: boolean
  /**
   * Set when the column is a plain pass-through of a base-table column (through views, subqueries, CTEs, joins and
   * set operations that agree on it), whatever its nullability. A cast, COALESCE, aggregate or any other
   * expression has no source, and neither has a column a correlated CTE body imports from the query around it (its
   * stored origin is the outer query's, which the CTE does not read again). A plain `LATERAL` subquery keeps the source
   * of what it references (scheduled work).
   */
  source?: ColumnSource
  /**
   * Set when the column is a column of a view the query read, whatever that column is (a pass-through of a stored
   * column or an expression of one): the query read it through the view, and nothing changed it since. A cast, COALESCE,
   * aggregate or any other expression of it has no `via`, and neither has a column read from the stored table the view
   * is over.
   */
  via?: ColumnSource
  /** Why the column is nullable. Absent for non-null columns. For debugging and tests. */
  reason?: string
  /**
   * Set on a nullable column the query itself makes NULL, with why, only where the refusal certifier (`refusal.ts`, the
   * sole producer of this evidence) recognizes the whole statement and the way its rows are consumed: a statement of
   * supported literals (`NULL::int4`, `NULL::text`, `int4` and `text` constants, and a bare NULL only inside a VALUES
   * column another row gives the type of), alone or in a VALUES list, a UNION ALL of such, or a projection of one through a single derived table or single-use CTE, ordered by an integer
   * column where every row is read; or a `NULL::composite` that the function returns as a whole row. Only for a routine
   * some legal call runs the body of: no other function of its schema has its name, and every argument type is a
   * `pg_catalog` non-domain base type with an ordinary value (or an array of one) or a relation row type of non-domain
   * attributes. These NULLs are the
   * query's, not the data's: no declaration that the column is never NULL can be true of them. Every other query makes
   * no such claim, whatever NULL it makes (a CASE with no ELSE, a COALESCE, the nullable side of an outer join, a set
   * operation, a filter, a conversion): the declaration is accepted, a documented missed refusal. A stored column, and
   * the result of a function or an operator that can return NULL for a value that is not, are data-dependent and do not
   * set it.
   */
  queryNull?: string
  /**
   * Set on a nullable column with a `source` of a function body: the trace finds it non-null once every table column is
   * NOT NULL, so its NULLs are all the stored column's own. A NULL the query adds (the nullable side of an outer join, a
   * set operation) is not, and a column with one is not marked. A declaration that the stored column is
   * never NULL removes these NULLs and no others.
   */
  storedNull?: true
  /**
   * Set on a nullable column with a `via` of a function body: the trace finds it non-null once every column of a view
   * is NOT NULL, so its NULLs are all the view column's own. A NULL the query adds (the nullable side of an outer
   * join, a set operation) is not, and a column with one is not marked. A declaration that the view's column is never
   * NULL removes these NULLs and no others.
   */
  viewNull?: true
}

/**
 * What the tracer proved about the rows of one single-query `LANGUAGE sql` function (design v5 §4.3), kept per
 * overload next to the traces of the views. Only a function whose body was traced is kept.
 */
export interface TracedFunction {
  /** The overload, by `RoutineOverload.signature`: the one identity every reader of it finds the verdicts by */
  signature: string
  /** `SETOF` / `RETURNS TABLE`. A function that returns one row can return a null composite, expanded to a row of nulls */
  setof: boolean
  /** `STABLE` or `IMMUTABLE`: the function runs on the snapshot of the calling statement */
  snapshot: boolean
  /** How the query of the body reaches the declared result, decided once by the trace (`BodyAdaptation`) */
  adaptation: BodyAdaptation
  /** The verdict per output column, in the order of the columns of the rows */
  columns: TracedFunctionColumn[]
}

/**
 * How the final SELECT of a body is read against the result the function declares (`check_sql_fn_retval`), as the trace
 * decided it from the query's columns and the declared output:
 *  - `positional`: each column of the query is one column of the result, the attributes of a row type or the OUT columns,
 *    so a verdict on a column is a verdict on that attribute;
 *  - `whole`: the one selected expression is the whole datum of the result (a domain over a row type, or one expression
 *    for a row type of several attributes). A NULL datum expands to NULL attributes and one that is not NULL says nothing
 *    of its attributes, so no attribute is proven;
 *  - `unknown`: the query was not read against the result (the body could not be traced, or its columns are not known).
 * Whatever is not `positional` proves nothing per attribute.
 */
export type BodyAdaptation = 'positional' | 'whole' | 'unknown'

/** The verdict on one column of the rows of a function, with the column it is the verdict on (`WireField`) */
interface TracedFunctionColumn {
  /** The position among the columns of the rows, from 1: what a verdict is bound to, never the name */
  ordinal: number
  /** The name the column had when traced, which a reader checks the column it binds the verdict to still has */
  name: string
  column: TracedColumn
}

export interface TraceResult {
  /** One entry per requested output column, in order. */
  columns: TracedColumn[]
  /** How the body reaches the declared result: `unknown` where `error` is set */
  adaptation: BodyAdaptation
  /**
   * Set when the query as a whole could not be traced (parse error, not a single SELECT, column count mismatch,
   * `*` over an unknown relation, ...). Every column is then nullable with this reason.
   */
  error?: string
}

export interface CatalogColumn {
  name: string
  /** `pg_attribute.attnotnull`. Ignored for views, whose columns are traced. */
  notNull: boolean
  /**
   * `notNull` is a retrace's assumption, not the catalog's (`storedNulls`): the column is nullable. No foreign key match
   * is proven through it, as the trace of the stored declaration may not establish a match with a value it made up
   */
  assumedNotNull?: boolean
  /**
   * `format_type` with every type outside `pg_catalog` schema qualified (`public.money`, `public.money[]`). A cast of
   * a non-null value stays non-null only between `pg_catalog` types (a cast function of another type may return
   * NULL), so a column without a type never proves a cast.
   */
  type?: string
}

/** A foreign key whose referencing rows always find the row they name (`CatalogRelation.enforcedKeys`) */
export interface CatalogForeignKey {
  /** The referencing columns, in the order of the key */
  columns: string[]
  referencedSchema: string
  referencedTable: string
  /** The referenced columns, aligned with `columns` */
  referencedColumns: string[]
  /**
   * Every pair has one type on both columns and is compared by the `pg_catalog` equality of that type (`conpfeqop`), so the key's equality is
   * the ordinary `=` of a join of the two columns. Only then does the key prove a join finds its row; absent (a snapshot
   * taken before it was acquired), it proves nothing.
   */
  comparable?: boolean
}

export interface CatalogRelation {
  schema: string
  name: string
  /**
   * `table`: columns and NOT NULL are taken from `columns` (partitioned tables included).
   * `view`: traced from `traced` or `definition`; views over views compose.
   * `other`: anything whose NOT NULL proves nothing (foreign tables, composite types, ...): all nullable.
   */
  kind: 'table' | 'view' | 'other'
  /** Columns in attribute order. */
  columns: CatalogColumn[]
  /** `pg_get_viewdef` text of a view. Traced on demand (once per `trace` call). */
  definition?: string
  /**
   * A view whose writes can produce rows its WHERE or JOIN ... ON rejects: it takes INSERT or UPDATE (automatically,
   * through a rule or through an INSTEAD OF trigger) and has no `WITH CHECK OPTION`. A write through it, read back
   * with RETURNING, returns the written row as it is, so what its predicates leave non-null proves nothing about
   * its columns: they are not read for the view's own output.
   */
  predicatesUnenforced?: boolean
  /** The table has row security enabled (`pg_class.relrowsecurity`): a policy can hide a row from the role that reads it. Set only when true. */
  rowSecurity?: true
  /**
   * The foreign keys of a table that every row of it satisfies as a statement sees it: validated and not deferrable.
   * Empty for a table with children by inheritance, whose scan also returns rows the key was never checked on.
   */
  enforcedKeys?: CatalogForeignKey[]
  /** A view's already traced result, one entry per column. Takes precedence over `definition`. */
  traced?: TracedColumn[] | TraceResult
}

/**
 * What an unqualified `count(x)` may call instead of the builtin aggregate along the search path the body runs with:
 * `aggregateOverloaded` (`Planner/Supplementary.hs`) applied to these facts.
 */
export interface AggregateOverloads {
  /**
   * A schema of that path is not one the catalog lists the functions of (or the path cannot be named): it may hold
   * a function or aggregate named `count` that takes the operand, so nothing is known about the call.
   */
  unknownSchema: boolean
  /** The first argument type of each function or aggregate named `count` of the path's schemas that a call with one argument may reach */
  candidates: string[]
  /** The implicit casts into the types of those candidates (and their element and base types) */
  implicitCasts: { source: string; target: string }[]
  /** The domains of the covered schemas with their base type, to read a domain as its base */
  domains: { schema: string; name: string; base: string }[]
  /**
   * The types outside `pg_catalog` the catalog describes at all (those of the covered schemas, and the ones outside them
   * that an exposed relation or function is made of): a type of none of them may be a domain the catalog tells nothing
   * about, whose base is not known, so a type that reaches one is unresolved and every candidate applies to it, as in the
   * planner. Absent: every type is described.
   */
  described?: { schema: string; name: string }[]
}

/**
 * What an unqualified operator or aggregate of a function body may resolve to besides the builtin one along the search
 * path the body runs with. The operators are all of them, the aggregates the ones the tracer proves things about
 * (`TRUSTED_AGGREGATES`): a user operator whose arguments fit the operands exactly is preferred to the `pg_catalog` one,
 * and a user aggregate is preferred to a polymorphic builtin one, so either may return NULL for non-null operands, and
 * an operator is a function that may return a set.
 */
export interface UserDefinitions {
  /** The path cannot be named (or reaches a schema the catalog does not list): any operator or aggregate may be one */
  unknownSchema: boolean
  /** The names of the operators outside `pg_catalog` in the schemas of the path */
  operators: string[]
  /** The names of the functions and aggregates outside `pg_catalog` in the schemas of the path */
  functions: string[]
  /**
   * The schemas the path searches before `pg_catalog`, in order (none when it does not list `pg_catalog`, which is then
   * searched first), with the types of each the catalog knows: a bare type name of the body that one of them defines is
   * that type, not the builtin one. `null`: the path cannot be named.
   */
  types: SearchedSchema[] | null
  /**
   * The schemas the path searches after `pg_catalog` (all of it when it does not list `pg_catalog`): a bare type name
   * that is no builtin one is the first of them that defines it. Absent: none.
   */
  typesAfter?: SearchedSchema[]
  /**
   * The names of the types `pg_catalog` has, as the server lists them (`typname`): the builtin ones and the others it
   * owns, each array type as `_name`. A bare type name of the list is `pg_catalog`'s wherever a schema after it defines
   * one of that name, and `pg_catalog._name` is the array type of `name`. A name not on it is not `pg_catalog`'s, however
   * it is spelled (an application type named `pg_tag` or `_void`).
   */
  catalogTypes: string[]
}

/** A schema of the search path, with the names of its types the catalog lists */
interface SearchedSchema {
  schema: string
  names: string[]
  /** The catalog lists every type of the schema: a name not in `names` is not a type of it */
  complete: boolean
}

/** Plain, JSON-serialisable facts about the database. */
export interface TraceCatalog {
  relations: CatalogRelation[]
  /** Schemas searched, in order, for an unqualified relation name. Defaults to `['public']`. */
  searchPath?: string[]
  /**
   * What `count(x)` may resolve to besides the builtin aggregate. Absent: nothing else is known to exist, so the
   * builtin is assumed (a catalog written by hand). A call of `count` is proven non-null only without an applicable
   * overload.
   */
  aggregateOverloads?: AggregateOverloads
  /**
   * What an unqualified operator or aggregate of a raw function body may be besides the builtin one. Absent: nothing
   * else is known to exist, which holds for a view (`pg_get_viewdef` qualifies every name outside `pg_catalog`) and
   * for a catalog written by hand. Views traced from within the body are not affected.
   */
  userDefinitions?: UserDefinitions
  /**
   * The casts with a type outside `pg_catalog` on a side (`pg_cast`, every method), as `format_type` spells their types, each
   * with its `castmethod` (`f` a function, `i` an I/O conversion, `b` binary coercible). A value converted by a function
   * is NULL only where the function says so: it may return NULL for a value that is not, or be called for NULL. The
   * catalog does not say where the function lives, so every such cast counts as one of a user. The other two keep NULL.
   * Any of the three may convert one selected expression to the whole row type of a function's result. Absent: the casts
   * were not acquired, and none is known not to exist.
   */
  casts?: { source: string; target: string; method: string }[]
  /**
   * The operators `=` outside `pg_catalog`, in every schema, with their operand types as `format_type` spells them. A
   * side that is absent is any type (a polymorphic operand, or one acquired before the types were). A view's text keeps
   * no operator for `IS [NOT] DISTINCT FROM`, so the tracer reads the proof of it off these. Absent: not acquired, and
   * none is known not to exist.
   */
  userEqualities?: { left?: string; right?: string }[]
  /**
   * The types the catalog lists: those of the covered schemas, and the domains, arrays and enums outside them that an
   * exposed relation or function reaches. A type outside the list may be a domain the catalog does not tell of, so a
   * cast to or from it keeps no NULL. Absent: not known, no type is withheld.
   */
  listedTypes?: { schema: string; name: string }[]
  /**
   * The arrays of the types outside `pg_catalog` the catalog lists, each with its element type as `format_type`
   * spells it (`public.s57_tag`, `pg_catalog` names bare). `x::public._s57_tag` is the array of the element, the
   * type a cast to `public.s57_tag[]` names. A `_name` that is neither linked nor listed (`listedTypes`) may be the
   * array of an element the catalog does not tell the array of, and a cast to it has no known type. Absent: no array of
   * such a type is known, and every such `_name` is read that way.
   */
  arrayTypes?: { schema: string; name: string; element: string }[]
}

export interface TraceInput {
  /** `pg_get_viewdef` text, or the `prosrc` of a single-query `LANGUAGE sql` function. */
  sql: string
  /** Output column names in order. Only their count matters; results are positional. A function body names them by its wire (`RoutineOutput.wire`), and has `''` for the one value that has no column. */
  columns: string[]
  /**
   * How the body of a function becomes its result (`RoutineOutput.body`): PostgreSQL converts each selected value to the
   * declared type of its column, and a conversion can yield NULL for a non-NULL value or change what the value is. A
   * column whose value is not provably of that very type is nullable and has no `source`, except where the coercion is
   * one the planner proves never yields NULL, which stays as traced without a `source`. A body that selects one
   * expression for a row type is that value as a whole: it is first converted to the row type, by a cast to it if there
   * is one (where a cast function of a user can be that conversion, an attribute is nullable), and the attributes are
   * what the caller expands it into, never followed one by one. Absent for a view, whose column types are the types of
   * its expressions.
   */
  body?: RoutineBody
  catalog: TraceCatalog
  /**
   * Parameter names of a function body (`''` for an unnamed one). A name that is not a column of the query
   * resolves to a parameter, an expression of unknown nullability. `$1`-style references always do.
   */
  parameters?: string[]
  /**
   * The declared type of each parameter as `format_type` prints it (types outside `pg_catalog` schema qualified), aligned
   * with `parameters`: a parameter is of unknown nullability but of a known type, which a conversion of it needs.
   */
  parameterTypes?: string[]
  /** The function's name, for `function_name.param` references. */
  functionName?: string
  /**
   * Another function of the same schema and name exists (`RoutineOverload.overloaded`): a call may resolve to it instead
   * (a sibling with defaults takes the same arguments), so no legal call is known to run this body and the trace
   * certifies no NULL. A function whose sibling count is missing (a snapshot taken before the mapper kept it) is
   * taken to be overloaded
   */
  overloaded?: boolean
  /**
   * `false` for a function that returns one value or row (`RoutineDescriptor.result.setof`), which returns the first row
   * of its query: the refusal certifier then certifies a NULL only where the query has exactly one row
   * (`TracedColumn.queryNull`). Absent for a view and a set, whose rows are all returned: any certified NULL row refuses.
   */
  setof?: boolean
  /** `CatalogRelation.predicatesUnenforced` of the view `sql` is the definition of */
  predicatesUnenforced?: boolean
}

export interface TracerOptions {
  /** PostgreSQL grammar of the parser. Defaults to 17. */
  pgVersion?: 15 | 16 | 17
}

/** What the tracer proves about the scalar result of one routine overload (`Tracer.proveRoutineResultNonNull`). */
export interface ProofResult {
  /**
   * `true` only when the rules prove that a call that returns never returns NULL: for a function that returns one value,
   * that value; for `SETOF` a scalar, each element (the set can be empty).
   */
  nonNull: boolean
  /**
   * Stable text for a manifest: the rule that proved it (what makes the value non-null, and what makes the body return
   * a row), or the reason nothing was proven. Names the first unproven part, so it is no complete list.
   */
  basis: string
  /**
   * Set on a result that is not proven non-null when the refusal certifier recognizes the statement and finds that the
   * value is NULL in the row a call returns (`TracedColumn.queryNull`: a NULL literal, alone or in a VALUES list or a
   * UNION ALL of literals). A declaration that the result is never NULL contradicts that NULL, where it only removes the
   * NULL of a call that finds no row or of the data. No other NULL the query makes is set: it is a missed refusal.
   */
  queryNull?: string
}

export interface Tracer {
  /** Never rejects for bad SQL: that yields all-nullable columns with `error` set. */
  trace(input: TraceInput): Promise<TraceResult>
  /**
   * Whether the scalar result of a `LANGUAGE sql` function is never NULL. Computed from the catalog facts alone, so
   * the routine can stay unproven for any reason (`basis` says which) and never throws for SQL it cannot read.
   *
   * `output` is the descriptor of `overload` (`routineOutput`, the one the function's rows are read from): its declared
   * result is the one the proof reads, never a result rebuilt from the overload.
   *
   * `catalog` is the one the body is traced with: `buildFunctionTraceInputs(...)[i].input.catalog` of the overload
   * (its search path and what an unqualified `count` or operator may resolve to besides the builtin one). Without
   * `userDefinitions` nothing besides the builtin is assumed to exist, which only a hand-written catalog can claim.
   *
   * The rules, each only where its part is proven:
   * - the body is one SELECT or VALUES with one column (the declared single OUT column included) and the language is `sql`;
   * - a function returning one value needs a body that returns a row for any data: no FROM and no WHERE, an ungrouped
   *   aggregate query (no GROUP BY, HAVING, LIMIT or OFFSET), or VALUES. Otherwise a missing row makes the result NULL;
   * - a `STRICT` function with an input argument stays unproven: PostgREST passes a JSON `null` as SQL NULL, and a strict
   *   function then returns NULL without running its body. Its body is still certified for the NULL it
   *   makes (`queryNull`) when no argument is NULL;
   * - the column is proven by the tracer's rules for a view column (`CASE`, boolean expressions, `count`, `EXISTS`,
   *   `COALESCE`, ...) and then converted to the declared result type like an assignment (see `TraceInput.body`).
   */
  proveRoutineResultNonNull(
    overload: RoutineOverload,
    output: RoutineOutput,
    catalog: TraceCatalog
  ): Promise<ProofResult>
}
