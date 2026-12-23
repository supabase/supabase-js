/**
 * Helpers for the arguments of a read-only function call.
 *
 * A read-only call (`get` or `head`) sends each argument as a query parameter
 * named after it. PostgREST does not hand every query parameter of
 * `/rpc/{function}` to the function, so some arguments only reach it in the
 * JSON body of a `POST`.
 */

/**
 * Query parameters that PostgREST reads as an option of the request: vertical
 * filtering, `columns`, `on_conflict`, ordering, pagination and the logical
 * operators. An argument with one of these names never reaches the function.
 */
const REQUEST_OPTIONS = [
  'select',
  'columns',
  'on_conflict',
  'order',
  'limit',
  'offset',
  'and',
  'or',
]

/**
 * Operators that make PostgREST read a query parameter as a filter on the rows
 * the function returns.
 */
const FILTER_OPERATORS = [
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'like',
  'ilike',
  'match',
  'imatch',
  'cs',
  'cd',
  'ov',
  'sl',
  'sr',
  'nxl',
  'nxr',
  'adj',
  'in',
  'is',
  'isdistinct',
  'fts',
  'plfts',
  'phfts',
  'wfts',
]

/**
 * The start of a value that PostgREST parses as a filter: a `not.` negation,
 * or an operator, optionally with a modifier in parentheses such as
 * `fts(english)` or `like(any)`, followed by a dot.
 */
const FILTER_PREFIX = new RegExp(`^(?:not|(?:${FILTER_OPERATORS.join('|')})(?:\\([^)]*\\))?)\\.`)

/** A plain object, a `Date`, or an array that holds one of them. */
function isObject(value: unknown): boolean {
  return (
    value !== null && typeof value === 'object' && (!Array.isArray(value) || value.some(isObject))
  )
}

/**
 * Whether an argument reaches the function when it is sent as a query
 * parameter.
 *
 * It does not when:
 * - its name is one PostgREST reads as a request option, or contains a `.`,
 *   which PostgREST reads as the path of an embedded resource;
 * - its value is `null`, which a query parameter can only carry as the text
 *   `null`;
 * - its value is an object, which has no query parameter form;
 * - its value starts like a filter, such as `eq.1` or `not.available`:
 *   PostgREST then filters the result with it and calls the function without
 *   the argument.
 *
 * An `undefined` value is left out of the request, so it is never in the way.
 */
export function reachesFunctionAsQueryParam(name: string, value: unknown): boolean {
  if (value === undefined) return true
  if (REQUEST_OPTIONS.includes(name) || name.includes('.')) return false
  if (value === null || isObject(value)) return false
  // An array travels as an array literal, which starts with a brace.
  if (Array.isArray(value)) return true

  return !FILTER_PREFIX.test(`${value}`)
}
