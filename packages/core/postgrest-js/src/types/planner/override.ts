import type { InvalidMethodError } from '../../PostgrestFilterBuilder'
import type { MState } from './lookup'

// ---------------------------------------------------------------- overrideTypes
// `overrideTypes` works on the result as the caller sees it: an array for rows, one object after `.single()`, and
// `| null` after `.maybeSingle()`. An array result takes an array override and a single row an object. A `null` on
// either side is set aside, and the check is not distributive: a nullable array stays one array. A declaration of
// `null` alone says nothing of a shape, and a readonly array is an array. A result that proves nothing (`unknown`: a
// dynamic projection, a function that returns `unknown`) has nothing to contradict, so it takes any; so does one that
// admits arrays and other values (the generated `Json`, a dispatch between a set and one value): the declaration is
// kept whole there, `Shape` being the only thing a refusal looks at.
type Shape<T> = [NonNullable<T>] extends [never]
  ? 'none'
  : [NonNullable<T>] extends [readonly unknown[]]
    ? 'array'
    : [Extract<NonNullable<T>, readonly unknown[]>] extends [never]
      ? 'plain'
      : 'mixed'
export type OverrideValid<Result, New> = unknown extends Result
  ? true
  : Shape<New> extends 'none'
    ? true
    : Shape<Result> extends 'mixed'
      ? true
      : Shape<Result> extends 'array'
        ? Shape<New> extends 'array'
          ? true
          : false
        : Shape<New> extends 'array'
          ? false
          : true

export type OverrideMismatch<Result> = [NonNullable<Result>] extends [readonly unknown[]]
  ? InvalidMethodError<'Type mismatch: Cannot cast array result to a single object. Use .overrideTypes<Array<YourType>> for array results or .single() to convert the result to a single object'>
  : InvalidMethodError<'Type mismatch: Cannot cast single object to array type. Remove Array wrapper from return type or make sure you are not using .single() up in the calling chain'>

type Simplify<T> = T extends object ? { [K in keyof T]: T[K] } : T
type IsPlainObject<T> = T extends readonly unknown[] ? false : T extends object ? true : false
// only the named keys: an index signature is not one
type ExplicitKeys<T> = { [K in keyof T]: string extends K ? never : K }[keyof T]

// merge all the explicit keys, which allows merging `{ [key: string]: unknown }` with `{ someSpecificKey: boolean }`
type MergeExplicit<New, Row> = {
  [K in ExplicitKeys<New> | ExplicitKeys<Row>]: K extends keyof New
    ? K extends keyof Row
      ? // an embedded relation (array)
        New[K] extends readonly unknown[]
        ? Row[K] extends readonly unknown[]
          ? Array<MergeElem<New[K][number], Row[K][number]>>
          : New[K]
        : // both objects, a possible null aside: the override decides the nullability
          IsPlainObject<NonNullable<New[K]>> extends true
          ? IsPlainObject<NonNullable<Row[K]>> extends true
            ? null extends New[K]
              ? Simplify<MergeDeep<NonNullable<New[K]>, NonNullable<Row[K]>>> | null
              : Simplify<MergeDeep<New[K], NonNullable<Row[K]>>>
            : New[K]
          : New[K]
      : New[K]
    : K extends keyof Row
      ? Row[K]
      : never
}
type MergeDeep<New, Row> = Simplify<
  MergeExplicit<New, Row> & (string extends keyof Row ? { [K: string]: Row[string] } : {})
>
// only an object row merges, with the null it admits aside: an element that is a primitive, an array, null or a union of
// those is the declaration's, whole (the object-key merge would collapse `number[] | null` to an object without null)
type IsRow<T> = [T] extends [never]
  ? false
  : [T] extends [readonly unknown[]]
    ? false
    : [T] extends [object]
      ? true
      : false
type MergeElem<N, R> =
  IsRow<NonNullable<N>> extends true
    ? Simplify<MergeDeep<NonNullable<N>, NonNullable<R>>> | Extract<N, null | undefined>
    : N

// `merge: false` replaces the result, anything else merges: an array override merges element by element. A result that
// admits arrays and other values (`Shape` 'mixed') has no one shape to merge with: the declaration is kept whole.
type MergePartial<New, Result, Options> = Options extends { merge: false }
  ? New
  : Shape<Result> extends 'mixed'
    ? New
    : Result extends readonly unknown[]
      ? New extends readonly unknown[]
        ? Array<MergeElem<New[number], Result[number]>>
        : never
      : MergeElem<New, Result>

// the new result: the override over a result that may be `null`, which stays. A result that proves nothing (`any`,
// `unknown`) has nothing to merge with: the override applies as is.
export type OverrideData<Result, New, Options> = unknown extends Result
  ? New
  : null extends Result
    ? MergePartial<New, NonNullable<Result>, Options> | null
    : MergePartial<New, Result, Options>

// the row the new descriptor carries. Where the response state supplies the array (rows, `.maybeSingle()`'s unwrap) the
// row is the data without it, and without its `null`, which `.maybeSingle()` supplies. Where the state returns the row
// as is (a one-cardinality call, `.single()`), the data stays whole, an array included (a scalar array); a `null` the
// override itself admits stays, since the response state never restores it.
// `Result` is the result the override replaces (omitted for an untyped one, whose shape is unknown). After
// `.maybeSingle()` a result that is an array is one element that is an array (a set of arrays), and an override over a
// result that proves nothing states the element: the list's array is already gone, so the array stays, whole.
// `OverrideValid` makes the override an array for a result that is one too. A result that admits arrays and other values
// (`Shape` 'mixed': the generated `Json`) has no element to take out of the declaration, which stays whole: a declaration
// of `number[] | number` keeps its array.
// `E` is the descriptor replaced: an element it can carry as NULL (a set of `int4` that holds one, one nullable scalar,
// the one-value member of a dispatch) stays one where the override admits `null`, which `.maybeSingle()` takes for its
// own (no row) and strips. A row that cannot be NULL keeps the strip, so a later `single()` still proves it. Precision
// loss: a dispatch between a set and one nullable value gives both members the one row type the override is, so the set's
// elements may be NULL too.
export type OverrideRow<
  Data,
  New,
  M extends MState,
  Result = unknown,
  E = unknown,
> = M['card'] extends 'maybe'
  ? unknown extends Result
    ? KeepsNull<NonNullable<Data>, New, E>
    : Shape<Result> extends 'array' | 'mixed' | 'none'
      ? KeepsNull<NonNullable<Data>, New, E>
      : KeepsNull<RowOf<NonNullable<Data>>, New, E>
  : [KeepsWhole<M>] extends [true]
    ? [null] extends [New]
      ? Data
      : NonNullable<Data>
    : KeepsNull<RowOf<NonNullable<Data>>, New, E>
type KeepsWhole<M extends MState> = M['card'] extends 'one'
  ? true
  : [M['base']] extends ['one']
    ? true
    : false
type RowOf<D> = D extends readonly (infer U)[] ? U : D
type KeepsNull<Row, New, E> = [null] extends [E extends { row: infer W } ? W : never]
  ? [null] extends [New]
    ? Row | null
    : Row
  : Row
