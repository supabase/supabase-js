/**
 * The `select` query parameter postgrest-js sends for a column list (`select(['id', 'name'])`).
 *
 * A plain identifier is sent as it is. Any other name is double-quoted, so PostgREST reads it as one column name
 * whatever it holds: a comma, a parenthesis, a colon, a dot, `->`, `::`, `!`, `*` or whitespace. Inside the quotes
 * a backslash escapes the character after it, so `"` and `\` are sent as `\"` and `\\`. The result never holds
 * whitespace outside quotes, so it needs no `normalizeSelect`.
 */
export function serializeColumns(columns: readonly string[]): string {
  return columns
    .map((name) =>
      /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `"${name.replace(/[\\"]/g, '\\$&')}"`
    )
    .join(',')
}
