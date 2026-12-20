import type {
  Dynamic,
  Entry,
  BS,
  BState,
  CallBase,
  EntryReject,
  IsAny,
  Q0,
  ReturnsBase,
  ScalarSet,
  StrictOf,
  Unplanned,
  Untyped,
  ScalarValue,
} from './lookup'
import type { IsPlanned, Strict, UnplannedRpcMessage } from './globals'
import type { RequestedOf } from './options'

// ---------------------------------------------------------------- rpc key sets
// The runtime drops undefined from both the query string and the JSON body, so a key is
// - never sent (NeverKeys): its value type is exactly undefined;
// - maybe sent (MaybeKeys): optional, or its value type includes undefined without being only undefined; an index
//   signature stands for any key, which the object may or may not have, whatever its value type, unless its values are
//   exactly undefined or never (`Record<string, never>`, the arguments of a function that has none): no key is sent;
// - always sent (SureKeys): the rest.
export type NeverKeys<A> = {
  [K in keyof A & string]-?: [A[K]] extends [undefined]
    ? [undefined] extends [A[K]]
      ? K
      : never
    : never
}[keyof A & string]
// (an object none of whose values can be undefined has only sure keys, which is most calls)
export type MaybeKeys<A> = string extends keyof A
  ? [A[keyof A & string]] extends [undefined]
    ? never
    : string
  : undefined extends A[keyof A & string]
    ? {
        [K in keyof A & string]-?: K extends NeverKeys<A>
          ? never
          : {} extends Pick<A, K>
            ? K
            : undefined extends A[K]
              ? K
              : never
      }[keyof A & string]
    : never
export type SureKeys<A> = string extends keyof A
  ? never
  : undefined extends A[keyof A & string]
    ? Exclude<keyof A & string, MaybeKeys<A> | NeverKeys<A>>
    : keyof A & string
// the argument object as sent: the never-keys are gone
export type Sent<A> = A extends unknown
  ? { [K in keyof A as K extends NeverKeys<A> ? never : K]: A[K] }
  : never

// GET and HEAD carry the arguments in the query string, where upstream reads some keys and values as something else.
// The runtime refuses such a request client-side, so the argument check rejects what the types prove it would refuse:
// - a string literal that starts with an operator expression (upstream's grammar as a finite template-literal union,
//   not a parser; a plain `string` is accepted and checked at run time). `OpName` mirrors `RPC_READ_OPERATOR_PATTERN`
//   in `src/rpcReadRefusal.ts`, which is the runtime's source of truth with the reserved keys; keep them in sync;
// - a reserved key: `select`, `columns`, `on_conflict`, or one whose last `.`-separated segment is `order`, `limit`,
//   `offset`, `and` or `or` (`x.limit` is, `color` isn't). Only literal keys.
// - a value whose type holds `null`: the query string has no NULL, `String(null)` is the text 'null'. The runtime sends
//   it as it is, so this is the types' alone (a `Json` value, which holds `null`, is refused as well). An index
//   signature is checked on its value type: whatever key it turns out to have, that is the value it sends.
// Maybe-keys are checked too, on the value type without `undefined`: whenever one is sent the runtime refuses.
export type All<T> = [T] extends [never] ? false : false extends T ? false : true
export type OpName =
  | 'not'
  | 'in'
  | 'is'
  | 'isdistinct'
  | `${'fts' | 'plfts' | 'phfts' | 'wfts'}${'' | `(${string})`}`
  | 'neq'
  | 'cs'
  | 'cd'
  | 'ov'
  | 'sl'
  | 'sr'
  | 'nxr'
  | 'nxl'
  | 'adj'
  | `${'eq' | 'gte' | 'gt' | 'lte' | 'lt' | 'like' | 'ilike' | 'match' | 'imatch'}${'' | '(any)' | '(all)'}`
export type IsOp<V> = V extends string ? (V extends `${OpName}.${string}` ? true : false) : false
export type LastSegment<K extends string> = K extends `${string}.${infer R}` ? LastSegment<R> : K
export type IsReserved<K extends string> = string extends K
  ? false
  : K extends 'select' | 'columns' | 'on_conflict'
    ? true
    : LastSegment<K> extends 'order' | 'limit' | 'offset' | 'and' | 'or'
      ? true
      : false
type HoldsNull<V> = null extends V ? true : false
type NullRefusal<A, K extends keyof A & string> =
  HoldsNull<Exclude<A[K], undefined>> extends true
    ? `GET and HEAD cannot send NULL for ${string extends K ? 'a key of the index signature' : `'${K}'`}: the query string has none`
    : never
// one message per offending key, so the rejection names it
export type KeyRefusal<A, K> = K extends keyof A & string
  ? string extends K
    ? NullRefusal<A, K>
    :
        | (IsReserved<K> extends true ? `GET and HEAD refuse the reserved key '${K}'` : never)
        | (All<IsOp<Exclude<A[K], undefined>>> extends true
            ? `GET and HEAD refuse a value read as a filter for '${K}'`
            : never)
        | NullRefusal<A, K>
  : never
// per member of the argument union, when the call can send GET or HEAD
export type ReadRefusal<A, O> = [Extract<RequestedOf<O>, 'GET' | 'HEAD'>] extends [never]
  ? never
  : A extends unknown
    ? KeyRefusal<A, SureKeys<A> | MaybeKeys<A>>
    : never

export type UnionToIntersection<U> = (U extends unknown ? (x: U) => void : never) extends (
  x: infer I
) => void
  ? I
  : never
export type LastOf<U> =
  UnionToIntersection<U extends unknown ? () => U : never> extends () => infer L ? L : never
export type ToTuple<U, L = LastOf<U>> = [U] extends [never] ? [] : [...ToTuple<Exclude<U, L>>, L]
// every subset of the members, each wrapped in a tuple so a union stays a union of sets
export type PowerSet<T extends readonly string[]> = T extends readonly [
  infer H extends string,
  ...infer R extends string[],
]
  ? PowerSet<R> extends infer P
    ? P | (P extends [infer X extends string] ? [X | H] : never)
    : never
  : [never]
export type TooMany = [unknown, unknown, unknown, unknown, unknown, unknown, unknown, ...unknown[]]
// The key sets the sure keys and the maybe-keys can serialize to, each wrapped in a tuple so a union stays a set of
// sets: every subset of the maybe-keys added to the sure ones. This is the dispatch of a function with several
// overloads, whose answer depends on the key set; a function with one overload is matched by its signature instead
// (`PickSig`) and never enumerates. More than 6 maybe-keys (or an index signature) can't be listed: `[string]`.
export type KeySetsOf<S extends string, P extends string> = string extends S | P
  ? [string]
  : [P] extends [never]
    ? [S]
    : ToTuple<P> extends infer T extends string[]
      ? T extends TooMany
        ? [string]
        : PowerSet<T> extends infer PS
          ? PS extends [infer X extends string]
            ? [S | X]
            : never
          : never
      : never
// A distributes: each member of an argument union is dispatched on its own, with the methods the options ask for
export type KeyMethods<A, O> = A extends unknown
  ? RequestedOf<O> extends infer M extends string
    ? M extends unknown
      ? [[SureKeys<A>, MaybeKeys<A>], M]
      : never
    : never
  : never
export type AllKeys<A> = A extends unknown ? keyof A & string : never
export type BaseOfCalls<Calls, Ret = unknown> = Calls extends Dynamic
  ? 'one'
  : Calls extends Unplanned
    ? ReturnsBase<Ret, StrictOf<Calls>>
    : CallBase<Calls>

// ---------------------------------------------------------------- rpc (§4.3 RPC)
// `any` as the Database is an untyped client: every relation and function name is accepted, rows and results are `any`
type AnyRelation = { Row: any; Insert: any; Update: any; Relationships: any }
type AnyFunction = { Args: any; Returns: any }
export type FnDefs<DB, S extends string> =
  IsAny<DB> extends true
    ? { [F: string]: AnyFunction }
    : S extends keyof DB
      ? DB[S] extends { Functions: infer Fs }
        ? Fs
        : {}
      : {}
// An element that PostgREST answers as `{ pgrst_scalar: value }` for `single()`: a primitive or an array (the elements
// of a set of scalars). An object is a row (`RETURNS TABLE`, a composite type), which it answers as the plain object.
// An element that may be an object (`Json`, a record) or is unknown is not one: precision loss, the set stays rows, so
// `single()` is the element type, which for a set of `jsonb` includes the wrapped object without naming the wrapper.
// Only for a Database that does not say (`SetofOptions.isScalar`, see `Returns`): the type of the elements is no proof
// of what the function returns, a declaration of a `jsonb` set as `{ a: number }` is a valid one.
type IsScalarElement<U> = [unknown] extends [U]
  ? false
  : [Exclude<Extract<U, object>, readonly unknown[]>] extends [never]
    ? true
    : false
// What an overload of a function in the Database answers with, as `SupabaseDatabase` says it. `SetofOptions` is what
// `supabase gen types` writes: `isSetofReturn: true` is a set, whose `Returns` is the array of rows (written the legacy
// way, with `isOneToOne: true`, `Returns` is one row and the set wraps it, as upstream reads it); `false` is one value,
// so an array is the value and not rows. Without it an array can be either: it is read as rows.
// The generator prints `isScalar` from the routine, whatever the type of `Returns` holds: for a set, `true` is a set of
// scalars (`ScalarSet`, the one row of which `single()` answers wrapped) and `false` is rows; for one value (`isSetofReturn:
// false`), `true` is one scalar, a `jsonb` document of any shape included (`ScalarValue`: the value itself, never rows
// or a row to project), and no `isScalar` is the legacy form, an array of it the value.
type Returns<D> = D extends { Returns: infer R }
  ? D extends { SetofOptions: infer S }
    ? S extends { isSetofReturn: true }
      ? S extends { isOneToOne: true }
        ? R[]
        : S extends { isScalar: true }
          ? R extends readonly (infer U)[]
            ? ScalarSet<U>
            : R
          : S extends { isScalar: false }
            ? R
            : // no `isScalar` (types of `supabase gen types`, or made before it): `to: ''` names no table, which `RETURNS
              // TABLE` and a composite type do not either, so only an element that is certainly no row is a set of
              // scalars
              S extends { to: '' }
              ? R extends readonly (infer U)[]
                ? IsScalarElement<U> extends true
                  ? ScalarSet<U>
                  : R
                : R
              : R
      : S extends { isSetofReturn: false }
        ? S extends { isScalar: true }
          ? ScalarValue<R>
          : R extends readonly unknown[]
            ? ScalarValue<R>
            : R
        : R
    : R
  : never
// the `Returns` of every overload of a function in the Database. A name that failed to infer widens to every function
// of the schema (a rejected call): the returns of all of them are no one's, so they stay unknown.
export type ReturnsOf<DB, S extends string, F extends string> = [
  keyof FnDefs<DB, S> & string,
] extends [F]
  ? [F] extends [UnionToIntersection<F>]
    ? Returns<FnDefs<DB, S>[F & keyof FnDefs<DB, S>]>
    : unknown
  : Returns<FnDefs<DB, S>[F & keyof FnDefs<DB, S>]>
export type RelDefs<DB, S extends string> =
  IsAny<DB> extends true
    ? { [R: string]: AnyRelation }
    : S extends keyof DB
      ? DB[S] extends { Tables: infer T; Views: infer V }
        ? T & V
        : {}
      : {}
// The schema a chain is keyed by: `any` for an untyped client, which marks the chain as untyped (`Untyped`); `''` for a
// Database the generated module is not for (`IsPlanned`), a schema no key has, which marks it as unbranded (`Unbranded`).
export type SchemaOf<DB, S extends string> =
  IsAny<DB> extends true ? any : IsPlanned<DB> extends true ? S : ''
// the functions the computed fields of a legacy Database are inferred from (`StarOf`): not those of the generated one,
// whose rows hold columns only, nor of an untyped client
export type InferFns<DB, S extends string> =
  IsAny<DB> extends true ? never : IsPlanned<DB> extends true ? never : FnDefs<DB, S>
// The values are checked against the overloads PostgREST can pick for the argument names (`findProc`): the required
// parameters are all sent and nothing else is, so required <= keys <= all parameters. Never against another overload
// that structurally accepts the object with extra keys. A zero-argument function is `Record<string, never>`: no names.
type ParamNames<X> = string extends keyof X ? never : keyof X & string
type RequiredNames<X> = string extends keyof X
  ? never
  : { [K in keyof X & string]-?: {} extends Pick<X, K> ? never : K }[keyof X & string]
// the Args of the overloads (`Defs` is the union of the function's definitions) that fit the sent key set `K`
export type FitSet<K extends string, Defs> = Defs extends { Args: infer X }
  ? [K] extends [ParamNames<X>]
    ? [RequiredNames<X>] extends [K]
      ? X
      : never
    : never
  : never
// no overload fits (a key set the planner placed some other way, such as the unnamed parameter): every overload
export type ArgsForSet<K extends string, Defs> = [FitSet<K, Defs>] extends [never]
  ? AllArgs<Defs>
  : FitSet<K, Defs>
// the values sent under the key set `K` of `A`: a maybe-sent key that is in the set was sent, so it isn't undefined
export type SentUnder<A, K extends string> = {
  [P in K & keyof A]-?: Exclude<A[P], undefined>
}
// the values sent under a key set the consumer could not list (`[string]`, from too many maybe-keys): which maybe-keys
// were sent is not known, so every one stays optional, as the object has them
type SentFor<A, K extends string> = string extends K ? Sent<A> : SentUnder<A, K>
// An overload with a single unnamed json or jsonb parameter (`Args: { '': Json }`, the key `supabase gen types` gives it,
// optional when the parameter has a default): PostgREST hands it the whole POST body, whatever keys the body has, when
// no overload is named by them. An unnamed text parameter takes a `text/plain` body, not this one, and an unnamed xml
// one (`unknown`, which every object is assignable to) neither; GET and HEAD have no body to hand.
type IsBodyOverload<D> = D extends { Args: infer X }
  ? [keyof X] extends ['']
    ? '' extends keyof X
      ? Exclude<X[keyof X & ''], undefined> extends infer V
        ? unknown extends V
          ? false
          : [{}] extends [V]
            ? true
            : false
        : false
      : false
    : false
  : false
// whether the request is a POST and one of the overloads takes the body as its one parameter
type TakesBody<Defs, O> = [RequestedOf<O>] extends ['POST']
  ? true extends IsBodyOverload<Defs>
    ? true
    : false
  : false
// The overloads PostgREST can pick for a member of the argument union, by the names of its keys. `S` are the keys it
// certainly serializes, `P` those it may: a request has `S` and some of `P`. An overload FITS a request that has every
// required name and no name it doesn't have; it is POSSIBLE when the keys it certainly sends are all names it has, and CERTAIN when every request fits it.
type PossibleArgs<Defs, S extends string, P extends string> = Defs extends { Args: infer X }
  ? [S] extends [ParamNames<X>]
    ? X
    : never
  : never
type CertainArgs<Defs, S extends string, P extends string> = Defs extends { Args: infer X }
  ? [RequiredNames<X>] extends [S]
    ? [S | P] extends [ParamNames<X>]
      ? X
      : never
    : never
  : never
type AllArgs<Defs> = Defs extends { Args: infer X } ? X : never
// the argument object checked against the overloads that fit each key set it can serialize to, as PostgREST picks
// one per request: the expected Args of every set whose values fit none of them. `Body`: a set no named overload fits
// is the body of the unnamed one
type SetMismatch<A, Defs, KS, Body> = KS extends [infer K extends string]
  ? [SentFor<A, K>] extends [ArgsForSet<K, Defs>]
    ? never
    : Body extends true
      ? [FitSet<K, Defs>] extends [never]
        ? never
        : ArgsForSet<K, Defs>
      : ArgsForSet<K, Defs>
  : never
// no key sets to enumerate (an index signature or too many maybe-keys): the sure keys pick the candidate overloads
type FitArgs<A, Defs> = Defs extends { Args: infer X }
  ? [SureKeys<A>] extends [ParamNames<X>]
    ? [RequiredNames<X>] extends [SureKeys<A> | MaybeKeys<A>]
      ? X
      : never
    : never
  : never
type ArgsFor<A, Defs> = [FitArgs<A, Defs>] extends [never] ? AllArgs<Defs> : FitArgs<A, Defs>
// one member of an argument union, in the order of what is cheapest to decide:
// - the keys can't be listed: the sure keys pick the overloads (`FitArgs`);
// - a POST no named overload can take is the body of the unnamed one, which takes whatever it is sent;
// - one overload is certain and no other is possible: every request fits it, and the values are checked against it
//   whatever the number of optional keys;
// - no overload is possible: every request is refused, and what is expected is every overload;
// - otherwise the requests pick different overloads, and each key set is checked against its own (`SetMismatch`).
type MemberMismatch<A, Defs, O, S extends string, P extends string> = string extends S | P
  ? [Sent<A>] extends [ArgsFor<A, Defs>]
    ? never
    : TakesBody<Defs, O> extends true
      ? [FitArgs<A, Defs>] extends [never]
        ? never
        : ArgsFor<A, Defs>
      : ArgsFor<A, Defs>
  : PossibleArgs<Defs, S, P> extends infer Po
    ? [Po] extends [never]
      ? TakesBody<Defs, O> extends true
        ? never
        : AllArgs<Defs>
      : CertainArgs<Defs, S, P> extends infer Ce
        ? [Ce] extends [never]
          ? SetMismatch<A, Defs, KeySetsOf<S, P>, TakesBody<Defs, O>>
          : [Po] extends [Ce]
            ? [SentUnder<A, S | P>] extends [Ce]
              ? never
              : Ce
            : SetMismatch<A, Defs, KeySetsOf<S, P>, TakesBody<Defs, O>>
        : never
    : never
// per member of an argument union: its own expected Args when its sent values don't fit them
export type ArgsMismatch<A, Defs, O = {}> = A extends unknown
  ? MemberMismatch<A, Defs, O, SureKeys<A>, MaybeKeys<A>>
  : never
// Zero argument names (omitted, or `{}`): PostgREST picks the overload that takes none, so one of them has to, or the
// unnamed json parameter takes the empty body of a POST. Held against the Database's overloads like the named key sets
// are (`FitSet`), for a literal function name only: a name that is not one (`string`) may be any function. The
// rejection lands on the name, there being no `args` to flag.
export type NoArgsMessage<F extends string> =
  `no overload of '${F}' takes no arguments: pass the required ones`
// (`Args: never`, which gen types give a function it can't name the arguments of, takes none for this purpose)
type UnnamedArgs<Defs> = Defs extends { Args: infer X }
  ? [X] extends [never]
    ? true
    : false
  : false
type NoArgsOne<F extends string, Defs, O> = [FitSet<never, Defs>] extends [never]
  ? true extends UnnamedArgs<Defs>
    ? never
    : TakesBody<Defs, O> extends true
      ? never
      : NoArgsMessage<F>
  : never
// `Fns` is the schema's functions. Each name of a finite union is held to its own definitions, whether the union is
// some of the functions or all of them. A union of all of them is also what a name that failed to infer widens to: that
// call is rejected on the name whatever this says, and the names stay in the rejection (the ones that pass as
// themselves, the others as their message) for it to list. A name that is `string` may be any function.
type NoArgsEach<F extends string, Fns, O> = F extends string
  ? NoArgsOne<F, Fns[F & keyof Fns], O>
  : never
type NoArgsPass<F extends string, Fns, O> = F extends string
  ? [NoArgsOne<F, Fns[F & keyof Fns], O>] extends [never]
    ? F
    : never
  : never
export type NoArgsReject<F extends string, Fns, O = {}> = [F] extends [UnionToIntersection<F>]
  ? NoArgsOne<F, Fns[F & keyof Fns], O>
  : string extends F
    ? never
    : [NoArgsEach<F, Fns, O>] extends [never]
      ? never
      : NoArgsEach<F, Fns, O> | NoArgsPass<F, Fns, O>
// the keys of a chain before its calls are known: what `CallsOf` looks them up with
type RpcKeys<S extends string, F extends string, A, O> = BS<
  'f',
  S,
  F,
  {},
  never,
  Q0,
  KeyMethods<A, O>
>
// every call the runtime could dispatch to: one per possible (key set, method) of each member of A
export type CallsOf<S extends string, F extends string, A, O> = Entry<RpcKeys<S, F, A, O>, Q0>
// the chain of an rpc call, whose row is the matched calls' unprojected `source` row (derived, not carried, so the
// builder prints only the call). Its `st` is the function's `Returns` in the Database: a re-select of a call with no
// entry falls back to it as the call itself does.
export type RpcB<DB, SN extends string, F extends string, A, O> = {
  k: 'f'
  s: SchemaOf<DB, SN>
  r: F
  row: CallRow<CallsOf<SchemaOf<DB, SN>, F, A, O>>
  opRow: CallRow<CallsOf<SchemaOf<DB, SN>, F, A, O>>
  st: ReturnsOf<DB, SN, F>
  q: Q0
  km: KeyMethods<A, O>
  tk: never
}
// with `{ head: boolean }` the HEAD calls give no rows: their branch of the data is null, the rows are the other calls'
export type RowCalls<Calls, O> =
  'HEAD' extends RequestedOf<O>
    ? [Exclude<RequestedOf<O>, 'HEAD'>] extends [never]
      ? Calls
      : Calls extends { method: 'HEAD' }
        ? never
        : Calls
    : Calls
// `S`: the schema the calls are keyed by (`SchemaOf`); a Database the generated module is not for has none (`''`)
export type CallReject<Call, S extends string> = EntryReject<
  Call,
  UnplannedRpcMessage,
  [S] extends [''] ? false : Strict
>
// no routine information to check the argument values against. A call with no entry is checked against the
// function's `Args` in the Database.
export type Unchecked<Calls> = Untyped extends Calls ? true : Dynamic extends Calls ? true : false
// the unprojected row of the matched calls' `source`: the columns a plain-column filter can name
export type CallRow<Call> = Call extends { source: infer Src }
  ? [Src] extends [never]
    ? {}
    : Src extends { row: infer R }
      ? R
      : {}
  : {}
