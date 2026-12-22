// What a chain reads when no generated entry covers it and the policy is loose: the relation's Row from the client's
// Database. A select that names columns only reads exactly those; anything else (an embed, an alias, a cast, a path,
// an aggregate, a spread) can't be typed from the Database, so it reads its plain columns next to `any` keys.

// ---------------------------------------------------------------- the select, split
type Space = ' ' | '\n' | '\t' | '\r'
type TrimL<S extends string> = S extends `${Space}${infer R}` ? TrimL<R> : S
type TrimR<S extends string> = S extends `${infer R}${Space}` ? TrimR<R> : S
type Trim<S extends string> = TrimL<TrimR<S>>

// the number of times `C` occurs in `S`
type Count<
  S extends string,
  C extends string,
  N extends unknown[] = [],
> = S extends `${string}${C}${infer R}` ? Count<R, C, [...N, 0]> : N['length']
// a piece with as many `)` as `(`: only the commas outside every embed split the select
type Balanced<S extends string> = S extends `${string}(${string}`
  ? Count<S, '('> extends Count<S, ')'>
    ? true
    : false
  : true

// The items of a select at the top level (a comma inside an embed's parentheses doesn't split), last item first.
type Split<
  Q extends string,
  Open extends string = '',
  Rev extends string[] = [],
> = Q extends `${infer H},${infer T}`
  ? Balanced<`${Open}${H}`> extends true
    ? Split<T, '', [`${Open}${H}`, ...Rev]>
    : Split<T, `${Open}${H},`, Rev>
  : [`${Open}${Q}`, ...Rev]

// ---------------------------------------------------------------- the key an item outputs
type LastAfter<S extends string, C extends string> = S extends `${string}${C}${infer R}`
  ? LastAfter<R, C>
  : S
type Digit = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9'
type Digits<S extends string> = S extends `${Digit}${infer R}`
  ? R extends ''
    ? true
    : Digits<R>
  : false
// a json path segment that is an array index (`0`, `-1`, whitespace aside): `"0"` is a key
type IsIndex<S extends string> =
  Trim<S> extends infer T extends string
    ? T extends `-${infer D}`
      ? Digits<Trim<D>>
      : Digits<T>
    : never
type AfterArrow<S extends string> = S extends `>${infer R}` ? R : S
// the name a json path outputs, walking its segments: a key names the path, an index leaves the name as it was, so
// the path is named after its last key, else the column (`data->a->0` is `a`, `data->>0` is `data`)
type PathName<T extends string, Name extends string> = T extends `${infer S}->${infer R}`
  ? PathName<AfterArrow<R>, IsIndex<S> extends true ? Name : S>
  : IsIndex<T> extends true
    ? Name
    : T
// the name of an item with no alias: an embed or an aggregate (`tags!inner(id)` is `tags`, `id.count()` is `count`),
// a json path (`data->a->>b` is `b`), else the item itself
type NameOf<I extends string> = I extends `${infer H}(${string}`
  ? LastAfter<H extends `${infer N}!${string}` ? N : H, '.'>
  : I extends `${infer C}->${infer T}`
    ? PathName<AfterArrow<T>, C>
    : I
// The key a name outputs, as the request sends it: whitespace is dropped outside double quotes, and a name the quotes
// wrap is the text inside. A name that still holds whitespace or a quote it doesn't wrap can't be told, so it may
// output any key (`string`, as a spread does) rather than claim a column.
type KeyOf<N extends string> =
  Trim<N> extends infer T extends string
    ? T extends `"${infer Q}"`
      ? Q extends `${string}"${string}`
        ? string
        : Q
      : T extends `${string}"${string}` | `${string}${Space}${string}`
        ? string
        : T
    : never
// A spread's fields are its embed's, so it may output any key: `string` drops every plain column before it.
type OutKey<I extends string> = I extends `...${string}`
  ? string
  : I extends `${infer A}:${infer R}`
    ? R extends `:${string}`
      ? KeyOf<NameOf<Trim<A>>> // a cast keeps the name of what it casts
      : KeyOf<A> // an alias
    : KeyOf<NameOf<I>>

// ---------------------------------------------------------------- the plain columns
// Walks the items from the last: the later item wins a repeated name (as `JSON.parse` keeps the last value), so a plain
// column an item after it outputs again isn't the column's value. `*` outputs the star's columns. Resolves to
// `[the plain columns that are what they say, whether every item was a plain column or `*`]`.
type Scan<
  Rev extends string[],
  Cols,
  Star,
  Later extends string = never,
  Picked extends string = never,
  Only extends boolean = true,
> = Rev extends [infer I extends string, ...infer Rest extends string[]]
  ? Trim<I> extends infer T extends string
    ? T extends '*'
      ? Scan<
          Rest,
          Cols,
          Star,
          Later | (Star & string),
          Picked | Exclude<Star & string, Later>,
          Only
        >
      : T extends Cols
        ? T extends Later
          ? Scan<Rest, Cols, Star, Later, Picked, Only>
          : Scan<Rest, Cols, Star, Later | T, Picked | T, Only>
        : Scan<Rest, Cols, Star, Later | OutKey<T>, Picked, false>
    : never
  : [Picked, Only]

// the members of `Row` named by `K`, rewritten as one object. The conditional keeps the alias (and `Row`, the whole
// relation) off the result, so a hover prints the picked members.
type PickPlain<Row, K> = [K] extends [unknown]
  ? { [P in keyof Row as P extends K ? (P extends string ? `${P}` : P) : never]: Row[P] }
  : never

/**
 * The row of a select literal `Q` the Database can't place: exactly the columns when it names only columns, else
 * the columns it names next to `any` keys. `Star` is what a `*` selects.
 */
export type FallbackRow<Row, Q extends string, Star> =
  Scan<Split<Q>, keyof Row, keyof Star> extends [infer P extends string, infer Only]
    ? Only extends true
      ? PickPlain<Row, P>
      : PickPlain<Row, P> & { [k: string]: any }
    : never

// ---------------------------------------------------------------- computed fields
// A computed field is a function whose only argument is the relation's row (PostgREST leaves it out of `*`).
type IsUnion<T, U = T> = [T] extends [never]
  ? false
  : T extends U
    ? [U] extends [T]
      ? false
      : true
    : never
type SameKeys<A, B> = [keyof A] extends [keyof B]
  ? [keyof B] extends [keyof A]
    ? true
    : false
  : false
// The type of a function's only argument when it has exactly one and it is required, whatever it is called. No
// argument (`never`, `Record<PropertyKey, never>`), an optional one and several all resolve to `never`.
type SoleRequiredArgument<Args> = [Args] extends [never]
  ? never
  : IsUnion<keyof Args> extends true
    ? never
    : {} extends Args
      ? never
      : Args[keyof Args]
// per overload: the argument is matched on its keys, not its type, so a `Row` whose column types were overridden still
// matches the generated `Row` the argument references
type IsComputedFunction<Fn, Row> = Fn extends { Args: infer Args }
  ? [SoleRequiredArgument<Args>] extends [never]
    ? false
    : SameKeys<SoleRequiredArgument<Args>, Row>
  : false

/**
 * The computed fields of a relation: the names it declares in `ComputedFields`, else, for types generated before
 * relations declared them (`Fns` is the schema's functions, `never` where nothing is to be inferred), the functions
 * named like a `Row` key that take the row.
 */
export type ComputedOf<Rel, Row, Fns> = 'ComputedFields' extends keyof Rel
  ? Rel extends { ComputedFields?: infer F extends string }
    ? string extends F
      ? never // the generic shapes (`GenericTable`) type it `string`: that names no field, and a `string` key drops the row's index
      : F
    : never
  : [Fns] extends [never]
    ? never
    : {
        [K in keyof Row]: K extends keyof Fns
          ? true extends IsComputedFunction<Fns[K], Row>
            ? K
            : never
          : never
      }[keyof Row]
