/**
 * Serialization target for {@link encodeFilterValue}.
 *
 * - `'postgrest-list'`: PostgREST `in.(...)` lists and logic-tree values.
 * - `'pg-array'`: PostgreSQL `{...}` array literals.
 */
export type FilterEncodingContext = 'postgrest-list' | 'pg-array'

/**
 * Scalar primitive values accepted by {@link encodeFilterValue}.
 */
export type FilterPrimitiveValue = string | number | boolean | null | Date

/**
 * Scalar or flat array values accepted by {@link encodeFilterValue}.
 */
export type FilterValue = FilterPrimitiveValue | readonly FilterPrimitiveValue[]

const POSTGREST_LIST_RESERVED_REGEXP = /[,()"\\\r\n]/
const NULL_LITERAL_REGEXP = /^null$/i

function quoteAndEscape(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function needsPostgrestListQuoting(value: string): boolean {
  return (
    value === '' ||
    value !== value.trim() ||
    NULL_LITERAL_REGEXP.test(value) ||
    POSTGREST_LIST_RESERVED_REGEXP.test(value)
  )
}

function encodeString(value: string, context: FilterEncodingContext): string {
  if (context === 'pg-array') {
    return quoteAndEscape(value)
  }
  return needsPostgrestListQuoting(value) ? quoteAndEscape(value) : value
}

function encodePrimitive(value: unknown, context: FilterEncodingContext): string {
  if (value === null) {
    return context === 'pg-array' ? 'NULL' : 'null'
  }

  if (typeof value === 'string') {
    return encodeString(value, context)
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError(`Filter number must be finite, received ${value}`)
    }
    return String(value)
  }

  if (typeof value === 'boolean') {
    return String(value)
  }

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new TypeError('Invalid Date passed to encodeFilterValue')
    }
    return encodeString(value.toISOString(), context)
  }

  if (value === undefined) {
    throw new TypeError('Filter value cannot be undefined')
  }

  if (Array.isArray(value)) {
    throw new TypeError('Nested arrays are not supported in filter values')
  }

  if (typeof value === 'object') {
    throw new TypeError('Unsupported object passed as filter value')
  }

  throw new TypeError(`Unsupported filter value type: ${typeof value}`)
}

/**
 * Encode a filter value (or flat array of values) for a PostgREST list/logic-tree
 * or PostgreSQL array-literal context.
 *
 * @param value - Scalar or flat array filter value to serialize
 * @param context - Target encoding grammar (`'postgrest-list'` or `'pg-array'`)
 * @returns The encoded string representation ready for PostgREST filter syntax
 *
 * @example PostgREST list context
 * ```ts
 * encodeFilterValue(['a,b', 'say "hi"', 42], 'postgrest-list')
 * // => '("a,b","say \\"hi\\"",42)'
 * ```
 *
 * @example PostgreSQL array-literal context
 * ```ts
 * encodeFilterValue(['a,b', null, 'null'], 'pg-array')
 * // => '{"a,b",NULL,"null"}'
 * ```
 */
export function encodeFilterValue(value: FilterValue, context: FilterEncodingContext): string {
  if (context !== 'postgrest-list' && context !== 'pg-array') {
    throw new TypeError(`Unsupported filter encoding context: ${String(context)}`)
  }

  if (Array.isArray(value)) {
    const encodedItems: string[] = []
    for (let i = 0; i < value.length; i++) {
      encodedItems.push(encodePrimitive(value[i], context))
    }
    const joined = encodedItems.join(',')
    return context === 'pg-array' ? `{${joined}}` : `(${joined})`
  }

  return encodePrimitive(value, context)
}
