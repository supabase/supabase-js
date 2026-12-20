import type { MState, Scalars } from './lookup'
import type { ApplyFacts } from './facts'
import type { PostgrestResponseFailure, PostgrestResponseSuccess } from '../types'

// ---------------------------------------------------------------- §4.3 response state
export type Strip<R> = R extends readonly unknown[]
  ? { [I in keyof R]: Strip<R[I]> }
  : R extends object
    ? Flat<
        { [K in keyof R as null extends R[K] ? never : K]: StripV<R[K]> } & {
          [K in keyof R as null extends R[K] ? K : never]?: StripV<NonNullable<R[K]>>
        }
      >
    : R
export type StripV<V> = V extends readonly (infer U)[]
  ? Strip<U>[]
  : V extends object
    ? Strip<V>
    : V
export type Flat<T> = { [K in keyof T]: T[K] }

export type Rows<E, F, M extends MState> = M['strip'] extends true
  ? Strip<ApplyFacts<E, F>>
  : ApplyFacts<E, F>
// the value a scalar call answers with is the wire value: `maybeSingle()` fetches a list and takes the one element of
// an array, whatever the array holds (rows are objects, never unwrapped further)
export type Unwrap<R> = R extends readonly (infer U)[] ? U : R
export type Card<M extends MState, R, Bs> = M['card'] extends 'maybe'
  ? ([Bs] extends ['one'] ? Unwrap<R> : R) | null
  : M['card'] extends 'one'
    ? R
    : Bs extends 'many'
      ? R[]
      : R
// rows of a literal union share one array; an rpc's calls can differ in form, so descriptors that carry their own
// cardinality are grouped by it
// A call that answers with one row (`Bs` is 'one') whose chain may remove it (`drops`, set by the gate of an rpc) answers
// with a JSON `null` body, whatever the row proves of its fields: PostgREST sends `coalesce(json_agg(...)->0, 'null')`,
// `single()` included.
type OutRows<E, F, M extends MState, Bs> = [E] extends [never]
  ? never
  : M['fmt'] extends 'csv'
    ? string
    :
        | Card<M, Rows<E, F, M>, Bs>
        | (Bs extends 'one' ? (F extends { drops: true } ? null : never) : never)
// `single()` asks for one object, and PostgREST unwraps the `pgrst_scalar` column of the singular handler for a function
// that returns ONE scalar only: a set of scalars (`scalar: true`) answers its one row as `{ pgrst_scalar: value }`.
// `maybeSingle()` fetches the list, whose handler unwraps the column, and takes the element (`Card`). Stripping nulls
// reaches the object (`json_strip_nulls`): a NULL value leaves no key.
// A descriptor that states the object itself (`one`: a response replaced after `single()`, or a projection that proves
// nothing of the column) answers with it, and takes no wrapper.
type OutScalarOne<E, F, M extends MState> = [E] extends [never]
  ? never
  : M['fmt'] extends 'csv'
    ? string
    :
        | OutScalarWrapped<Exclude<E, { one: unknown }>, F, M>
        | OutScalarStated<Extract<E, { one: unknown }>, M>
type OutScalarWrapped<E, F, M extends MState> = [E] extends [never]
  ? never
  : Rows<{ row: { pgrst_scalar: ApplyFacts<E, F> }; sources: {}; embeds: {} }, {}, M>
type OutScalarStated<E, M extends MState> = E extends { one: infer W }
  ? Rows<{ row: W; sources: {}; embeds: {} }, {}, M>
  : never
export type OutGroup<E, F, M extends MState, Bs> = M['card'] extends 'one'
  ? OutRows<Exclude<E, Scalars>, F, M, Bs> | OutScalarOne<Extract<E, Scalars>, F, M>
  : OutRows<E, F, M, Bs>
// the always-true conditional makes a hover print the union's members, not `Out<…>`: a union takes the name of the
// alias that first builds it
//
// The per-base grouping only matters where descriptors of different cardinality meet: `ma` is true only for
// update/delete (`MutM<O, true>`) and rpc. For every other chain each descriptor has base 'inherit' or matches
// `M['base']`, because a non-inherit descriptor only comes from an rpc or from `geojson()` / `explain()`, which set
// `base: 'one'` themselves, so one group is enough.
export type Out<E, F, M extends MState> = M['ma'] extends false
  ? OutGroup<E, F, M, M['base']>
  : [E] extends [unknown]
    ?
        | OutGroup<Extract<E, { base: 'many' }>, F, M, 'many'>
        | OutGroup<Extract<E, { base: 'one' }>, F, M, 'one'>
        | OutGroup<Extract<E, { base: 'inherit' }>, F, M, M['base']>
    : never
// distributes over the possible methods: `{ head: boolean }` gives rows or null
export type DataOf<E, F, M extends MState> = M['op'] extends infer Op
  ? Op extends 'HEAD'
    ? null
    : Op extends 'MUT'
      ? M['ret'] extends true
        ? Out<E, F, M>
        : null
      : Out<E, F, M>
  : never
export type CountOf<M extends MState> = [M['count']] extends [false]
  ? null
  : [M['count']] extends [true]
    ? number
    : number | null

export type Res<E, F, M extends MState> = M['thr'] extends true
  ? PostgrestResponseSuccess<DataOf<E, F, M>, CountOf<M>>
  : PostgrestResponseSuccess<DataOf<E, F, M>, CountOf<M>> | PostgrestResponseFailure
