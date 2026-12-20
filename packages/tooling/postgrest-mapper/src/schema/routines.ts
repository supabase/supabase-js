import { relationKey } from '../keys'
import {
  attributesOf,
  catalogTypeFacts,
  normalizeType,
  rowTypeOf,
  type CompositeAttribute,
  type TypeContext,
} from '../printer/pg-types'
import type {
  RoutineArgMode,
  RoutineOutColumn,
  Supplementary,
  SupplementaryFunction,
} from './types'

/** One input argument of a routine overload. */
export interface RoutineArg {
  /** `''` for an unnamed argument */
  name: string
  /** `format_type`, schema qualified for every type outside `pg_catalog` */
  type: string
  mode: RoutineArgMode
  /** A call may leave it out: the trailing `pg_proc.pronargdefaults` input arguments have a default */
  hasDefault: boolean
  /** Its default is the NULL constant: a call that leaves it out sends NULL */
  nullDefault: boolean
}

/**
 * Everything the catalog says about one overload of a function of an exposed schema, in the shape a per-overload
 * descriptor and the proofs about a function body read. It is derived from `Supplementary.functions` and adds no
 * information of its own: that is `routineOverloads`.
 */
export interface RoutineOverload {
  schema: string
  name: string
  /**
   * The identity of the overload, `schema.name(argument types)` as the server's `regprocedure` writes it: the types are
   * the input arguments' (OUT columns are no part of it), and an identifier is quoted where it needs it. Unique per
   * database.
   */
  signature: string
  args: RoutineArg[]
  /** The OUT, INOUT and TABLE columns in order; null when the function has none */
  outColumns: RoutineOutColumn[] | null
  returns: SupplementaryFunction['returns']
  volatility: 'immutable' | 'stable' | 'volatile'
  /** `proisstrict` */
  strict: boolean
  /** `pg_language.lanname` */
  language: string
  /** `prosrc` of a `LANGUAGE sql` function; null for other languages and for `BEGIN ATOMIC` bodies */
  source: string | null
  /** The function's own `SET search_path`, as stored; null when it sets none */
  searchPath: string | null
  /**
   * Another function of the same schema and name exists, or its sibling count is missing (a snapshot taken before the
   * mapper kept it), which is not known to be none. A call of one then may resolve to another (a sibling with
   * defaults takes the same arguments), so no call is known to run this body
   */
  overloaded?: true
}

const VOLATILITY = { i: 'immutable', s: 'stable', v: 'volatile' } as const

/**
 * The name part of a signature, up to the parenthesis that opens its arguments: a name that is quoted may hold one
 * (`public."a(b"(text)` is the function `a(b`). The whole text when there is no argument list.
 */
export function signatureName(signature: string): string {
  let quoted = false
  for (let i = 0; i < signature.length; i++) {
    const char = signature[i]
    if (char === '"') quoted = !quoted
    else if (char === '(' && !quoted) return signature.slice(0, i)
  }
  return signature
}

/**
 * The descriptor of one function: its arguments, result, volatility, strictness, language and body. Unless the caller
 * says whether another routine has its name, the function is taken to have one when its sibling count is not a known 0.
 */
export function routineOverload(
  fn: SupplementaryFunction,
  overloaded = fn.siblings !== 0
): RoutineOverload {
  const firstDefault = fn.argTypes.length - fn.defaults
  return {
    schema: fn.schema,
    name: fn.name,
    signature: fn.signature,
    args: fn.argTypes.map((type, i) => ({
      name: fn.argNames?.[i] ?? '',
      type,
      mode: fn.argModes[i]!,
      hasDefault: i >= firstDefault,
      nullDefault: fn.nullDefaults[i]!,
    })),
    outColumns: fn.outColumns,
    returns: fn.returns,
    volatility: VOLATILITY[fn.volatility as keyof typeof VOLATILITY] ?? 'volatile',
    strict: fn.strict,
    language: fn.language,
    source: fn.source,
    searchPath: fn.searchPath,
    ...(overloaded ? { overloaded: true as const } : {}),
  }
}

/**
 * What the types of the catalog say of a routine's result: whether a type is a domain, and the attributes of a row type,
 * as the body of a function reads them and as the planner expands a call of it, which are not the same set.
 */
export interface RoutineTypes {
  /** Whether `type` is a domain, over whatever the chain ends in, however long the chain is */
  isDomain(type: string): boolean
  /**
   * The attributes of the row type `type` is, for the analysis of a body: the row type of a relation (one the API
   * exposes or one a body only refers to), a composite, or the one under a domain over either. `undefined` for a type the
   * catalog does not describe (a row type of `pg_catalog`, one of a schema it does not list): its attributes are not known.
   */
  attributes(type: string): readonly CompositeAttribute[] | undefined
  /**
   * The attributes of the row type `type` is that the planner expands a call into: those of a relation the API exposes
   * and of a composite of an exposed schema (`rpcRows`). `undefined` where `attributes` knows them and the planner does
   * not (the rows of a relation of a private schema): the columns of such a call are opaque to everyone who reads them.
   */
  wireAttributes(type: string): readonly CompositeAttribute[] | undefined
}

/**
 * The types of `supplementary` as one routine result reads them, whoever asks: the tracer's inputs, the printer's
 * descriptors and the override validator build it from the same catalog, so they cannot read a result differently.
 * A body reads a relation whether the API exposes it or the body only refers to it, the wire only the ones the planner
 * has: `planned` is their `relationKey`s (`readTables`: an exposed partition is not among them). A hand-built catalog with
 * no dump leaves it out, and every exposed relation is one.
 */
export function routineTypesOf(
  supplementary: Pick<
    Supplementary,
    'types' | 'referencedTypes' | 'relations' | 'referencedRelations' | 'composites'
  >,
  planned?: ReadonlySet<string>
): RoutineTypes {
  const { domains, arrays } = catalogTypeFacts([
    ...supplementary.types,
    ...supplementary.referencedTypes,
  ])
  const contextOf = (relations: readonly Supplementary['relations'][number][]): TypeContext => ({
    enums: new Set(),
    composites: new Set(supplementary.composites.map((c) => relationKey(c.schema, c.name))),
    relations: new Map(relations.map((r) => [relationKey(r.schema, r.name), rowTypeOf(r.columns)])),
    domains,
    arrays,
  })
  const body = contextOf([...supplementary.relations, ...supplementary.referencedRelations])
  const wire = contextOf(
    planned === undefined
      ? supplementary.relations
      : supplementary.relations.filter((r) => planned.has(relationKey(r.schema, r.name)))
  )
  return {
    isDomain: (type) => {
      const { schema, name, dims } = normalizeType(type)
      return dims === 0 && schema !== undefined && domains.has(relationKey(schema, name))
    },
    attributes: (type) => attributesOf(type, body, supplementary.composites),
    wireAttributes: (type) => attributesOf(type, wire, supplementary.composites),
  }
}

/** Types no catalog describes: what a routine result is where only its declaration is at hand. */
export const UNDESCRIBED_TYPES: RoutineTypes = {
  isDomain: () => false,
  attributes: () => undefined,
  wireAttributes: () => undefined,
}

/**
 * One column of the rows a routine answers, as PostgREST exposes it. A column is told by its `ordinal`: its name is how
 * the response presents it, and two columns can have one (`ambiguous`).
 */
export interface WireField {
  /** The position among the columns, from 1: the declared order of OUT columns, the `attnum` order of an attribute */
  ordinal: number
  name: string
  type: string
  /**
   * Another column of the rows has this name: PostgreSQL names an unnamed OUT column `column<n>`, which a column called
   * so can share (`OUT integer, OUT column1 text`). A call, a `Returns` and a declaration reach a column by its name, so
   * nothing is proven of, or declared for, such a column
   */
  ambiguous: boolean
}

/**
 * How the query of a `LANGUAGE sql` body becomes the value of the result (`check_sql_fn_retval`), whatever the wire
 * says of it. A scalar, an enum, a range or a domain returns exactly one column converted to the type, a domain over a
 * row type included (it is the scalar path). A row type or `record` takes either that one expression as a whole datum,
 * or one column per attribute.
 */
export type RoutineBody =
  /** One column, converted to `type` as an assignment: a scalar, an enum, a range, a domain over a scalar */
  | { mode: 'datum'; type: string }
  /** One column, converted to the domain `type` over a row type as a whole: its attributes are the wire's, not followed */
  | { mode: 'whole'; type: string }
  /**
   * One column per attribute, each converted to its type (`types`): the OUT columns, or the attributes of the row type
   * `composite`. One expression only is the whole datum where the attributes are not one (the row type it converts to
   * is `composite`, absent for OUT columns, which are the attributes of a `record`).
   */
  | { mode: 'attributes'; types: readonly string[]; composite?: string }
  /** The columns of the result are not known: a `record` with no OUT column, a row type the catalog does not describe */
  | { mode: 'unknown' }

/** What PostgREST exposes of a result: the attributes of the object a call reads, or none for a value. */
export type RoutineWire =
  /** A value: a scalar, an array, `void`, an anonymous `record` (the planner reads it as one scalar) */
  | { form: 'value' }
  /** The OUT, INOUT and TABLE columns of a function that returns `record` or one scalar */
  | { form: 'columns'; fields: readonly WireField[] }
  /** The attributes of the named row type the function returns, `undefined` where the catalog does not describe it: opaque */
  | { form: 'row'; type: string; fields: readonly WireField[] | undefined }

/**
 * What a routine returns, decided once for everything that reads its result (the tracer's inputs, the printer's
 * descriptors, `Database[...]['Functions'][...]['Returns']` and the override validator), in three layers. Each one
 * answers its own question: `declared` what the catalog says, `body` how the query of a body reaches it, `wire` the
 * columns PostgREST exposes. A NULL whole datum expands to NULL attributes, while a datum that is not NULL says nothing
 * of its attributes (`ExecMakeTableFunctionResult`).
 */
export interface RoutineOutput {
  declared: {
    /** `pg_proc.prorettype` as `format_type` spells it; `record` for an anonymous record and the OUT columns of a record */
    type: string
    setof: boolean
    /** `void`; one scalar (an array, an enum, a domain over one included); `record`; a named row type */
    kind: 'void' | 'scalar' | 'record' | 'composite'
    /** The type is a domain, a chain of any length: PostgreSQL returns it as one datum, whatever it is over */
    domain: boolean
    /**
     * `pg_type.typtype` of `type` (`b` base, `d` domain, `c` composite, `e` enum, `p` pseudo, `r` range, `m` multirange);
     * undefined in a snapshot that does not hold it, where `domain` is what the type listing says
     */
    typtype: string | undefined
    /** The OUT, INOUT and TABLE columns in order, each with the mode it is declared in; null for a function that has none */
    out: readonly RoutineOutColumn[] | null
  }
  body: RoutineBody
  wire: RoutineWire
}

const wireFields = (columns: readonly CompositeAttribute[]): WireField[] =>
  columns.map((c, i) => ({
    ordinal: i + 1,
    name: c.name,
    type: c.type,
    ambiguous: columns.some((other, j) => j !== i && other.name === c.name),
  }))

/**
 * The columns a call of the routine answers, in order: the OUT columns, or the attributes of the row type it returns.
 * `undefined` for a value, and for a row type the planner cannot expand (opaque: no column is known).
 */
export function wireFieldsOf(
  output: Pick<RoutineOutput, 'wire'>
): readonly WireField[] | undefined {
  const { wire } = output
  return wire.form === 'value' ? undefined : wire.fields
}

/**
 * The columns as the response object has them: one per name, the later of two that share it winning in the earlier's
 * place, as a JSON object reads a key twice (the printed planned rows keep the same rule, `uniqueMembers`).
 */
export function presentedFields(fields: readonly WireField[]): WireField[] {
  const byName = new Map<string, WireField>()
  for (const field of fields) byName.set(field.name, field)
  return [...byName.values()]
}

/**
 * The OUT columns are the columns of the rows where the function returns `record` or one scalar (`f(OUT a int, OUT b int)`,
 * `RETURNS TABLE (a int)`, `f(INOUT n int)`). A function that returns a named row type returns the attributes of that
 * type, whatever its one OUT column is called (`f(OUT u users)` answers the columns of `users`, not a `u` key).
 */
export function routineOutput(
  fn: Pick<RoutineOverload, 'returns' | 'outColumns'>,
  types: RoutineTypes
): RoutineOutput {
  const { kind, setof, type } = fn.returns
  const out = fn.outColumns?.length ? fn.outColumns : null
  const declared: RoutineOutput['declared'] = {
    type,
    setof,
    kind:
      kind === 'scalar'
        ? type === 'void'
          ? 'void'
          : 'scalar'
        : type === 'record'
          ? 'record'
          : 'composite',
    domain: fn.returns.typtype === undefined ? types.isDomain(type) : fn.returns.typtype === 'd',
    typtype: fn.returns.typtype,
    out,
  }
  if (out !== null && (kind === 'scalar' || type === 'record')) {
    return {
      declared,
      body: { mode: 'attributes', types: out.map((c) => c.type) },
      wire: { form: 'columns', fields: wireFields(out) },
    }
  }
  if (kind !== 'composite')
    return { declared, body: { mode: 'datum', type }, wire: { form: 'value' } }
  if (type === 'record') return { declared, body: { mode: 'unknown' }, wire: { form: 'value' } }
  const attributes = types.attributes(type)
  const exposed = types.wireAttributes(type)
  return {
    declared,
    body: !attributes
      ? { mode: 'unknown' }
      : declared.domain
        ? { mode: 'whole', type }
        : { mode: 'attributes', types: attributes.map((a) => a.type), composite: type },
    wire: { form: 'row', type, fields: exposed && wireFields(exposed) },
  }
}

/** Every overload of every function of the exposed schemas, in the catalog's order (schema, name, then oid). */
export function routineOverloads(
  supplementary: Pick<Supplementary, 'functions'>
): RoutineOverload[] {
  const overloaded = overloadedFunctions(supplementary.functions)
  return supplementary.functions.map((fn) => routineOverload(fn, overloaded(fn)))
}

/**
 * Whether another routine of the same schema and name exists (`RoutineOverload.overloaded`): another listed function, or
 * any other `pg_proc` entry the acquisition counted (`SupplementaryFunction.siblings`: a procedure or an aggregate too, as
 * PostgreSQL resolves a call among all of them). A function with no count (a snapshot taken before the mapper kept it) is
 * not known to have no sibling, so it counts as overloaded: only a counted 0 makes a function the sole one of its name.
 */
export function overloadedFunctions(
  functions: readonly Pick<SupplementaryFunction, 'schema' | 'name' | 'siblings'>[]
): (fn: Pick<SupplementaryFunction, 'schema' | 'name' | 'siblings'>) => boolean {
  const key = (fn: Pick<SupplementaryFunction, 'schema' | 'name'>): string =>
    JSON.stringify([fn.schema, fn.name])
  const counts = new Map<string, number>()
  for (const fn of functions) counts.set(key(fn), (counts.get(key(fn)) ?? 0) + 1)
  return (fn) => (counts.get(key(fn)) ?? 0) > 1 || fn.siblings !== 0
}
