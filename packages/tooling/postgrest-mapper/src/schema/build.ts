import { PgParser } from '@supabase/pg-parser'
import { relationKey } from '../keys'
import type {
  AggregateOverloads,
  CatalogRelation,
  TraceCatalog,
  TraceInput,
  UserDefinitions,
} from '../tracer/types'
import {
  overloadedFunctions,
  routineOutput,
  routineTypesOf,
  wireFieldsOf,
  type RoutineOutput,
} from './routines'
import type {
  Supplementary,
  SupplementaryFunction,
  SupplementaryName,
  SupplementaryRelation,
  SupplementaryType,
} from './types'

// ---------------------------------------------------------------------------------------------------------------
// Tracer input
// ---------------------------------------------------------------------------------------------------------------

function toCatalogRelation(r: SupplementaryRelation): CatalogRelation {
  // A materialized view's stored rows can predate a NOT NULL or CHECK its base tables gained since the last refresh,
  // so its definition proves nothing about them: like a foreign table, it is opaque (all columns nullable).
  const kind = r.kind === 'r' || r.kind === 'p' ? 'table' : r.kind === 'v' ? 'view' : 'other'
  const relation: CatalogRelation = {
    schema: r.schema,
    name: r.name,
    kind,
    columns: r.columns.map((c) => ({ name: c.name, notNull: c.notNull, type: c.type })),
  }
  if (kind === 'view' && r.viewDefinition) relation.definition = r.viewDefinition
  if (r.rowSecurity) relation.rowSecurity = true
  if (r.enforcedKeys.length > 0) relation.enforcedKeys = r.enforcedKeys
  return relation
}

/**
 * The catalog of the row a write answers with: the views of `unenforced` (`WriteEnforcement.unenforced`) do not apply
 * their predicates to it (`CatalogRelation.predicatesUnenforced`), as a read of them does.
 */
export function unenforcedCatalog(
  catalog: TraceCatalog,
  unenforced: ReadonlySet<string>
): TraceCatalog {
  return {
    ...catalog,
    relations: catalog.relations.map((c) =>
      c.kind === 'view' && unenforced.has(relationKey(c.schema, c.name))
        ? { ...c, predicatesUnenforced: true }
        : c
    ),
  }
}

/**
 * The tracer input of a view's own definition: its columns in attribute order. With `unenforced` its own predicates do
 * not apply, as for the row a write that does not enforce them answers with (`unenforcedCatalog`).
 */
export function buildViewTraceInput(
  relation: SupplementaryRelation & { viewDefinition: string },
  catalog: TraceCatalog,
  unenforced = false
): TraceInput {
  const columns = [...relation.columns].sort((a, b) => a.attnum - b.attnum).map((c) => c.name)
  return {
    sql: relation.viewDefinition,
    columns,
    catalog,
    ...(unenforced ? { predicatesUnenforced: true } : {}),
  }
}

export interface BuildTraceCatalogOptions {
  /** Schemas searched, in order, for an unqualified name (function bodies). Defaults to `['public']`. */
  searchPath?: string[]
  /**
   * The exposed schemas (`db-schemas`), the ones whose relations the catalog lists completely. Read by
   * `buildFunctionTraceInputs` to cut the search path of a function body. Defaults to the schemas of `relations`.
   */
  exposedSchemas?: string[]
  /**
   * The schemas the body resolves an unqualified function name in, in order (what `count(x)` may be called instead
   * of the builtin aggregate): the request path, or the function's own `search_path` as written, not cut to the
   * exposed schemas. `null` when it cannot be named statically. Defaults to `searchPath`.
   */
  functionPath?: string[] | null
  /**
   * The relations the planner expands a call into (`readTables` of the schema cache dump), by `relationKey`: the rows of a
   * function that returns one are known on the wire only for these. Defaults to every exposed relation (a hand-built
   * catalog has no dump).
   */
  plannedTables?: ReadonlySet<string>
}

/**
 * The facts `aggregateOverloaded` reads for an unqualified `count(x)` in a body that resolves function names along
 * `path`: the functions and aggregates named `count` of those schemas, the implicit casts and the domains. A schema
 * of the path that is neither covered by the catalog nor `pg_catalog` may hold such a function, which the catalog
 * cannot tell (`unknownSchema`).
 */
function aggregateOverloadsOf(
  supplementary: Supplementary,
  path: readonly string[] | null,
  covered: ReadonlySet<string>
): AggregateOverloads {
  const domains = [...supplementary.types, ...supplementary.referencedTypes]
    .filter((t) => hasBase(t) && t.element == null)
    .map((t) => ({ schema: t.schema, name: t.name, base: t.base! }))
  const implicitCasts = supplementary.implicitCasts.map((c) => ({
    source: c.source,
    target: c.target,
  }))
  const described = describedTypesOf(supplementary).map(({ schema, name }) => ({ schema, name }))
  if (path === null)
    return { unknownSchema: true, candidates: [], implicitCasts, domains, described }
  const reached = new Set(path)
  const candidates = [
    ...supplementary.functions.filter((f) => f.name === 'count'),
    ...supplementary.searchPathFunctions.filter((f) => f.name === 'count'),
    ...supplementary.aggregates.filter((a) => a.name === 'count'),
  ]
    .filter((f) => reached.has(f.schema))
    // a call with one argument leaves out only trailing arguments that have a default
    .flatMap((f) => {
      const [first, ...rest] = f.argTypes ?? []
      return first !== undefined && rest.length <= (f.defaults ?? 0) ? [first] : []
    })
  return {
    unknownSchema: path.some((s) => s !== 'pg_catalog' && !covered.has(s)),
    candidates,
    implicitCasts,
    domains,
    described,
  }
}

/**
 * The operators and functions of the schemas of `path` that an unqualified operator or trusted aggregate of a body may
 * resolve to instead of the builtin one, and the types a bare type name may resolve to instead of the builtin one.
 * `path === null`: the path cannot be named, so any may.
 */
function userDefinitionsOf(
  supplementary: Supplementary,
  path: readonly string[] | null,
  covered: ReadonlySet<string>
): UserDefinitions {
  if (path === null) {
    return {
      unknownSchema: true,
      operators: [],
      functions: [],
      types: null,
      catalogTypes: supplementary.catalogTypes,
    }
  }
  const reached = new Set(path)
  const named = (list: SupplementaryName[]): string[] => [
    ...new Set(list.filter((d) => reached.has(d.schema)).map((d) => d.name)),
  ]
  // `pg_catalog` is searched first unless the path lists it: only a schema before its place can hide a builtin type, one
  // after it (all of the path where it is not listed) gives the types that no builtin has the name of
  const at = path.indexOf('pg_catalog')
  const listed = listedTypesOf(supplementary)
  const typesOf = (schema: string) => ({
    schema,
    names: [...new Set(listed.filter((t) => t.schema === schema).map((t) => t.name))],
    complete: covered.has(schema),
  })
  return {
    unknownSchema: false,
    operators: named(supplementary.userOperators),
    functions: named(supplementary.userFunctions),
    types: (at < 0 ? [] : path.slice(0, at)).map(typesOf),
    typesAfter: (at < 0 ? path : path.slice(at + 1)).map(typesOf),
    catalogTypes: supplementary.catalogTypes,
  }
}

/**
 * The tracer's catalog: every exposed relation plus the relations outside the exposed schemas that exposed views
 * select from (`Supplementary.referencedRelations`). Views carry their `pg_get_viewdef` text, which the tracer
 * parses on demand. Pure.
 */
export function buildTraceCatalog(
  supplementary: Supplementary,
  options: BuildTraceCatalogOptions = {}
): TraceCatalog {
  const relations = [...supplementary.relations, ...supplementary.referencedRelations].map(
    toCatalogRelation
  )
  const searchPath = options.searchPath ?? ['public']
  const covered = new Set([
    ...supplementary.schemas,
    ...(options.exposedSchemas ?? exposedSchemasOf(supplementary)),
  ])
  const aggregateOverloads = aggregateOverloadsOf(
    supplementary,
    options.functionPath === undefined ? searchPath : options.functionPath,
    covered
  )
  // only a function body is resolved along a search path: a view's text names every definition outside `pg_catalog`
  const userDefinitions =
    options.functionPath === undefined
      ? undefined
      : userDefinitionsOf(supplementary, options.functionPath, covered)
  const casts = supplementary.casts.map((c) => ({
    source: c.source,
    target: c.target,
    method: c.method,
  }))
  const arrayTypes = [...supplementary.types, ...supplementary.referencedTypes].flatMap((t) =>
    typeof t.element === 'string' ? [{ schema: t.schema, name: t.name, element: t.element }] : []
  )
  return {
    relations,
    ...(options.searchPath ? { searchPath: options.searchPath } : {}),
    aggregateOverloads,
    ...(userDefinitions ? { userDefinitions } : {}),
    casts,
    userEqualities: supplementary.userOperators
      .filter((o) => o.name === '=')
      .map(({ left, right }) => ({
        ...(left === undefined ? {} : { left }),
        ...(right === undefined ? {} : { right }),
      })),
    ...(arrayTypes.length > 0 ? { arrayTypes } : {}),
    listedTypes: describedTypesOf(supplementary).map(({ schema, name }) => ({ schema, name })),
  }
}

/** The types the supplementary lists: all of the covered schemas, those that an exposed relation or function reaches elsewhere. */
function listedTypesOf(supplementary: Supplementary): SupplementaryName[] {
  return [
    ...supplementary.types,
    ...supplementary.referencedTypes,
    ...supplementary.referencedEnums,
  ]
}

/**
 * Whether the catalog says what a domain is over: a spelling, neither absent nor empty (the planner's `TypeItem`). The
 * one condition of a domain a chain can follow and of a type the catalog describes (`describedTypesOf`).
 */
const hasBase = (t: SupplementaryType): boolean => t.base != null && t.base.trim() !== ''

/**
 * The listed types the catalog describes: a domain without a usable base (`hasBase`) is not one (the acquisition always
 * gives it), so it is a type the catalog does not tell of, which the tracer reads as unresolved rather than as a type
 * with no base.
 */
function describedTypesOf(supplementary: Supplementary): SupplementaryName[] {
  return [
    ...[...supplementary.types, ...supplementary.referencedTypes].filter(
      (t) => !(t.kind === 'd' && !hasBase(t))
    ),
    ...supplementary.referencedEnums,
  ]
}

/** The schemas of the relations the catalog lists, the exposed schemas when nothing says better. */
function exposedSchemasOf(supplementary: Supplementary): string[] {
  return [...supplementary.relations, ...supplementary.referencedRelations].map((r) => r.schema)
}

/**
 * The schemas a function that sets its own `search_path` resolves names in, in order: `value` is split the way
 * PostgreSQL splits it (comma separated identifiers, a quoted one kept as written with `""` for a quote, an
 * unquoted one folded to lower case). `undefined` when the path cannot be resolved statically (`$user`, a temporary
 * schema) or does not parse: the function is not traced then.
 */
function parseSearchPath(value: string): string[] | undefined {
  const names: string[] = []
  let i = 0
  const n = value.length
  const blank = (c: string | undefined): boolean =>
    c === ' ' || c === '\t' || c === '\n' || c === '\r'
  for (;;) {
    while (blank(value[i])) i++
    let name = ''
    if (value[i] === '"') {
      i++
      for (;;) {
        if (i >= n) return undefined
        if (value[i] === '"') {
          if (value[i + 1] !== '"') break
          i++
        }
        name += value[i++]
      }
      i++
    } else {
      const start = i
      while (i < n && value[i] !== ',' && !blank(value[i])) i++
      if (i === start) return undefined
      name = value.slice(start, i).replace(/[A-Z]/g, (c) => c.toLowerCase())
    }
    names.push(name)
    while (blank(value[i])) i++
    if (i >= n) break
    if (value[i] !== ',') return undefined
    i++
  }
  if (names.some((x) => x === '$user' || x === 'pg_temp' || /^pg_temp_\d+$/.test(x)))
    return undefined
  return names
}

/**
 * The schemas of a search path that can be read for a relation name: `pg_catalog` is dropped (it holds no relation the
 * tracer reads) and the list ends before the first schema the catalog does not list completely (one that is not
 * `exposed`), because a relation of that schema could take the name and nothing after it is sound.
 */
function completePrefix(names: readonly string[], exposed: ReadonlySet<string>): string[] {
  const path: string[] = []
  for (const name of names) {
    if (name === 'pg_catalog') continue
    if (!exposed.has(name)) break
    if (!path.includes(name)) path.push(name)
  }
  return path
}

/**
 * One tracer input per single-body `LANGUAGE sql` function of the exposed schemas: its body, the columns of its result
 * (`output`, what `routineOutput` says of it: the OUT / `RETURNS TABLE` columns or the attributes of a row type, and none
 * for a value, which has the one unnamed column) and its parameter names. A function whose result has no columns the
 * catalog knows (`record` with no OUT column, a row type it does not describe) has no input. The search path of a function
 * is its own schema followed by `searchPath`, or the one its own `SET search_path` names (`ownSearchPath`).
 */
export function buildFunctionTraceInputs(
  supplementary: Supplementary,
  options: BuildTraceCatalogOptions = {}
): {
  schema: string
  name: string
  argTypes: string[]
  function: SupplementaryFunction
  output: RoutineOutput
  input: TraceInput
}[] {
  const base = options.searchPath ?? ['public']
  const exposed = new Set(
    options.exposedSchemas ??
      [...supplementary.relations, ...supplementary.referencedRelations].map((r) => r.schema)
  )
  const types = routineTypesOf(supplementary, options.plannedTables)
  // one catalog per search path: the functions of a schema share it
  const catalogs = new Map<string, TraceCatalog>()
  const out: ReturnType<typeof buildFunctionTraceInputs> = []
  const overloaded = overloadedFunctions(supplementary.functions)
  for (const fn of supplementary.functions) {
    if (fn.language !== 'sql' || !fn.source) continue
    const output = routineOutput(fn, types)
    // a result whose columns are not known has none to follow, and one the planner cannot expand has none to bind a verdict to
    if (output.body.mode === 'unknown') continue
    const fields = wireFieldsOf(output)
    if (output.wire.form !== 'value' && fields === undefined) continue
    const columns = fields === undefined ? [''] : fields.map((f) => f.name)
    // the schemas the body resolves a function name in, whole: any of them may hold an overload of `count`
    let functionPath = [fn.schema, ...base]
    if (fn.searchPath != null) {
      const own = parseSearchPath(fn.searchPath)
      if (!own) continue
      // `SET search_path = ''` is stored as `""`: an empty identifier names no schema
      functionPath = own.filter((name) => name !== '')
    }
    // the schemas it resolves a relation name in: the path up to the first one the catalog does not list completely
    const searchPath = completePrefix(functionPath, exposed)
    const catalogKey = JSON.stringify([searchPath, functionPath])
    let catalog = catalogs.get(catalogKey)
    if (!catalog) {
      catalog = buildTraceCatalog(supplementary, {
        searchPath,
        exposedSchemas: [...exposed],
        functionPath,
      })
      catalogs.set(catalogKey, catalog)
    }
    out.push({
      schema: fn.schema,
      name: fn.name,
      argTypes: fn.argTypes,
      function: fn,
      output,
      input: {
        sql: fn.source,
        columns,
        body: output.body,
        catalog,
        parameters: fn.argNames ?? fn.argTypes.map(() => ''),
        parameterTypes: fn.argTypes,
        functionName: fn.name,
        setof: fn.returns.setof,
        ...(overloaded(fn) ? { overloaded: true } : {}),
      },
    })
  }
  return out
}

// ---------------------------------------------------------------------------------------------------------------
// JSON Schema input (design v5 §6.1)
// ---------------------------------------------------------------------------------------------------------------

/** One JSON/JSONB column and the JSON Schema its validated CHECK constraints prove for every stored value. */
export interface JsonSchemaColumn {
  schema: string
  table: string
  column: string
  /** The column's type as `format_type` spells it: `json` or `jsonb` */
  columnType: string
  /** The constraint's schema, or `{ allOf: [...] }` when several constraints apply. Feed to `jsonSchemaToTs`. */
  jsonSchema: unknown
  /** The constraints it came from */
  constraints: string[]
}

/** A constraint that mentions `json(b)_matches_schema` but proves nothing usable, and why. */
export interface IgnoredJsonSchemaCheck {
  schema: string
  table: string
  constraint: string
  reason: string
}

export interface JsonSchemaInput {
  columns: JsonSchemaColumn[]
  ignored: IgnoredJsonSchemaCheck[]
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = any

const MATCHES_SCHEMA: Record<string, string> = {
  jsonb_matches_schema: 'jsonb',
  json_matches_schema: 'json',
}

/** `'...'::json` or `'...'` */
function constantString(node: Node): string | undefined {
  if (node?.TypeCast) return constantString(node.TypeCast.arg)
  return node?.A_Const?.sval?.sval
}

/** A bare column reference, possibly cast (`data::jsonb`): the column name. */
function columnName(node: Node): string | undefined {
  if (node?.TypeCast) return columnName(node.TypeCast.arg)
  const fields: Node[] | undefined = node?.ColumnRef?.fields
  const last = fields?.[fields.length - 1]?.String?.sval
  return fields && fields.every((f) => f.String) ? last : undefined
}

interface Parsed {
  column: string
  schema: string
}

/** `func('const', col)` -> the column and the parsed schema, or a reason. */
function matchCall(node: Node, wanted: string | undefined): Parsed | string {
  const call = node?.FuncCall
  if (!call) return 'not a call of json(b)_matches_schema'
  const funcname: string = call.funcname?.[call.funcname.length - 1]?.String?.sval
  if (!Object.hasOwn(MATCHES_SCHEMA, funcname)) return 'not a call of json(b)_matches_schema'
  const [schemaArg, columnArg] = call.args ?? []
  const text = constantString(schemaArg)
  if (text === undefined) return 'the schema argument is not a constant'
  const column = columnName(columnArg)
  if (column === undefined) return 'the instance argument is not a plain column'
  if (wanted !== undefined && column !== wanted) {
    return 'the IS NULL guard is not on the validated column'
  }
  try {
    return { column, schema: JSON.parse(text) }
  } catch {
    return 'the schema argument is not valid JSON'
  }
}

const AND_EXPR = 'AND_EXPR'
const OR_EXPR = 'OR_EXPR'

/**
 * A term of a conjunction: `matches(const, col)` or `col IS NULL OR matches(const, col)` (either order). The
 * second form still bounds every non-null value, which is all a type needs.
 */
function matchTerm(node: Node): Parsed | string {
  const bool = node?.BoolExpr
  if (bool?.boolop === OR_EXPR) {
    const args: Node[] = bool.args ?? []
    const nullTests = args.filter((a) => a.NullTest)
    const calls = args.filter((a) => !a.NullTest)
    if (args.length === 2 && nullTests.length === 1 && calls.length === 1) {
      const test = nullTests[0].NullTest
      if (test.nulltesttype !== 'IS_NULL') return 'an OR with a test other than IS NULL'
      // A guard that is not the validated column itself (an expression, another column) can hold while the value
      // is anything, so it must not be read as "NULL or valid".
      const guarded = columnName(test.arg)
      if (guarded === undefined) return 'the IS NULL guard is not a plain column'
      return matchCall(calls[0], guarded)
    }
    return 'an OR of something other than `col IS NULL` and the schema check'
  }
  return matchCall(node, undefined)
}

function conjunctionTerms(node: Node): Node[] {
  // pg_get_constraintdef wraps the expression in redundant parentheses; the parser drops them
  if (node?.BoolExpr?.boolop === AND_EXPR)
    return (node.BoolExpr.args as Node[]).flatMap(conjunctionTerms)
  return [node]
}

/** `CHECK ((expr)) NO INHERIT NOT VALID` -> `expr`, and whether the constraint is `NO INHERIT` */
function checkExpression(
  definition: string
): { expression: string; noInherit: boolean } | undefined {
  const match = /^CHECK \((.*?)\)((?: NO INHERIT| NOT VALID)*)$/s.exec(definition.trim())
  return match ? { expression: match[1]!, noInherit: match[2]!.includes(' NO INHERIT') } : undefined
}

export interface BuildJsonSchemaOptions {
  /** PostgreSQL grammar of the parser. Defaults to 17. */
  pgVersion?: 15 | 16 | 17
}

/**
 * The JSON Schema input: for every validated CHECK constraint that is a plain conjunction of
 * `jsonb_matches_schema('<constant>', col)` / `json_matches_schema(...)` terms (each optionally guarded by
 * `col IS NULL OR`), the schema of the column. Several constraints on a column become an `allOf`. A `NOT VALID` or
 * `NO INHERIT` constraint (a query of the table also returns the rows of its descendants), a non-constant schema or any other shape lands in `ignored` with the reason, never in `columns`.
 *
 * Constraint definitions are parsed with libpg_query, hence asynchronous. Only columns of type `json` / `jsonb` are
 * reported.
 */
export async function buildJsonSchemaInput(
  supplementary: Supplementary,
  options: BuildJsonSchemaOptions = {}
): Promise<JsonSchemaInput> {
  const parser = new PgParser<17>({ version: options.pgVersion ?? 17 })
  await parser.ready
  const relations = new Map(
    [...supplementary.relations, ...supplementary.referencedRelations].map((r) => [
      relationKey(r.schema, r.name),
      r,
    ])
  )
  const byColumn = new Map<string, { schemas: unknown[]; column: JsonSchemaColumn }>()
  const ignored: IgnoredJsonSchemaCheck[] = []

  for (const check of supplementary.jsonSchemaChecks) {
    const skip = (reason: string) =>
      ignored.push({
        schema: check.schema,
        table: check.table,
        constraint: check.constraint,
        reason,
      })
    if (!check.validated) {
      skip('NOT VALID: the constraint says nothing about rows already stored')
      continue
    }
    const definition = checkExpression(check.definition)
    if (definition === undefined) {
      skip('not a CHECK constraint definition')
      continue
    }
    if (definition.noInherit) {
      skip(
        'NO INHERIT: the constraint says nothing about the rows of the tables inheriting from this one'
      )
      continue
    }
    const { expression } = definition
    const parsed = await parser.parse(`select ${expression}`)
    const stmt: Node = parsed.error
      ? undefined
      : (parsed.tree.stmts as Node[] | undefined)?.[0]?.stmt
    const target: Node = stmt?.SelectStmt?.targetList?.[0]
    const root: Node = target?.ResTarget?.val
    if (!root) {
      skip('the constraint expression could not be parsed')
      continue
    }
    const terms: Parsed[] = []
    let reason: string | undefined
    for (const term of conjunctionTerms(root)) {
      const matched = matchTerm(term)
      if (typeof matched === 'string') {
        reason = `not a plain conjunction of schema checks: ${matched}`
        break
      }
      terms.push(matched)
    }
    if (reason !== undefined) {
      skip(reason)
      continue
    }
    const relation = relations.get(relationKey(check.schema, check.table))
    for (const term of terms) {
      const column = relation?.columns.find((c) => c.name === term.column)
      if (!column || (column.type !== 'json' && column.type !== 'jsonb')) {
        skip(`column \`${term.column}\` is not a json or jsonb column`)
        continue
      }
      const key = JSON.stringify([check.schema, check.table, term.column])
      const entry = byColumn.get(key)
      if (entry) {
        entry.schemas.push(term.schema)
        if (!entry.column.constraints.includes(check.constraint)) {
          entry.column.constraints.push(check.constraint)
        }
      } else {
        byColumn.set(key, {
          schemas: [term.schema],
          column: {
            schema: check.schema,
            table: check.table,
            column: term.column,
            columnType: column.type,
            jsonSchema: undefined,
            constraints: [check.constraint],
          },
        })
      }
    }
  }
  const columns = [...byColumn.values()].map(({ schemas, column }) => ({
    ...column,
    jsonSchema: schemas.length === 1 ? schemas[0] : { allOf: schemas },
  }))
  return { columns, ignored }
}
