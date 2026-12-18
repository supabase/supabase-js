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

/**
 * The columns of the rows a function returns where its OUT, INOUT and TABLE columns are them: it returns `record` or one
 * scalar (`f(OUT a int, OUT b int)`, `RETURNS TABLE (a int)`, `f(INOUT n int)`). A function that returns a named row type
 * returns the attributes of that type, whatever its one OUT column is called (`f(OUT u users)` answers the columns of
 * `users`, not a `u` key): `undefined`, as for a function with no OUT column.
 */
function outColumnRows(
  fn: Pick<RoutineOverload, 'returns' | 'outColumns'>
): { name: string; type: string }[] | undefined {
  const { kind, type } = fn.returns
  return (kind === 'scalar' || type === 'record') && fn.outColumns?.length
    ? fn.outColumns
    : undefined
}

/**
 * What a routine returns, decided once for everything that reads its result (the printer's descriptor, the tracer's
 * output columns): the OUT columns (`columns`), an anonymous `record` with none (`record`), a named row type (`row`:
 * the row type of a relation, a composite, or a domain over one, which the catalog counts as a row type: its attributes
 * are those of the type underneath, `attributesOf`) or a scalar (`scalar`, `void` included).
 */
export type RoutineShape =
  | { shape: 'columns'; columns: { name: string; type: string }[] }
  | { shape: 'record' }
  | { shape: 'row'; type: string }
  | { shape: 'scalar' }

export function routineShape(fn: Pick<RoutineOverload, 'returns' | 'outColumns'>): RoutineShape {
  const columns = outColumnRows(fn)
  if (columns !== undefined) return { shape: 'columns', columns }
  const { kind, type } = fn.returns
  if (kind !== 'composite') return { shape: 'scalar' }
  return type === 'record' ? { shape: 'record' } : { shape: 'row', type }
}

/** Every overload of every function of the exposed schemas, in the catalog's order (schema, name, then oid). */
export function routineOverloads(
  supplementary: Pick<Supplementary, 'functions'>
): RoutineOverload[] {
  return supplementary.functions.map(routineOverload)
}
