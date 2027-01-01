// PostgREST reads quoted values in an `in` list using backslash escapes.
// `,` and parentheses end the element; quotes and backslashes must also be
// quoted so they reach the parser instead of breaking out of the element.
const POSTGREST_LIST_RESERVED_CHARS_REGEXP = /[,()"\\]/

// PostgreSQL array literals quote elements containing separators, braces,
// whitespace, quotes, or backslashes, escaping quotes and backslashes with a
// backslash.
const POSTGREST_ARRAY_RESERVED_CHARS_REGEXP = /[,{}"\\\s]/

function quotePostgrestValue(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/**
 * Format one element of an `in` / `not.in` list the way PostgREST parses it.
 */
export function formatListValue(value: unknown): string {
  if (
    typeof value === 'string' &&
    (value === '' || POSTGREST_LIST_RESERVED_CHARS_REGEXP.test(value))
  ) {
    return quotePostgrestValue(value)
  }
  return `${value}`
}

/**
 * Format an array filter value as a PostgreSQL array literal.
 */
export function formatArrayLiteral(values: readonly unknown[]): string {
  return `{${values
    .map((value) => {
      if (
        typeof value === 'string' &&
        (value === '' || /^null$/i.test(value) || POSTGREST_ARRAY_RESERVED_CHARS_REGEXP.test(value))
      ) {
        return quotePostgrestValue(value)
      }
      return `${value}`
    })
    .join(',')}}`
}
