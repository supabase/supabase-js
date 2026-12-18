import { relationKey } from '../keys'
import {
  attributesOf,
  catalogTypeFacts,
  normalizeType,
  rowTypeOf,
  type CompositeAttribute,
  type TypeContext,
} from '../printer/pg-types'
import type { RoutineArgMode, Supplementary, SupplementaryFunction } from './types'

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
  outColumns: { name: string; type: string }[] | null
  returns: { kind: 'scalar' | 'composite'; setof: boolean; type: string }
  volatility: 'immutable' | 'stable' | 'volatile'
  /** `proisstrict` */
  strict: boolean
  /** `pg_language.lanname` */
  language: string
  /** `prosrc` of a `LANGUAGE sql` function; null for other languages and for `BEGIN ATOMIC` bodies */
  source: string | null
  /** The function's own `SET search_path`, as stored; null when it sets none */
  searchPath: string | null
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

/** The descriptor of one function: its arguments, result, volatility, strictness, language and body. */
export function routineOverload(fn: SupplementaryFunction): RoutineOverload {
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
  }
}

/** What the types of the catalog say of a routine's result: whether a type is a domain, and the attributes of a row type. */
export interface RoutineTypes {
  /** Whether `type` is a domain, over whatever the chain ends in, however long the chain is */
  isDomain(type: string): boolean
  /**
   * The attributes of the row type `type` is: the row type of a relation, a composite, or the one under a domain over
   * either. `undefined` for a type the catalog does not describe (a row type of `pg_catalog`, one of a schema it does not
   * list): its attributes are not known.
   */
  attributes(type: string): readonly CompositeAttribute[] | undefined
}

/**
 * The types of `supplementary` as one routine result reads them, whoever asks: the tracer's inputs, the printer's
 * descriptors and the override validator build it from the same catalog, so they cannot read a result differently.
 * A relation counts whether the API exposes it or a body only refers to it.
 */
export function routineTypesOf(
  supplementary: Pick<
    Supplementary,
    'types' | 'referencedTypes' | 'relations' | 'referencedRelations' | 'composites'
  >
): RoutineTypes {
  const { domains, arrays } = catalogTypeFacts([
    ...supplementary.types,
    ...supplementary.referencedTypes,
  ])
  const context: TypeContext = {
    enums: new Set(),
    composites: new Set(supplementary.composites.map((c) => relationKey(c.schema, c.name))),
    relations: new Map(
      [...supplementary.relations, ...supplementary.referencedRelations].map((r) => [
        relationKey(r.schema, r.name),
        rowTypeOf(r.columns),
      ])
    ),
    domains,
    arrays,
  }
  return {
    isDomain: (type) => {
      const { schema, name, dims } = normalizeType(type)
      return dims === 0 && schema !== undefined && domains.has(relationKey(schema, name))
    },
    attributes: (type) => attributesOf(type, context, supplementary.composites),
  }
}

/** Types no catalog describes: what a routine result is where only its declaration is at hand. */
export const UNDESCRIBED_TYPES: RoutineTypes = {
  isDomain: () => false,
  attributes: () => undefined,
}

/** One column of the rows a routine answers, as PostgREST exposes it. */
export interface WireField {
  /** The position among the columns, from 1: the declared order of OUT columns, the `attnum` order of an attribute */
  ordinal: number
  name: string
  type: string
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
    /** The OUT, INOUT and TABLE columns in order; null for a function that has none */
    out: readonly { name: string; type: string }[] | null
  }
  body: RoutineBody
  wire: RoutineWire
}

const wireFields = (columns: readonly CompositeAttribute[]): WireField[] =>
  columns.map((c, i) => ({ ordinal: i + 1, name: c.name, type: c.type }))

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
    domain: types.isDomain(type),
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
  return {
    declared,
    body: !attributes
      ? { mode: 'unknown' }
      : declared.domain
        ? { mode: 'whole', type }
        : { mode: 'attributes', types: attributes.map((a) => a.type), composite: type },
    wire: { form: 'row', type, fields: attributes && wireFields(attributes) },
  }
}

/** Every overload of every function of the exposed schemas, in the catalog's order (schema, name, then oid). */
export function routineOverloads(
  supplementary: Pick<Supplementary, 'functions'>
): RoutineOverload[] {
  return supplementary.functions.map(routineOverload)
}
