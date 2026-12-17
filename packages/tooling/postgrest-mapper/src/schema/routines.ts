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
   * The identity of the overload, `schema.name(argument types)` as `regprocedure` writes it: the types are the input
   * arguments' (OUT columns are no part of it), and an identifier is quoted where it needs it. Unique per database.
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
 * The keywords `quote_ident` quotes: every one that is not unreserved (`pg_get_keywords()`, PostgreSQL 17). A server
 * older than that quotes a few of the JSON ones less; the catalog test checks the list against the server it runs on.
 */
const QUOTED_KEYWORDS: ReadonlySet<string> = new Set(
  `
  all analyse analyze and any array as asc asymmetric authorization between bigint binary bit boolean
  both case cast char character check coalesce collate collation column concurrently constraint create
  cross current_catalog current_date current_role current_schema current_time current_timestamp
  current_user dec decimal default deferrable desc distinct do else end except exists extract false
  fetch float for foreign freeze from full grant greatest group grouping having ilike in initially
  inner inout int integer intersect interval into is isnull join json json_array json_arrayagg
  json_exists json_object json_objectagg json_query json_scalar json_serialize json_table json_value
  lateral leading least left like limit localtime localtimestamp merge_action national natural nchar
  none normalize not notnull null nullif numeric offset on only or order out outer overlaps overlay
  placing position precision primary real references returning right row select session_user setof
  similar smallint some substring symmetric system_user table tablesample then time timestamp to
  trailing treat trim true union unique user using values varchar variadic verbose when where window
  with xmlattributes xmlconcat xmlelement xmlexists xmlforest xmlnamespaces xmlparse xmlpi xmlroot
  xmlserialize xmltable
`
    .trim()
    .split(/\s+/)
)

/** An identifier as `quote_ident` writes it: quoted unless it is lower case letters, digits and underscores, and no keyword. */
const identifier = (name: string): string =>
  /^[a-z_][a-z0-9_]*$/.test(name) && !QUOTED_KEYWORDS.has(name)
    ? name
    : `"${name.replace(/"/g, '""')}"`

/** The name of a function as `regprocedure` writes it, without its arguments: `schema.name`, each part quoted where it needs it. */
export const routineName = (schema: string, name: string): string =>
  `${identifier(schema)}.${identifier(name)}`

/**
 * The canonical signature of a function (`RoutineOverload.signature`): its name and its argument types, as `regprocedure`
 * writes them. Every place that names a function, a declaration included, goes through here.
 */
export function routineSignature(
  fn: Pick<SupplementaryFunction, 'schema' | 'name' | 'argTypes'>
): string {
  return `${routineName(fn.schema, fn.name)}(${fn.argTypes.join(',')})`
}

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
    signature: routineSignature(fn),
    args: fn.argTypes.map((type, i) => ({
      name: fn.argNames?.[i] ?? '',
      type,
      mode: fn.argModes[i]!,
      hasDefault: i >= firstDefault,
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

/** Every overload of every function of the exposed schemas, in the catalog's order (schema, name, then oid). */
export function routineOverloads(
  supplementary: Pick<Supplementary, 'functions'>
): RoutineOverload[] {
  return supplementary.functions.map(routineOverload)
}
