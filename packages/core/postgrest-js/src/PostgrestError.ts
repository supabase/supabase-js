/**
 * The error codes PostgREST itself returns, from
 * {@link https://docs.postgrest.org/en/stable/references/errors.html}.
 *
 * - `PGRST0xx`: the database connection.
 * - `PGRST1xx`: the request (for example `PGRST116`, `.single()` got zero or
 *   more than one row, and `PGRST103`, the requested range is not
 *   satisfiable).
 * - `PGRST2xx`: the schema cache (for example `PGRST202`, function not found,
 *   and `PGRST205`, table not found).
 * - `PGRST3xx`: the JWT.
 */
export type PostgrestServerErrorCode =
  | 'PGRST000'
  | 'PGRST001'
  | 'PGRST002'
  | 'PGRST003'
  | 'PGRST100'
  | 'PGRST101'
  | 'PGRST102'
  | 'PGRST103'
  | 'PGRST105'
  | 'PGRST106'
  | 'PGRST107'
  | 'PGRST108'
  | 'PGRST111'
  | 'PGRST112'
  | 'PGRST114'
  | 'PGRST115'
  | 'PGRST116'
  | 'PGRST117'
  | 'PGRST118'
  | 'PGRST120'
  | 'PGRST121'
  | 'PGRST122'
  | 'PGRST123'
  | 'PGRST124'
  | 'PGRST125'
  | 'PGRST126'
  | 'PGRST127'
  | 'PGRST128'
  | 'PGRST129'
  | 'PGRST200'
  | 'PGRST201'
  | 'PGRST202'
  | 'PGRST203'
  | 'PGRST204'
  | 'PGRST205'
  | 'PGRST300'
  | 'PGRST301'
  | 'PGRST302'
  | 'PGRST303'
  | 'PGRSTX00'

/**
 * The `code` of a {@link PostgrestError}: one of the PostgREST codes, a
 * Postgres SQLSTATE such as `42501` (insufficient privilege) or `23505`
 * (unique violation), or an empty string for an error raised before a
 * response arrived, such as a network failure. The PostgREST codes are listed
 * for autocompletion; any other string is accepted.
 */
export type PostgrestErrorCode = PostgrestServerErrorCode | (string & {})

/**
 * Error format
 *
 * Returned by every PostgREST request that fails. When something fails, the
 * single most useful field is usually `hint` — Postgres often returns the
 * actionable fix there, not in `message`. Always log the full object (e.g.
 * `console.error(error)`); logging only `error.message` hides the hint.
 *
 * Read the fields in roughly this order of usefulness:
 *
 * - `hint` — actionable guidance from the database when available. For
 *   permission-denied errors (`42501`), this is the literal SQL to fix the
 *   problem, e.g.
 *   `"Grant the required privileges to the current role with: GRANT SELECT ON public.users TO anon;"`.
 *   Missing column? `hint` suggests the column you probably meant. Whenever
 *   Postgres knows the fix, it puts it in `hint`.
 * - `code` — stable error code from PostgREST (e.g. `PGRST301`) or Postgres
 *   (e.g. `42501`). Branch on this rather than on `message` text.
 * - `details` — extra context, often the offending value, key, or row.
 * - `message` — human-readable summary. Useful in UI strings; less useful
 *   for debugging.
 *
 * {@link https://postgrest.org/en/stable/api.html?highlight=options#errors-and-http-status-codes}
 */
export default class PostgrestError extends Error {
  details: string
  hint: string
  code: PostgrestErrorCode

  /**
   * @example
   * ```ts
   * import PostgrestError from '@supabase/postgrest-js'
   *
   * throw new PostgrestError({
   *   message: 'Row level security prevented the request',
   *   details: 'RLS denied the insert',
   *   hint: 'Check your policies',
   *   code: 'PGRST301',
   * })
   * ```
   */
  constructor(context: { message: string; details: string; hint: string; code: string }) {
    super(context.message)
    this.name = 'PostgrestError'
    this.details = context.details
    this.hint = context.hint
    this.code = context.code
  }

  toJSON(): {
    name: string
    message: string
    details: string
    hint: string
    code: PostgrestErrorCode
  } {
    return {
      name: this.name,
      message: this.message,
      details: this.details,
      hint: this.hint,
      code: this.code,
    }
  }
}

/**
 * The fields every PostgREST error carries, whether it is a {@link PostgrestError}
 * instance, the plain object a query resolves with, or an error after a JSON round
 * trip. `details` and `hint` can be `null` in the plain forms.
 */
export interface PostgrestErrorLike {
  message: string
  code: PostgrestErrorCode
  details: string | null
  hint: string | null
}

/**
 * Returns `true` for a {@link PostgrestError} and for the plain error object a
 * query resolves with (`{ error }`), which has the same fields but is not an
 * instance of the class. It also matches an error after a JSON round trip,
 * for example one passed from a server to a client component.
 *
 * The check is structural: an object with a string `message` and `code`, and
 * `details` and `hint` that are each a string or `null`. A match is narrowed to
 * {@link PostgrestErrorLike}, which has only those fields, because a plain or
 * deserialized error has no `toJSON()` and can carry `null` in `details` and
 * `hint`. A value already typed
 * as {@link PostgrestError}, such as the `error` of a query response, keeps that
 * type. Use `instanceof PostgrestError` when you need the class.
 *
 * @example
 * ```ts
 * import { isPostgrestError } from '@supabase/postgrest-js'
 *
 * try {
 *   await supabase.from('users').select().single().throwOnError()
 * } catch (error) {
 *   if (isPostgrestError(error) && error.code === 'PGRST116') {
 *     // no row, or more than one
 *   }
 * }
 * ```
 */
export function isPostgrestError(value: unknown): value is PostgrestErrorLike {
  if (value instanceof PostgrestError) {
    return true
  }
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const candidate = value as Record<string, unknown>
  const isStringOrNull = (field: unknown) => typeof field === 'string' || field === null
  return (
    typeof candidate.message === 'string' &&
    typeof candidate.code === 'string' &&
    isStringOrNull(candidate.details) &&
    isStringOrNull(candidate.hint)
  )
}
