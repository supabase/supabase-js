/**
 * The scanner works on calls by method name, whatever the receiver is. These lists name the builder methods it
 * understands. A type test (`test/method-drift.test.ts`) checks them against postgrest-js's builders, so a new filter
 * method can't ship without scanner coverage.
 */

/** Builder methods whose first argument is a column (`const C extends string`). */
export const COLUMN_METHODS = [
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'like',
  'likeAllOf',
  'likeAnyOf',
  'ilike',
  'ilikeAllOf',
  'ilikeAnyOf',
  'regexMatch',
  'regexIMatch',
  'is',
  'isDistinct',
  'in',
  'notIn',
  'contains',
  'containedBy',
  'rangeGt',
  'rangeGte',
  'rangeLt',
  'rangeLte',
  'rangeAdjacent',
  'overlaps',
  'textSearch',
  'not',
  'filter',
  'order',
] as const

/** The method whose argument is an object whose keys are columns. */
export const MATCH_METHODS = ['match'] as const

/**
 * Methods with a `{ referencedTable }` option naming an embed. `order` and `filter` are in `COLUMN_METHODS` too; with
 * the option, the column belongs to the embed and `@t` is recorded instead.
 */
export const REFERENCED_TABLE_METHODS = ['order', 'filter', 'or', 'limit', 'range'] as const

/** Position of the options argument in each `REFERENCED_TABLE_METHODS` call. */
export const OPTIONS_ARG_INDEX: Record<(typeof REFERENCED_TABLE_METHODS)[number], number> = {
  order: 1,
  filter: 3,
  or: 1,
  limit: 1,
  range: 2,
}

export type ColumnMethod = (typeof COLUMN_METHODS)[number]
export type ReferencedTableMethod = (typeof REFERENCED_TABLE_METHODS)[number]

export const MUTATION_METHODS = {
  insert: 'POST',
  upsert: 'POST',
  update: 'PATCH',
  delete: 'DELETE',
} as const

export const COLUMN_METHOD_SET: ReadonlySet<string> = new Set(COLUMN_METHODS)
export const MATCH_METHOD_SET: ReadonlySet<string> = new Set(MATCH_METHODS)
export const REFERENCED_TABLE_METHOD_SET: ReadonlySet<string> = new Set(REFERENCED_TABLE_METHODS)

/**
 * Receivers whose `.from()` is never a builder (`Array.from('x')`, `client.storage.from(bucket)`): not a chain root,
 * so not a PostgREST call. A receiver is its own name (`Readable`) or the property it is read through (`.storage`):
 * a documented heuristic, since the scanner has no types. Anything else with a `from` or `rpc` method is credible.
 */
export const NOT_A_CLIENT = new Set([
  'Array',
  'Buffer',
  'Observable',
  'Object',
  'Map',
  'Set',
  'Iterator',
  'Readable',
  'ReadableStream',
  'Writable',
  'Duplex',
  'Transform',
  'PassThrough',
  'KeyObject',
  'DynamoDBDocument',
  'DynamoDBDocumentClient',
  'storage',
  'Int8Array',
  'Uint8Array',
  'Uint8ClampedArray',
  'Int16Array',
  'Uint16Array',
  'Int32Array',
  'Uint32Array',
  'Float32Array',
  'Float64Array',
  'BigInt64Array',
  'BigUint64Array',
])

/**
 * Members that are never a client only when reached through their namespace, by member name and the name of the
 * object it is read from (`Temporal.Instant.from(x)`): another `.Instant` can be anything.
 */
export const NOT_A_CLIENT_NAMESPACED: ReadonlyMap<string, string> = new Map([
  ['Instant', 'Temporal'],
])

/**
 * What can follow `.from(x)` / `.rpc(x)` on a PostgREST builder. A `.from()` whose result is used through any other
 * method (`.pipe()`, `.map()`, `.upload()`) is not one.
 */
export const BUILDER_METHODS: ReadonlySet<string> = new Set([
  ...COLUMN_METHODS,
  ...MATCH_METHODS,
  ...REFERENCED_TABLE_METHODS,
  ...Object.keys(MUTATION_METHODS),
  'select',
  'schema',
  'single',
  'maybeSingle',
  'csv',
  'geojson',
  'explain',
  'rollback',
  'maxAffected',
  'abortSignal',
  'returns',
  'overrideTypes',
  'cast',
  'retry',
  'throwOnError',
  'setHeader',
  'stripNulls',
  'then',
  'catch',
  'finally',
])

/** Past this many alternatives (nested conditionals) a value counts as unresolved. */
export const MAX_RESOLVED_VALUES = 256

/**
 * Past this many requests (relations x selects x columns) one call plans, the call counts as unresolved: each of
 * the alternatives of a call is planned against each of the other's, so three small unions multiply.
 */
export const MAX_CALL_REQUESTS = 1024

/** Fallback pairs planned per file (v5 §4.2). */
export const FALLBACK_PAIR_LIMIT = 64
