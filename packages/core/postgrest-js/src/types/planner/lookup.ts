import type {
  AmbiguousRpcMessage,
  DynamicRpcMessage,
  Strict,
  UnplannedOperandMessage,
  UnplannedSelectMessage,
} from './globals'
import type { HasRef, HitsRoot, IsPathSpelled, OutMap, RefTables } from './facts'
import type { ComputedOf, FallbackRow } from './fallback'
import type { InferFns, KeySetsOf, RelDefs, SchemaOf } from './rpc'

// ---------------------------------------------------------------- state
// `w` is a write; a member of it whose statement an INSTEAD OF trigger takes is looked up as `t` (`Key`): the trigger answers
// with the row it returns, of which the view proves nothing (`WB`)
export type Kind = 'r' | 'w' | 'f'
// static context of a chain: kind, schema, relation (or function), the relation's Row, the descriptor `*` selects
// (the Row plus identity sources over the relation's FactColumns; for rpc, the function's `Returns` in the Database,
// which a call with no entry answers with), current select, and for rpc the possible requests: per member of the
// argument union and method, the keys certainly serialized and the keys possibly serialized (`[[sure, maybe], method]`),
// which travel together because the method depends on the member. `row` is the row a chain answers with, `opRow` the one
// its filters and orders test: the row of the reads, whatever a write answers with. `tk`: the `kind|schema|relation` of
// every member of a write, when an INSTEAD OF trigger takes a statement of any of them (`t` for the row of the trigger,
// `w` for PostgreSQL's own; a member whose statements an upsert answers both ways has both), never for any other chain
export type BState = {
  k: Kind
  s: string
  r: string
  row: unknown
  opRow: unknown
  st: unknown
  q: string
  km: [[string, string], string]
  tk: string
}
export type BS<
  k extends Kind,
  s extends string,
  r extends string,
  row,
  st,
  q extends string,
  km extends [[string, string], string],
> = { k: k; s: s; r: r; row: row; opRow: row; st: st; q: q; km: km; tk: never }

// response state
export type MState = {
  op: 'GET' | 'HEAD' | 'MUT' | 'RPC' // a union when the runtime may send either (`{ head: boolean }`)
  ret: boolean // mutation asked for a representation (.select())
  base: 'many' | 'one' // cardinality before .single(), when a descriptor doesn't carry its own
  card: 'default' | 'one' | 'maybe'
  fmt: 'json' | 'csv'
  strip: boolean
  count: boolean
  thr: boolean // .throwOnError(): the response is the success branch only
  ma: boolean // .maxAffected() applies: update, delete and rpc
}
export type MS<
  op extends MState['op'],
  ret extends boolean,
  base extends MState['base'],
  card extends MState['card'],
  fmt extends MState['fmt'],
  strip extends boolean,
  count extends boolean,
  thr extends boolean = false,
  ma extends boolean = false,
> = {
  op: op
  ret: ret
  base: base
  card: card
  fmt: fmt
  strip: strip
  count: count
  thr: thr
  ma: ma
}
export type SetM<M extends MState, P> = {
  [K in keyof MState]: K extends keyof P ? P[K] : M[K]
}

// ---------------------------------------------------------------- §4.3 lookup
// a member of a relation union is looked up as the statement that answers it, so the kind is told per member (`tk`) and
// not for the union as a whole
export type Key<B extends BState, Q extends string> = [B['tk']] extends [never]
  ? `${B['k']}|${B['s']}|${B['r']}|${Q}`
  : `${B['tk']}|${Q}`
// a filter tests the rows before the statement, so the operands of a write are planned once, as `w`, whichever statement
// it is and whoever answers it
export type OKey<
  B extends BState,
  Q extends string,
  C extends string,
> = `${B['k']}|${B['s']}|${B['r']}|${Q}|${C}`
// the key of an `.order()` column: it starts with `order|`, a select key with its kind, so the two never meet. The
// column of an order through a single literal `referencedTable` belongs to that embed, whose key starts with
// `order@${table}|` instead: no root key can be one of these whatever the table or the column is called
export type OrdKey<
  B extends BState,
  Q extends string,
  C extends string,
  T extends string = '',
> = `order${T extends '' ? '' : `@${T}`}|${OKey<B, Q, C>}`
export type Unplanned = { unplanned: true }
// the entry of every lookup on a Database the generated module is not for: nothing is planned for it, whatever the
// policy, so it reads as an unplanned entry that is never rejected
export type Unbranded = { unplanned: true; unbranded: true }
// whether the policy holds an unplanned entry to be an error: not one of an unbranded Database
export type StrictOf<En> = En extends Unbranded ? false : Strict
// the message that rejects one planned entry (distributes over a union): its own `error` wins, else an unplanned entry
// is rejected with `Missing` in the strict policy only. `Sx`: whether the policy is strict for the chain the entry is
// of (`StrictB`). It is passed in, not read off the entry (`StrictOf`): a conditional on an entry still being looked
// up (a deferred `SupabaseSelects[...]`) makes the compiler relate it to every key of the planned entries.
export type EntryReject<En, Missing extends string, Sx extends boolean> = En extends {
  error: infer E extends string
}
  ? E
  : En extends Unplanned
    ? Sx extends true
      ? Missing
      : never
    : never
// an rpc whose key set can't be enumerated: nothing to look up, rows unknown
export type Dynamic = { dynamic: true }
// the entry of every lookup on an untyped client (`PostgrestClient<any>`): nothing is planned, nothing is rejected
export type Untyped = { untyped: true }

// `0 extends 1 & T` would fold to `never` early for a `T extends string`: compare for identity with `any` instead
export type IsAny<T> =
  (<X>() => X extends T ? 1 : 2) extends <X>() => X extends any ? 1 : 2 ? true : false
// an untyped client keys its chains by the schema `any`, one whose Database isn't the generated one by `''` (`SchemaOf`)
type IsUntyped<B extends BState> = IsAny<B['s']>
type IsUnbranded<B extends BState> = B['s'] extends '' ? true : false
// whether the policy holds the unplanned chains of this one to be errors
export type StrictB<B extends BState> = IsUnbranded<B> extends true ? false : Strict
// the planned entries a chain is looked up in: none for a Database the generated module is not for
type StoredFor<B extends BState, T extends string> =
  IsUnbranded<B> extends true ? Unbranded : Stored<T>
type StoredOpFor<B extends BState, T extends string> =
  IsUnbranded<B> extends true ? Unbranded : StoredOp<T>

// true for `string` and template patterns such as `id,${string}`; false for finite literals
export type IsDynamic<Q extends string> = Q extends unknown
  ? {} extends Record<Q, 1>
    ? true
    : false
  : never

// distributive over a union of keys: a union of schemas / relations expands inside the template literal
export type Stored<T extends string> = T extends keyof SupabaseSelects
  ? SupabaseSelects[T]
  : Unplanned
export type StoredOp<T extends string> = T extends keyof SupabaseOperands
  ? SupabaseOperands[T]
  : Unplanned

// A lookup tests every call of the entry on its own (`Cs[number]` is the union of the tuple's elements, which a
// conditional type distributes over) instead of walking the tuple one element at a time: a walk stops at TypeScript's
// thousand steps (TS2589), and one entry lists the calls of every site that selects it, so no bound on the key sets of
// one argument limits its length. The printer lists one call per (key set, method) and one signature per method, so at
// most one call matches and the order of the tuple decides nothing.
type OrUnplanned<C> = [C] extends [never] ? Unplanned : C
type NamedCall<H, K extends string, Mth extends string> = H extends {
  keys: infer HK extends string
  method: infer HM
}
  ? [K] extends [HK]
    ? [HK] extends [K]
      ? [HM] extends [Mth]
        ? H
        : never
      : never
    : never
  : never
type SigCall<H, S extends string, P extends string, Mth extends string> = H extends {
  allowed: infer L extends string
  method: infer HM
}
  ? [S | P] extends [L]
    ? [HM] extends [Mth]
      ? H
      : never
    : never
  : never

// The call whose `keys` equals the key set `K` exactly (mutual extends, no sorting) and whose method is `Mth`: what the
// planner answered for that key set of a function with several overloads, or one no overload takes
export type PickCall<
  Cs extends readonly unknown[],
  K extends string,
  Mth extends string,
> = OrUnplanned<NamedCall<Cs[number], K, Mth>>

// The call of a signature (`allowed`, `method`: the keys of the function's only overload and the method it takes) that
// every request the member can send fits: the keys it may send are all allowed, so the planner answered the same for
// each of them. A call that allows `string` takes the whole POST body. A request that lacks a required key is refused by
// the value check (`ArgsMismatch`), whatever call this picks.
export type PickSig<
  Cs extends readonly unknown[],
  S extends string,
  P extends string,
  Mth extends string,
> = SigCall<Cs[number], S, P, Mth>

// The ranges (`range: [Lo, Hi]`, the key sets from `Lo` to `Hi` one overload takes, past the bound the generator lists
// key sets to) that the key set `K` lies in (non-distributive: `K` is one key set, not each of its keys) by the method
// `Mth`: the overloads that take it by its names (`F` false), or the body fallback of a POST (`F` true)
type RangeCall<H, K extends string, Mth extends string, F extends boolean> = H extends {
  range: [infer Lo extends string, infer Hi extends string]
  method: infer HM
}
  ? [H extends { bodyFallback: true } ? true : false] extends [F]
    ? [Lo] extends [K]
      ? [K] extends [Hi]
        ? [HM] extends [Mth]
          ? H
          : never
        : never
      : never
    : never
  : never
type IsUnion<T, U = T> = T extends unknown ? ([U] extends [T] ? false : true) : never
// the ranges a key set lies in answer for it when they name one overload (several of its ranges answer as their union);
// ranges of two overloads are a call PostgREST rejects as ambiguous (`PGRST203`)
type FromRanges<R> = [R] extends [never]
  ? never
  : true extends IsUnion<R extends { overload: infer O } ? O : never>
    ? { error: AmbiguousRpcMessage }
    : R
// The answer for the key set `K` of a function with several overloads, as PostgREST dispatches it (`REST/Plan.hs`
// `findProc`): the call of `K` itself (its error too: the planner said so for that key set), else the ranges of the
// overloads that take it by its names, else the body fallback's, else unplanned
type PickKeySet<Cs extends readonly unknown[], K extends string, Mth extends string> =
  NamedCall<Cs[number], K, Mth> extends infer N
    ? [N] extends [never]
      ? FromRanges<RangeCall<Cs[number], K, Mth, false>> extends infer O
        ? [O] extends [never]
          ? OrUnplanned<FromRanges<RangeCall<Cs[number], K, Mth, true>>>
          : O
        : never
      : N
    : never

// one call per possible request: the signature's, or else the one of each key set the member can serialize to. A member
// whose key sets can't be listed (an index signature, or too many maybe-keys) is dynamic: lenient, or an error when
// the policy holds the unplanned to be errors
export type PickAll<Cs extends readonly unknown[], KM, Sx extends boolean> = KM extends [
  [infer S extends string, infer P extends string],
  infer Mth extends string,
]
  ? [PickSig<Cs, S, P, Mth>] extends [never]
    ? KeySetsOf<S, P> extends infer KS
      ? [string] extends KS
        ? Sx extends true
          ? { error: DynamicRpcMessage }
          : Dynamic
        : KS extends [infer K extends string]
          ? PickKeySet<Cs, K, Mth>
          : never
      : never
    : PickSig<Cs, S, P, Mth>
  : never

// an rpc entry is `{ calls }`: dispatch it on what the runtime will send
export type Resolve<B extends BState, En> = B['k'] extends 'f'
  ? En extends { calls: infer Cs extends readonly unknown[] }
    ? PickAll<Cs, B['km'], StrictB<B>>
    : string extends B['km'][0][0] | B['km'][0][1]
      ? Dynamic
      : En
  : En

// one entry per member of a literal union of Q (and of schema / relation / possible rpc call)
export type Entry<B extends BState, Q extends string> = Q extends unknown
  ? IsUntyped<B> extends true
    ? Untyped
    : Resolve<B, StoredFor<B, Key<B, Q>>>
  : never

// per member of Q: the message that rejects it, or never
export type Reject<B extends BState, Q extends string> = Q extends '*'
  ? never
  : EntryReject<Entry<B, Q>, UnplannedSelectMessage, StrictB<B>>

// rejects the argument when any member of a literal union fails
export type Validate<B extends BState, Q extends string> =
  true extends IsDynamic<Q> ? Q : [Reject<B, Q>] extends [never] ? Q : Reject<B, Q>

// ---------------------------------------------------------------- row descriptors
// row: the planned row; sources: result field -> source column; embeds: embed key -> {path, outputs, join, cardinality};
// base: cardinality before .single() (an rpc call carries its own, everything else inherits the response state's)
export type Desc<R, S = {}, E = {}, Bs extends 'many' | 'one' | 'inherit' = 'inherit'> = {
  row: R
  sources: S
  embeds: E
  base: Bs
}
// The descriptor of a row type the caller states (`cast<T>()`, the type argument of `single<T>()`): the row is theirs,
// the cardinality of the call is not, and a descriptor that lost it (`inherit`) would be taken for a possible single
// row by the gate of an rpc (`DropsOf`), so a set-returning call would not accept its own builder back under a filter.
// One descriptor per call (a union keeps each base).
// A set of scalars (`scalar: true`) keeps its marker whatever is replaced, because it says what the wire does, not what
// the caller sees: `T` is the type of one element and `single()` still answers the wrapped row. The data a replacement
// shows and the form of the response are two things:
// - a response that is one object already (`Card` is 'one', the builder after `single()`) is replaced as it is: `T`
//   is that object, which takes no second wrapper (`one`, taken as is by `OutScalarOne`), and the element it holds
//   (`{ pgrst_scalar: V }` is one of `V`) is what a later `maybeSingle()` takes. An object that is not the wrapped row
//   says nothing of the element: precision loss, it is `unknown`.
// - otherwise `T` is the element, and a row stated for `single()` (`one`, from a projection that is unproven) stays.
// One value that may be an array (`Bs` is 'one', a scalar array or a `jsonb` document) replaced after `maybeSingle()`:
// the request fetched the list and took the one element out of the value, so `T` is that element and the value itself,
// which a later `single()` answers whole, is not `T`. It is `unknown` (`ScalarOne`). Precision loss: the array is not
// rebuilt from its element. The row the descriptor keeps is the list that holds `T` (`Listed`), because `Card` takes
// the element out of a one-cardinality row again: an element that is an array (a document `[[1]]`) must not lose a level.
// A descriptor that inherits its base (a dynamic projection) takes the base of the call (`Base`, `M['base']`).
// That descriptor is marked (`listed`), so a second replacement states the element again instead of reading the list as a
// set of scalars (`cast<number[]>().cast<number[]>()` stays `number[] | null`). A replacement of a call whose forms differ
// in cardinality (`Base` is not 'one') gives `unknown` to a member that is one value that may be an array: the element the
// declaration states is not the document that member answers with. Precision loss.
// Precision loss: a row that proves nothing (`unknown`, an opaque projection) may be an array, so a dynamic projection of
// one value that is no scalar (a composite row) answers `unknown` after the same replacement.
// An untyped call (an `any` row, as `rpc()` on an untyped client) is that same one value that may be an array, but it
// proves nothing: the declaration is the value as written (`number[] | null` stays `number[] | null`, no element taken
// out), and a later `single()` still answers `any`, as the call before the replacement did.
export type Recast<E, T, Card = 'default', Base = 'many'> = E extends {
  base: infer Bs extends 'many' | 'one' | 'inherit'
}
  ? E extends Scalars
    ? [Card] extends ['one']
      ? E extends { listed: true }
        ? // the listed descriptor of `maybeSingle()` is one value, not a set of scalars: a singular replacement states
          // that value as the plain single-value descriptor does (its `drops` apply, `null` on a zero limit)
          Desc<T, {}, {}, Bs>
        : Desc<WrappedOf<T>, {}, {}, Bs> & ScalarOne<T>
      : E extends { listed: true }
        ? // the listed descriptor made after `maybeSingle()` is no set of scalars: replacing it again states the element again
          Desc<Listed<T>, {}, {}, Bs> &
            (E extends { one: infer W } ? ScalarOne<W> : Scalars) & { listed: true }
        : Desc<T, {}, {}, Bs> & (E extends { one: infer W } ? ScalarOne<W> : Scalars)
    : [Card, Bs extends 'inherit' ? Base : Bs] extends ['maybe', 'one']
      ? MayBeArray<E> extends true
        ? Desc<Listed<T>, {}, {}, Bs> & ScalarOne<unknown> & { listed: true }
        : AnyRow<E> extends true
          ? Desc<Listed<T>, {}, {}, Bs> & ScalarOne<any> & { listed: true }
          : Desc<T, {}, {}, Bs>
      : [Card, Bs, [Base] extends ['one'] ? true : false] extends ['default', 'one', false]
        ? // a call whose forms differ in cardinality (`Base` is not 'one') states the element of an array, which is not
          // the document a member that is one value answers with: an array may be that document
          MayBeArray<E> extends true
          ? Desc<unknown, {}, {}, Bs>
          : Desc<T, {}, {}, Bs>
        : Desc<T, {}, {}, Bs>
  : Desc<T>
// an `any` row (an untyped client) is no array: `MayBeArray` stays false for it (a `single()` there says `any`)
type AnyRow<E> = E extends { row: infer W } ? IsAny<W> : false
// a row that proves nothing (`unknown`) may be an array
type MayBeArray<E> = E extends { row: infer W }
  ? IsAny<W> extends true
    ? false
    : [Extract<NonNullable<W>, readonly unknown[]>] extends [never]
      ? [unknown] extends [W]
        ? true
        : false
      : true
  : false
type Listed<T> = [Extract<NonNullable<T>, readonly unknown[]>] extends [never] ? T : T[]
// the element a wrapped row holds; a row that is not one says nothing of it
type WrappedOf<T> = IsAny<T> extends true ? any : T extends { pgrst_scalar: infer V } ? V : unknown
// A planned row as the plain object: the row, and the embedded rows below it (an embed key is its own output, a
// spread's output is a field of its parent), with every property remapped (see `Plain`). The walk only enters a
// value whose path is an embed's own, so column values (a `Json`) pass through as written.
type PlainAt<V, OM, P extends string> = V extends readonly (infer U)[]
  ? PlainAt<U, OM, P>[]
  : V extends object
    ? {
        [K in keyof V as K extends string ? `${K}` : K]: K extends string
          ? (P extends '' ? K : `${P}.${K}`) extends infer Q extends string
            ? Q extends keyof OM
              ? OM[Q] extends Q
                ? PlainAt<V[K], OM, Q>
                : V[K]
              : V[K]
            : never
          : V[K]
      }
    : V
export type PlainRow<R, E> = IsAny<R> extends true ? any : PlainAt<R, OutMap<E>, ''>

// What a chain reads when no generated entry covers it (and `unplanned` isn't 'error'): the relation's Row from the
// client's Database, as far as the select literal `Q` names it (`FallbackRow`; `Star` is what its `*` selects). A select
// that isn't a literal is `unknown`. `Loose` stays for a Database that names no columns (`Record<string, unknown>`, or no
// such relation). `Sx`: whether the policy is strict for the chain.
export type UnplannedRows<
  Row,
  Loose,
  Q extends string,
  Star = Row,
  Sx extends boolean = Strict,
> = Sx extends true
  ? Loose
  : [Row] extends [never]
    ? Loose
    : Row extends unknown
      ? string extends keyof Row
        ? Loose
        : true extends IsDynamic<Q>
          ? unknown
          : FallbackRow<Row, Q, Star>
      : never

// a generated entry already is a Desc when it carries `base: 'inherit'`; one without `base` is read through its row,
// sources and embeds. Rows come flattened (`PgrstObject`) from the generator, so they are used as written.
type PlannedDesc = { row: unknown; sources: unknown; embeds: unknown; base: 'inherit' }
type PlannedEntry = { row: unknown; sources: unknown; embeds: unknown }
export type DescOf<En, Row, Q extends string, Star> = En extends { error: string }
  ? never
  : En extends Unplanned
    ? Desc<UnplannedRows<Row, Record<string, unknown>, Q, Star, StrictOf<En>>>
    : En extends PlannedDesc
      ? En
      : En extends PlannedEntry
        ? Desc<En['row'], En['sources'], En['embeds']>
        : En extends { row: infer R }
          ? Desc<
              R,
              En extends { sources: infer S } ? S : {},
              En extends { embeds: infer E } ? E : {}
            >
          : never

// a bare `*`: provenance is synthesised, identity sources over the relation's FactColumns (the columns whose
// returned value is the stored value) and no embeds. Per member of a relation union, so each keeps its own columns.
// PostgREST leaves the computed fields out of it (`ComputedOf`; `Fns` are the functions to infer them from).
export type StarOf<Rel, Fns = never> = Rel extends { Row: infer R }
  ? Desc<
      PlainRow<OmitKeys<R, ComputedOf<Rel, R, Fns>>, {}>,
      Rel extends { FactColumns: infer F extends string } ? { [K in keyof R & F]: K } : {}
    >
  : Desc<{}>
type OmitKeys<R, C> = [C] extends [never] ? R : { [K in keyof R as K extends C ? never : K]: R[K] }
// the row a descriptor reads (`*` of a builder state)
type RowOfDesc<D> = D extends { row: infer R } ? R : never

// an rpc call: the form decides cardinality; `*` carries the `source`'s sources (identity over its FactColumns)
export type CallBase<Call> = Call extends { form: 'rows' } ? 'many' : 'one'
export type CallSources<Call, Star extends boolean> = Call extends { sources: infer S }
  ? S
  : Star extends true
    ? Call extends { source: infer Src }
      ? [Src] extends [never]
        ? {}
        : Src extends { sources: infer S2 }
          ? S2
          : {}
      : {}
    : {}
// One value: what a function returns as one scalar, an array (`int[]`) or a `jsonb` document of any shape included. The
// Database says so with `SetofOptions.isSetofReturn: false` (`ReturnsOf`), and `isScalar: true` for whatever the type of
// the value is. A plain array is rows, as a set is.
export type ScalarValue<R> = { readonly '~scalarValue': R }
// The elements of a set of scalars, which `SetofOptions.to: ''` says (`ReturnsOf`), and the member `scalar: true` that
// marks the descriptor of one (a planned call carries it, `ReturnsDesc` adds it): `single()` answers its one row, whose
// column PostgREST names `pgrst_scalar` and unwraps for one scalar only (`OutGroup`).
export type ScalarSet<U> = { readonly '~scalarSet': U }
export type Scalars = { scalar: true }
// A set of scalars that states the row `single()` answers: the object itself, not the wrapper of an element. A call
// that is not one proves (`pgrst_scalar:pgrst_scalar->>missing`, whose one row is `unknown`) and a response replaced
// after `single()` carry it; every other set of scalars wraps its element (`OutScalarOne`).
export type ScalarOne<W> = { scalar: true; one: W }
// the data of an rpc no planned call matches: the function's `Returns` from the Database. An array is rows (the
// setof / table form), anything else the one value; without a known `Returns` the call form is unknown, so is the data
export type ReturnsBase<Ret, Sx extends boolean = Strict> = Sx extends true
  ? 'one'
  : IsAny<Ret> extends true
    ? 'one'
    : [unknown] extends [Ret]
      ? 'one'
      : Ret extends ScalarSet<unknown> | readonly unknown[]
        ? 'many'
        : 'one'
// a re-select that names columns reads the `Returns` rows as a relation's Row is read (`UnplannedRows`); a call's own
// rows (`Star`) stay as written. A value that is no row (a scalar, an array) has no column to name: its select can
// change its value and its name (`pgrst_scalar:pgrst_scalar->>0` of `[1]` is the text `"1"`), so it is unknown, as the
// generator prints it. Precision loss.
type ReturnsRow<R, Star extends boolean, Q extends string, Sx extends boolean> = Star extends true
  ? R
  : R extends readonly unknown[]
    ? unknown
    : R extends object
      ? UnplannedRows<R, R, Q, R, Sx>
      : // the NULL alternative of a row stays one (`Row | null`). A scalar that can be NULL absorbs it: `unknown | null`
        R extends null
        ? R
        : unknown
// A function that returns nothing (`void`, which the Database spells `undefined` or `void`) answers with a null body.
export type ReturnsDesc<
  Ret,
  Star extends boolean = true,
  Q extends string = '*',
  Sx extends boolean = Strict,
> = Sx extends true
  ? Desc<unknown, {}, {}, 'one'>
  : IsAny<Ret> extends true
    ? Desc<any, {}, {}, 'one'>
    : [unknown] extends [Ret]
      ? Desc<unknown, {}, {}, 'one'>
      : Ret extends ScalarValue<infer V>
        ? // one scalar: a projection of it is unknown (`ReturnsRow`)
          Star extends true
          ? Desc<V, {}, {}, 'one'>
          : Desc<unknown, {}, {}, 'one'>
        : Ret extends ScalarSet<infer U>
          ? Star extends true
            ? Desc<U, {}, {}, 'many'> & Scalars
            : Desc<unknown, {}, {}, 'many'> & ScalarOne<unknown>
          : Ret extends readonly (infer U)[]
            ? Desc<ReturnsRow<U, Star, Q, Sx>, {}, {}, 'many'>
            : Ret extends undefined | void
              ? Desc<null, {}, {}, 'one'>
              : Desc<ReturnsRow<Ret, Star, Q, Sx>, {}, {}, 'one'>
export type RpcDesc<
  En,
  Star extends boolean = false,
  Ret = unknown,
  Q extends string = '*',
> = En extends { error: string }
  ? never
  : En extends Untyped
    ? Desc<any, {}, {}, 'one'>
    : En extends Unplanned
      ? ReturnsDesc<Ret, Star, Q, StrictOf<En>>
      : En extends Dynamic
        ? Desc<unknown>
        : En extends { row: infer R }
          ? Desc<R, CallSources<En, Star>, En extends { embeds: infer E } ? E : {}, CallBase<En>> &
              (En extends Scalars ? (En extends { one: infer W } ? ScalarOne<W> : Scalars) : {})
          : never

// the marker of a set of scalars whose projection proves nothing: its one row is `unknown` (`ScalarOne`), not an element
type UnprovenScalars<En> = En extends Scalars ? ScalarOne<unknown> : {}
export type Descs<B extends BState, Q extends string> =
  IsUntyped<B> extends true
    ? B['k'] extends 'f'
      ? Desc<any, {}, {}, 'one'>
      : Desc<any>
    : true extends IsDynamic<Q>
      ? B['k'] extends 'f'
        ? // a dynamic re-select of an rpc has no entry to look up: in loose mode it reads the carried `Returns` as an
          // unplanned select does (the rows of an object are unknown), in strict mode it is unknown, and still a set of
          // scalars where the entry of the call's `*` says so: the projection is unproven, not what the call is
          StrictB<B> extends true
          ? Desc<unknown> & UnprovenScalars<Entry<B, '*'>>
          : ReturnsDesc<B['st'], false, Q, false>
        : Desc<unknown>
      : Q extends unknown
        ? B['k'] extends 'f'
          ? RpcDesc<Entry<B, Q>, Q extends '*' ? true : false, B['st'], Q>
          : Q extends '*'
            ? B['st']
            : DescOf<Entry<B, Q>, B['row'], Q, RowOfDesc<B['st']>>
        : never

export type RowOf<Rel> = Rel extends { Row: infer R } ? R : {}

// ---------------------------------------------------------------- §4.3 filter operands
// on an rpc chain the operand entry is `{ calls }` too, matched by the same dispatch as the call
export type OperandEntry<B extends BState, C extends string> =
  IsUntyped<B> extends true
    ? { type: any }
    : true extends IsDynamic<B['q']>
      ? { type: unknown }
      : B['q'] extends infer Q extends string
        ? Q extends unknown
          ? Resolve<B, StoredOpFor<B, OKey<B, Q, C>>>
          : never
        : never

// A physical column spelled like the operand of an embed (`IsPathSpelled`) is not the one a filter on that name tests: the
// request filters the embed, whose value type the physical column does not give. Precision loss: its value is unknown.
export type ValueOf<B extends BState, C extends string> = C extends keyof B['opRow']
  ? true extends IsPathSpelled<C>
    ? unknown
    : B['opRow'][C]
  : true extends IsDynamic<C>
    ? unknown
    : OperandEntry<B, C> extends infer En
      ? En extends { type: infer T }
        ? T
        : En extends Unplanned | Dynamic
          ? unknown
          : never
      : never

export type OperandReject<B extends BState, C extends string> = EntryReject<
  OperandEntry<B, C>,
  UnplannedOperandMessage,
  StrictB<B>
>

// An embed named as a filter column (`channels`, `channels.channel_details`) is printed with `kind: 'embed'`: it has no
// value to compare, only a null test (`is.null`, `not.is.null`) to take. The message names the embed it rejects.
type EmbedOnly<C extends string> =
  `PGRST100 at '${C}': an embedded resource can only be tested for null (is.null, not.is.null)`
// per member of the select: the message that rejects the embed `C`, or never when no member holds it as an embed
type EmbedReject<B extends BState, C extends string> =
  OperandEntry<B, C> extends infer En
    ? En extends { kind: 'embed' }
      ? EmbedOnly<C>
      : never
    : never

// The column argument of a filter. `Null` says whether the filter is a null test, the only one an embed takes.
type FilterColumn<B extends BState, C extends string, Null extends boolean> =
  true extends IsDynamic<C>
    ? C
    : C extends keyof B['opRow']
      ? C
      : [OperandReject<B, C>] extends [never]
        ? Null extends true
          ? C
          : [EmbedReject<B, C>] extends [never]
            ? C
            : EmbedReject<B, C>
        : OperandReject<B, C>

/** The column argument of a filter that is not a null test: an embed is rejected. */
export type ColArg<B extends BState, C extends string> = FilterColumn<B, C, false>
/** The column argument of a filter that may be a null test (`Null`): an embed is accepted if it is one. */
export type NullTestColArg<B extends BState, C extends string, Null extends boolean> = FilterColumn<
  B,
  C,
  Null
>

// whether the filter `operator.value` is a null test of an embed: `is` (or one of `Ops`) with `null`. The raw `null`
// text is one too, as the operator and the value of `filter()` and `not()` are sent as they are. An operator that
// isn't a literal can't be told, so it is let through.
export type IsNullTest<Op, V, Ops extends string = 'is'> = string extends Op
  ? true
  : [Op] extends [Ops]
    ? [V] extends [null | 'null']
      ? true
      : false
    : false

// ---------------------------------------------------------------- order columns
// an `.order()` column has the grammar of an order (`channels(id)` is a to-one embed's column, not a filter), so it is
// planned as an order and read from its own entries; an entry only says whether the planner accepts the column
// `unchecked` marks an entry that no planner entry stands behind: the order is accepted, and nothing is known of what it
// removes (a dynamic select, the `*` of a builder whose `.select()` is to come, an untyped database)
export type OrderEntry<B extends BState, C extends string, T extends string = ''> =
  IsUntyped<B> extends true
    ? { ok: true; unchecked: true }
    : true extends IsDynamic<B['q']>
      ? { ok: true; unchecked: true }
      : B['q'] extends infer Q extends string
        ? Q extends unknown
          ? EmbedOnStar<B, Q, T> extends true
            ? { ok: true; unchecked: true }
            : Resolve<B, StoredOpFor<B, OrdKey<B, Q, C, T>>>
          : never
        : never
// `*` holds no embed on an rpc or a mutation builder: its `.select()` is still to come and decides the embeds, so the
// column of an embed (`T` is a table) is not looked up for that branch of the projection, as the scanner records none
type EmbedOnStar<B extends BState, Q extends string, T extends string> = T extends ''
  ? false
  : B['k'] extends 'r'
    ? false
    : Q extends '*'
      ? true
      : false

export type OrderReject<B extends BState, C extends string, T extends string = ''> = EntryReject<
  OrderEntry<B, C, T>,
  UnplannedOperandMessage,
  StrictB<B>
>

export type OrderArg<B extends BState, C extends string> =
  true extends IsDynamic<C>
    ? C
    : C extends keyof B['opRow']
      ? C
      : [OrderReject<B, C>] extends [never]
        ? C
        : OrderReject<B, C>

// the column of an `.order()` through `{ referencedTable: T }` belongs to the embed `T` of the select, not to the root:
// the planner's entry for it decides (a table that is not an embedded resource of the select fails like it does on
// the server)
type RefOrderArg<B extends BState, C extends string, T extends string> =
  true extends IsDynamic<C> ? C : [OrderReject<B, C, T>] extends [never] ? C : OrderReject<B, C, T>
export type IsOne<T extends string, U extends string = T> = T extends unknown
  ? [U] extends [T]
    ? true
    : false
  : never
// the column argument of `.order(column, options)`: the root's when the option names no table; the embed's when it
// names exactly one literal, no member of the bag sends the column to the root (a bag that may be absent does) and the
// select can hold embeds. Anything else (a non-literal, a union of literals, a key or a bag that may be absent) can't be
// pinned to one embed: the column is not checked, nor is it for the `*` branch of a projection on an rpc or a mutation
// builder (`OrderEntry`).
export type OrderColumn<B extends BState, C extends string, O> =
  HasRef<O> extends false
    ? OrderArg<B, C>
    : HitsRoot<O> extends true
      ? C
      : EmbedOrderColumn<B, C, O>
type EmbedOrderColumn<B extends BState, C extends string, O> =
  RefTables<O> extends infer T extends string
    ? true extends IsDynamic<T>
      ? C
      : IsOne<T> extends true
        ? RefOrderArg<B, C, T>
        : C
    : C

// `.match({ ... })`: each key is checked like the column of `.eq(key, value)`. A known key takes its value type (or
// `undefined`, which the runtime drops); one the operand lookup rejects takes the rejection message as its type, so the
// error names the key and says why. A dynamic key (`string`) takes any value.
export type MatchArg<B extends BState, Q> = {
  [K in keyof Q]: K extends string
    ? ColArg<B, K> extends infer R
      ? [R] extends [K]
        ? NonNullable<ValueOf<B, K>> | undefined
        : R
      : never
    : unknown
}

// ---------------------------------------------------------------- builder state of the entry points
export type Q0 = '*'
// the relation of a chain, derived from the client's Database so that the builder carries only names. `any` as the
// Database is an untyped client (`RelDefs`)
export type RelOf<DB, S extends string, R extends string> = RelDefs<DB, S>[R & keyof RelDefs<DB, S>]
// the chain of a select: the same relation, another select (a type of its own so the builder prints the chain it
// came from and not the expanded state)
export type Reselect<B extends BState, Q extends string> = {
  k: B['k']
  s: B['s']
  r: B['r']
  row: B['row']
  opRow: B['opRow']
  st: B['st']
  q: Q
  km: B['km']
  tk: B['tk']
}
// A hover prints a property as the annotation the generated declaration wrote (an
// `import('./supabase.overrides.js').Overrides[…]` reference) whenever the type is that declaration's own. A remapped key is a fresh property with no declaration, so the hover prints its
// type. Keys, modifiers and value types are unchanged.
type Plain<T> =
  IsAny<T> extends true
    ? any
    : T extends readonly unknown[]
      ? T
      : T extends object
        ? { [K in keyof T as K extends string ? `${K}` : K]: T[K] }
        : T
export type InsertOf<DB, S extends string, R extends string> = Plain<
  RelOf<DB, S, R> extends infer Rel
    ? Rel extends { Insert: unknown }
      ? Rel['Insert']
      : never
    : never
>
export type UpdateOf<DB, S extends string, R extends string> = Plain<
  RelOf<DB, S, R> extends infer Rel
    ? Rel extends { Update: unknown }
      ? Rel['Update']
      : never
    : never
>
// The builder states are anonymous object literals on purpose: the property types of a literal are resolved on first
// read, whereas the arguments of an alias are instantiated eagerly, so `row` and `st` are only computed when a select
// or a filter reads them.
export type RB<DB, S extends string, R extends string, Q extends string> = {
  k: 'r'
  s: SchemaOf<DB, S>
  r: R
  row: RowOf<RelOf<DB, S, R>>
  opRow: RowOf<RelOf<DB, S, R>>
  st: StarOf<RelOf<DB, S, R>, InferFns<DB, S>>
  q: Q
  km: never
  tk: never
}
// the relation a write answers with: a view that does not enforce its own query can hand back a row the query rejects, so
// the Database lists the row of its writes apart (`WriteRow`) where it differs from the row of its reads. A statement an
// INSTEAD OF trigger takes (`InsteadOf`) answers with the row the trigger returns instead (`TriggerRow`): the other
// statements of the same view are PostgreSQL's own and keep `WriteRow`. `St` is the statement of the builder, or the
// statements an upsert may be (`insert` or `update`): the two may answer differently, and the write answers with either
type Answering<Rel, Row> = { [K in keyof Rel]: K extends 'Row' ? Row : Rel[K] }
type WriteRel<Rel> = Rel extends { WriteRow: infer W } ? Answering<Rel, W> : Rel
type TakenBy<Rel, St extends string> = Rel extends { InsteadOf: infer I }
  ? St extends I
    ? true
    : false
  : false
type AnswerRel<Rel, St extends string> = Rel extends unknown
  ?
      | (true extends TakenBy<Rel, St>
          ? Rel extends { TriggerRow: infer T }
            ? Answering<Rel, T>
            : Rel
          : never)
      | (false extends TakenBy<Rel, St> ? WriteRel<Rel> : never)
  : never
// the entry a member is looked up as, per statement that answers it: `t` where a trigger takes it, `w` for the others
// (`Key`). A write no trigger takes has no `tk`, and is looked up as its builder's own kind
type MemberKey<SR extends string, Taken extends boolean> = Taken extends true
  ? `t|${SR}`
  : `w|${SR}`
type TakenIn<DB, S extends string, R extends string, St extends 'insert' | 'update' | 'delete'> = (
  S extends unknown
    ? R extends unknown
      ? MemberKey<`${SchemaOf<DB, S>}|${R}`, TakenBy<RelOf<DB, S, R>, St>>
      : never
    : never
) extends infer K extends string
  ? [Extract<K, `t|${string}`>] extends [never]
    ? never
    : K
  : never
export type WB<
  DB,
  S extends string,
  R extends string,
  St extends 'insert' | 'update' | 'delete',
> = {
  k: 'w'
  s: SchemaOf<DB, S>
  r: R
  row: RowOf<AnswerRel<RelOf<DB, S, R>, St>>
  // a filter tests the rows before the write, so its operands are the row of the reads
  opRow: RowOf<RelOf<DB, S, R>>
  st: StarOf<AnswerRel<RelOf<DB, S, R>, St>, InferFns<DB, S>>
  q: Q0
  km: never
  // the type of the database stays on the check side: on the `extends` side TypeScript cannot relate it, and measures DB invariant
  tk: TakenIn<DB, S, R, St>
}
