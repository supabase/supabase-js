/**
 * Any JSON value: what a `json` / `jsonb` column holds when no schema narrows it, and what the generated types print
 * for one.
 */
export type Json = string | number | boolean | null | { [k: string]: Json | undefined } | Json[]

/**
 * A JSON value as an argument: `const` inference reads a literal as readonly arrays and objects, which `Json` does
 * not accept.
 */
export type JsonIn =
  | string
  | number
  | boolean
  | null
  | { readonly [k: string]: JsonIn | undefined }
  | readonly JsonIn[]

/**
 * One step of a JSON path as the generator prints it: `data->servers->0->>region` is
 * `[{ op: '->'; key: 'servers' }, { op: '->'; index: 0 }, { op: '->>'; key: 'region' }]`. A key and an index are
 * different steps: `->'0'` reads the member of an object (and is NULL on an array), `->0` the element of an array (and is
 * NULL on an object).
 */
export type PgrstJsonStep =
  | { readonly op: '->' | '->>'; readonly key: string }
  | { readonly op: '->' | '->>'; readonly index: number }

// The walk keeps SQL NULL apart from JSON `null`: a value that is not there (a missing or optional member, an index past
// the end, a step through a scalar, a `null` or an absent value) is `undefined`, a JSON `null` stays `null`. Only the
// last step tells them together again, as the response does (both are `null` there).
type IsAny<T> = 0 extends 1 & T ? true : false

// The members of `T` it declares by name: not those an index signature (or a template pattern) only matches.
type OwnKeys<T> = keyof { [P in keyof T as {} extends Record<P, 1> ? never : P]: 1 }

// `->'key'` on an object: a declared member is what it is declared as (`undefined` where optional), a key only an index
// signature matches is its value or missing, any other key is missing
type KeyOf<M, K extends string> = K extends keyof M
  ? K extends OwnKeys<M>
    ? M[K]
    : M[K] | undefined
  : undefined

// `->n` on an array: a position the type knows (a tuple's, a variadic tuple's prefix) is its element, any other the
// element or missing; a fixed tuple has none past its end
type IndexOf<M extends readonly unknown[], I extends number> = `${I}` extends keyof M
  ? M[`${I}`]
  : number extends M['length']
    ? M[number] | undefined
    : `${I}` extends `-${string}`
      ? M[number] | undefined
      : undefined

// one step over every member of the value: a step through a SQL NULL or a JSON `null` is NULL, a key on an array and an
// index on an object are NULL
type StepOf<M, S> = M extends null | undefined
  ? undefined
  : S extends { readonly index: infer I extends number }
    ? M extends readonly unknown[]
      ? IndexOf<M, I>
      : undefined
    : S extends { readonly key: infer K extends string }
      ? M extends readonly unknown[]
        ? undefined
        : M extends object
          ? KeyOf<M, K>
          : undefined
      : never

// what an `any` or `unknown` value says is nothing more: it stays what it is
type Walk<T, P extends readonly PgrstJsonStep[]> = P extends readonly [
  infer S,
  ...infer R extends readonly PgrstJsonStep[],
]
  ? IsAny<T> extends true
    ? any
    : unknown extends T
      ? unknown
      : Walk<StepOf<T, S>, R>
  : T

// `->`: the member as it is, NULL where it is not there
type JsonOut<V> = IsAny<V> extends true ? any : V extends undefined ? null : V
// `->>`: text, NULL for a JSON `null` or a value that is not there; a string member keeps its literals
type TextOut<V> =
  IsAny<V> extends true
    ? string | null
    : unknown extends V
      ? string | null
      : V extends null | undefined
        ? null
        : V extends string
          ? V
          : string

/**
 * The value a path reads in a `json` / `jsonb` value of type `T`: what `->` returns, or what `->>` returns when the last
 * step is one.
 *
 * - `->` keeps the member's type, JSON `null` included where the member can be one; `->>` converts it to text: a string
 *   member keeps its literals, any other member is `string`, and a JSON `null` is SQL NULL.
 * - The result is `null` too wherever the path may not resolve: an optional or undeclared member, a key an index
 *   signature only matches, an element of an array past what the type knows (a tuple's own positions are known), a
 *   step through a value that can be `null`, or through one of the wrong kind (`->'0'` on an array, `->0` on an object).
 * - A value of unknown shape (`Json`) gives `Json` for `->` and `string | null` for `->>`.
 *
 * `T` is the type of the column as the response reads it, so a column that can be SQL NULL has `| null` in it.
 *
 * @example
 * ```ts
 * type Theme = PgrstJson<{ ui?: { theme: 'light' | 'dark' } }, [{ op: '->'; key: 'ui' }, { op: '->'; key: 'theme' }]>
 * // 'light' | 'dark' | null
 * ```
 */
export type PgrstJson<T, Path extends readonly PgrstJsonStep[]> = [T] extends [unknown]
  ? JsonOut<Walk<T, Path>>
  : never

/**
 * The value `->>` returns: {@link PgrstJson} converted to text. A string-literal member is kept, any other member
 * becomes `string`, and a JSON `null` or a path that does not resolve is `null`.
 *
 * @example
 * ```ts
 * type Size = PgrstJsonText<{ theme: 'light' | 'dark'; size: number }, [{ op: '->>'; key: 'size' }]>
 * // string
 * ```
 */
export type PgrstJsonText<T, Path extends readonly PgrstJsonStep[]> = [T] extends [unknown]
  ? TextOut<Walk<T, Path>>
  : never

/**
 * Whether the member a `->` path reads can be a JSON `null`, which an SQL `IS NOT NULL` test does not remove (it only
 * removes a SQL NULL: a missing member, or a NULL column). `true` when the value is of unknown shape. The generator prints
 * it on the filter entry of a `->` path.
 */
export type PgrstJsonNull<T, Path extends readonly PgrstJsonStep[]> = [T] extends [unknown]
  ? Walk<T, Path> extends infer V
    ? IsAny<V> extends true
      ? true
      : unknown extends V
        ? true
        : null extends V
          ? true
          : false
    : never
  : never
