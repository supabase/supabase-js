import PostgrestError from '../PostgrestError'
import { ContainsNull } from '../select-query-parser/types'
import { SelectQueryError } from '../select-query-parser/utils'
import { ClientServerOptions, Fetch } from './common/common'

/**
 * Response format
 *
 * {@link https://github.com/supabase/supabase-js/issues/32}
 */
interface PostgrestResponseBase {
  /** HTTP status code of the response. */
  status: number
  /**
   * HTTP reason phrase of the response, e.g. `"OK"`.
   *
   * May be an empty string: HTTP/2 and HTTP/3 don't carry reason phrases, so
   * responses over those protocols (e.g. browser requests to Supabase) have no
   * `statusText`. Rely on `status` instead of this value.
   */
  statusText: string
}
export interface PostgrestResponseSuccess<T> extends PostgrestResponseBase {
  success: true
  error: null
  data: T
  count: number | null
}
export interface PostgrestResponseFailure extends PostgrestResponseBase {
  success: false
  error: PostgrestError
  data: null
  count: null
}

// TODO: in v3:
// - remove PostgrestResponse and PostgrestMaybeSingleResponse
// - rename PostgrestSingleResponse to PostgrestResponse
export type PostgrestSingleResponse<T> = PostgrestResponseSuccess<T> | PostgrestResponseFailure
export type PostgrestMaybeSingleResponse<T> = PostgrestSingleResponse<T | null>
export type PostgrestResponse<T> = PostgrestSingleResponse<T[]>

/**
 * OpenAPI description served by PostgREST at the REST root (`GET /`).
 *
 * PostgREST emits OpenAPI 2.0 (Swagger), so the version lives in `swagger`.
 * OpenAPI 2.0 requires only `swagger`, `info` and `paths`; a PostgREST
 * `db-root-spec` override may leave out any other field. Only the top level
 * is typed here; the contents of `paths`, `definitions` and `parameters`
 * follow the OpenAPI 2.0 specification and vary with the PostgREST version.
 *
 * {@link https://docs.postgrest.org/en/stable/references/api/openapi.html}
 */
export interface PostgrestOpenApiSpec {
  swagger: string
  info: Record<string, unknown>
  host?: string
  basePath?: string
  paths: Record<string, Record<string, unknown>>
  definitions?: Record<string, Record<string, unknown>>
  parameters?: Record<string, Record<string, unknown>>
  [key: string]: unknown
}

/**
 * Per-request options for `.from()` queries. These override the
 * corresponding client-level defaults for a single query.
 */
export type PostgrestQueryBuilderOptions = {
  /** A custom fetch implementation for this request only. The client's `wrapFetch` and `timeout` apply to it as well. */
  fetch?: Fetch
  /** Override the client-level URL length limit for this request. */
  urlLengthLimit?: number
  /** Override the client-level retry setting for this request. */
  retry?: boolean
}

export type DatabaseWithOptions<Database, Options extends ClientServerOptions> = {
  db: Database
  options: Options
}

// https://twitter.com/mattpocockuk/status/1622730173446557697
export type Prettify<T> = { [K in keyof T]: T[K] } & {}

// Rejects excess properties that aren't in Base.
// Works around TypeScript not checking excess properties on generic parameters.
export type RejectExcessProperties<Base, Row> = Row & {
  [K in Exclude<keyof Row, keyof Base>]: never
}

// https://github.com/sindresorhus/type-fest
export type SimplifyDeep<Type, ExcludeType = never> = ConditionalSimplifyDeep<
  Type,
  ExcludeType | NonRecursiveType | Set<unknown> | Map<unknown, unknown>,
  object
>
type ConditionalSimplifyDeep<
  Type,
  ExcludeType = never,
  IncludeType = unknown,
> = Type extends ExcludeType
  ? Type
  : Type extends IncludeType
    ? { [TypeKey in keyof Type]: ConditionalSimplifyDeep<Type[TypeKey], ExcludeType, IncludeType> }
    : Type
type NonRecursiveType = BuiltIns | Function | (new (...arguments_: any[]) => unknown)
type BuiltIns = Primitive | void | Date | RegExp
type Primitive = null | undefined | string | number | boolean | symbol | bigint

export type IsValidResultOverride<Result, NewResult, ErrorResult, ErrorNewResult> =
  // A null branch (a HEAD request's data) accepts any override shape.
  [Result] extends [null]
    ? true
    : Result extends null
      ? never
      : Result extends any[]
        ? NewResult extends any[]
          ? // Both are arrays - valid
            true
          : ErrorResult
        : NewResult extends any[]
          ? ErrorNewResult
          : // Neither are arrays - valid
            true
/**
 * Utility type to check if array types match between Result and NewResult.
 * Returns either the valid NewResult type or an error message type.
 */
export type CheckMatchingArrayTypes<Result, NewResult> =
  // If the result is a QueryError we allow the user to override anyway. Not distributive, so a
  // nullable result is checked as a whole.
  [Result] extends [SelectQueryError<string>]
    ? NewResult
    : // The shape check reads the non-null part, so a nullable result does not leak its null branch
      // into the error.
      IsValidResultOverride<
          [Exclude<Result, null>] extends [never] ? Result : Exclude<Result, null>,
          NewResult,
          {
            Error: 'Type mismatch: Cannot cast array result to a single object. Use .overrideTypes<Array<YourType>> or .returns<Array<YourType>> (deprecated) for array results or .single() to convert the result to a single object'
          },
          {
            Error: 'Type mismatch: Cannot cast single object to array type. Remove Array wrapper from return type or make sure you are not using .single() up in the calling chain'
          }
        > extends infer ValidationResult
      ? ValidationResult extends true
        ? // Preserve the optionality of the result if the overridden type is an object (case of chaining with `maybeSingle`)
          ContainsNull<Result> extends true
          ? NewResult | null
          : NewResult
        : // contains the error
          ValidationResult
      : never

type Simplify<T> = T extends object ? { [K in keyof T]: T[K] } : T

// Extract only explicit (non-index-signature) keys.
type ExplicitKeys<T> = {
  [K in keyof T]: string extends K ? never : K
}[keyof T]

type MergeExplicit<New, Row> = {
  // We merge all the explicit keys which allows merge and override of types like
  // { [key: string]: unknown } and { someSpecificKey: boolean }
  [K in ExplicitKeys<New> | ExplicitKeys<Row>]: K extends keyof New
    ? K extends keyof Row
      ? Row[K] extends SelectQueryError<string>
        ? New[K]
        : // Check if the override is on a embedded relation (array)
          New[K] extends any[]
          ? Row[K] extends any[]
            ? // Only object elements merge; an array of primitives is replaced.
              IsPlainObject<NonNullable<New[K][number]>> extends true
              ? IsPlainObject<NonNullable<Row[K][number]>> extends true
                ? number extends New[K]['length']
                  ? Array<
                      | Simplify<
                          MergeDeep<NonNullable<New[K][number]>, NonNullable<Row[K][number]>>
                        >
                      | (null extends New[K][number] ? null : never)
                    >
                  : // A tuple override keeps its positions
                    New[K]
                : New[K]
              : // An array of primitives, nullable elements or a tuple is replaced as written.
                New[K]
            : New[K]
          : // Check if both properties are objects omitting a potential null union
            IsPlainObject<NonNullable<New[K]>> extends true
            ? IsPlainObject<NonNullable<Row[K]>> extends true
              ? // If they are, use the new override as source of truth for the optionality
                ContainsNull<New[K]> extends true
                ? // If the override wants to preserve optionality
                  Simplify<MergeDeep<NonNullable<New[K]>, NonNullable<Row[K]>>> | null
                : // If the override wants to enforce non-null result
                  Simplify<MergeDeep<New[K], NonNullable<Row[K]>>>
              : New[K] // Override with New type if Row isn't an object
            : New[K] // Override primitives with New type
      : New[K] // Add new properties from New
    : K extends keyof Row
      ? Row[K] // Keep existing properties not in New
      : never
}

type MergeDeep<New, Row> = Simplify<
  MergeExplicit<New, Row> &
    // Intersection here is to restore dynamic keys into the merging result
    // eg:
    // {[key: number]: string}
    // or Record<string, number | null>
    (string extends keyof Row ? { [K: string]: Row[string] } : {})
>

// Helper to check if a type is a plain object (not an array)
type IsPlainObject<T> = T extends any[] ? false : T extends object ? true : false

// Merge the new result with the original (Result) when merge option is true.
// If NewResult is an array, merge each element.
export type MergePartialResult<NewResult, Result, Options> = Options extends { merge: true }
  ? Result extends any[]
    ? NewResult extends any[]
      ? Array<MergeIfObjects<NewResult[number], Result[number]>>
      : never
    : MergeIfObjects<NewResult, Result>
  : NewResult

// MergeDeep maps over keys, which turns a primitive into its prototype's methods: only merge objects.
type MergeIfObjects<New, Row> =
  IsPlainObject<New> extends true
    ? // An untyped row keeps the merge it always had, so undeclared fields stay readable.
      0 extends 1 & Row
      ? Simplify<MergeDeep<New, Row>>
      : IsPlainObject<Row> extends true
        ? Simplify<MergeDeep<New, Row>>
        : New
    : New

// The response shape after `stripNulls()`: PostgREST drops object keys whose value is null, at every
// depth, while null array elements stay.
export type StripNulls<T> = 0 extends 1 & T
  ? T
  : T extends string | number | boolean | bigint | symbol | null | undefined
    ? // Includes SelectQueryError, which is a string intersection
      T
    : T extends Date | ((...args: never[]) => unknown)
      ? T
      : T extends readonly unknown[]
        ? // A mapped array type keeps tuples positional
          { [K in keyof T]: StripNulls<T[K]> }
        : T extends object
          ? string extends keyof T
            ? // An index signature (the generated recursive `Json`) is kept as declared, and only the
              // keys spelled out next to it are transformed.
              [NamedKeys<T>] extends [never]
              ? T
              : { [K in keyof T as string extends K ? K : never]: T[K] } & StripNullsKeys<
                  Pick<T, NamedKeys<T>>
                >
            : StripNullsKeys<T>
          : T

// Property keys besides index signatures (a key-remapping form keeps them next to an index signature).
type NamedKeys<T> = keyof {
  [K in keyof T as string extends K ? never : number extends K ? never : K]: 1
}

type StripNullsKeys<T> = Prettify<
  { [K in keyof T as null extends T[K] ? never : K]: StripNulls<T[K]> } & {
    [K in keyof T as null extends T[K] ? K : never]?: StripNulls<Exclude<T[K], null>>
  }
>
