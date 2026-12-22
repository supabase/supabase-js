/**
 * The single place where a JS value becomes text in a PostgREST query string. Two grammars are involved, so there are
 * two encoders:
 *
 * - `encodeValue`: the value of an operator in a top-level query parameter (`col=eq.<value>`, an rpc `GET` argument).
 *   Upstream's `pSingleVal` takes the rest of the string literally, so nothing is quoted at this level, except inside
 *   the Postgres array literal an array becomes.
 * - `encodeFilterValue`: one value inside PostgREST's own list and logic-tree syntax (`in.(a,b)`, `or=(a.eq.x,...)`),
 *   where `,` and `)` end a value, so it must be quoted. Grammar: `pListElement`, `pLogicSingleVal` and `pQuotedValue`
 *   in PostgREST's `QueryParams.hs`.
 */

// Postgres array literal (`{a,b}`): an element needs double quotes when it is empty, holds a brace, comma, quote,
// backslash or whitespace, or reads as NULL. Quoting only when needed keeps ordinary URLs unchanged.
const ARRAY_ELEMENT_NEEDS_QUOTES = /^$|[{},"\\\s]|^null$/i
// `pQuotedValue` reads `\x` as `x`, and a value that is empty, holds `,` `(` `)` `"` `\`, or starts or ends with
// whitespace (stripped around the first value of a list and of a logic-tree filter) can't be read as a bare one. A
// value starting with `{` is quoted too: `pLogicSingleVal` tries `pPgArray` on it, which consumes the leading `{...}`
// and fails on anything after it (`{draft} v2`), whereas a quoted value is read as a whole.
const LIST_VALUE_NEEDS_QUOTES = /^$|^\{|[,()"\\]|^\s|\s$/

/** The one `JSON.stringify` replacer of the client: a `bigint` is sent as its decimal string, in bodies and queries. */
export const bigintReplacer = (_key: string, value: unknown): unknown =>
  typeof value === 'bigint' ? value.toString() : value

// An `Object.prototype` of any realm has a null prototype itself, which tells a plain object from a class instance
// (a longer chain) without comparing against this realm's `Object.prototype`.
const isPlainObject = (value: object): boolean => {
  const proto = Object.getPrototypeOf(value)
  return proto === null || Object.getPrototypeOf(proto) === null
}

// Dates are ISO strings, plain objects JSON, every other object (a `URL`, say) its string form.
const objectText = (value: object): string =>
  value instanceof Date
    ? value.toISOString()
    : isPlainObject(value)
      ? JSON.stringify(value, bigintReplacer)
      : String(value)

const quote = (text: string): string => `"${text.replace(/["\\]/g, '\\$&')}"`

const arrayElement = (element: unknown): string => {
  if (element === null || element === undefined) return 'NULL'
  if (Array.isArray(element)) return arrayLiteral(element)
  const text = typeof element === 'object' ? objectText(element) : String(element)
  return ARRAY_ELEMENT_NEEDS_QUOTES.test(text) ? quote(text) : text
}

const arrayLiteral = (elements: readonly unknown[]): string =>
  `{${Array.from(elements, arrayElement).join(',')}}`

/**
 * Text for a value in a top-level operator position: a `Date` is an ISO string, an array a Postgres array literal
 * (holes become `NULL`), a plain object its JSON text, and anything else, other objects included, its string form.
 * Throws on a value that can't be serialized (an invalid `Date`, a circular object).
 *
 * The empty array is `{{}}`, not `{}`: a `json` or `jsonb` column reads `{}` as an empty object, whereas `{{}}` is
 * still the empty array for an array column and is rejected as invalid JSON, so it never matches the wrong value. Only
 * the top level changes: inside a non-empty array an empty element is a sub-array and stays `{}`.
 */
export function encodeValue(value: unknown): string {
  if (Array.isArray(value)) return value.length === 0 ? '{{}}' : arrayLiteral(value)
  if (value !== null && typeof value === 'object') return objectText(value)
  return String(value)
}

/** `encodeFilterValue` for a value the types can't vouch for (`in()` takes what the column holds). */
export function encodeListValue(value: unknown): string {
  const text = encodeValue(value)
  return LIST_VALUE_NEEDS_QUOTES.test(text) ? quote(text) : text
}

/**
 * Encode a value to embed as one operand in PostgREST's own list and logic-tree syntax, where `,`, `(` and `)` are
 * structural: the operands of `or()` and `and()` strings (also under `referencedTable`), and the elements of a
 * parenthesized `in` list. It is the value `eq()` would send (`Date` as an ISO string, an array as a Postgres array
 * literal, an object as JSON, `null` as `null`), double-quoted and escaped when the syntax needs it.
 *
 * Don't use it for the value of `filter()` or `not()`: that is a top-level operator value, read literally, so the
 * quotes would arrive as part of the value. Pass the raw value there.
 *
 * @example
 * ```ts
 * const name = encodeFilterValue('Smith, John (Jr.)')
 * await supabase.from('users').select().or(`name.eq.${name},status.eq.active`)
 *
 * // a lone empty string must be written `("","")`: upstream reads `in.("")` as an empty list, as `.in()` knows
 * const values = ['a,b', 'c']
 * await supabase
 *   .from('users')
 *   .select()
 *   .filter('name', 'in', `(${values.map(encodeFilterValue).join(',')})`)
 * ```
 */
export const encodeFilterValue: (
  value: string | number | bigint | boolean | null | Date | readonly unknown[] | object
) => string = encodeListValue
