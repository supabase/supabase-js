import type {
  BState,
  Dynamic,
  Entry,
  IsDynamic,
  IsOne,
  OperandEntry,
  OrderEntry,
  Unbranded,
} from './lookup'

// ---------------------------------------------------------------- §6.3 facts
// F is an intersection of { cols?, embeds?, wide? }
export type Join<T extends readonly string[]> = T extends readonly [
  infer H extends string,
  ...infer R extends string[],
]
  ? R extends []
    ? H
    : `${H}.${Join<R>}`
  : never

export type EmbedPathOf<B extends BState, C extends string> =
  OperandEntry<B, C> extends infer En
    ? En extends { embed: infer P extends readonly string[] }
      ? Join<P>
      : never
    : never

// the path without its last segment: the embed a nested embed lives in (`never` at the root)
export type Init<T extends readonly string[]> = T extends readonly [
  ...infer H extends string[],
  string,
]
  ? Join<H>
  : never

// An embed filter (`.not('channels.channel_details', 'is', null)`) names the tested embed itself as the entry's
// `embed`, marked `kind: 'embed'`. Its predicate runs inside the embed it is written under, so that enclosing embed is
// the one a failing row takes down with it. It is read from the resolved path of the entry, never from the string of
// the filter: the filter may name the embeds by their relations while the select aliases them.
export type EnclosingOf<B extends BState, C extends string> =
  OperandEntry<B, C> extends infer En
    ? En extends { kind: 'embed'; embed: infer P extends readonly string[] }
      ? Init<P>
      : never
    : never
// the resolved path of the embed an embed filter tests (`never` for a column of an embed)
export type TestedEmbedOf<B extends BState, C extends string> =
  OperandEntry<B, C> extends infer En
    ? En extends { kind: 'embed'; embed: infer P extends readonly string[] }
      ? Join<P>
      : never
    : never

// facts on reads (GET / HEAD) and rpc (the filters constrain the returned rows); mutation filters constrain the old row,
// so a mutation drops what they narrow. What they widen it keeps: a filter on an embed of the response (or on a column
// the planner can't place) still applies to the embedded rows, whatever the write proves about the row's key. (Request
// ranges don't apply to mutations, PostgREST skips them: a `limit` or `range` on an embed is kept as a conservative
// widening, not a requirement.)
// The fact of a filter on a union of columns is a union (one member per column). Widening is what any member may do:
// `wide` when one member is wide, an embed widened when one member widens it. One distributive pass per key set.
//
// On an rpc every filter, limit, range and order goes through the gate, and each may remove the one row of a call that
// answers with one (the response is then `null`): `drops` says the chain has any. Only a call that can answer with one
// carries it (`DropsOf`: the descriptor `E` has a member that is not a set), so a set-returning call keeps the type of the
// bare call. Precision loss: an order that names no embed marks it too.
export type Gate<B extends BState, E, X> = B['k'] extends 'w'
  ? Widening<X>
  : B['k'] extends 'f'
    ? X & DropsOf<E>
    : X
// `drops` for a descriptor with a member that is not a set (`inherit`, a base the response state settles, is not one)
export type DropsOf<E> = true extends (E extends { base: 'many' } ? false : true)
  ? { drops: true }
  : {}
// What a `.select()` of an rpc adds to the facts: a projection may remove the one row of a call that answers with one
// (an inner embed, an empty embed, an accepted set-returning item), whatever the chain before it proved, so it carries
// `drops` too. Only `*` cannot. Precision loss: a projection of plain columns is not told from the others.
export type ProjectionDrops<B extends BState, E, Q> = B['k'] extends 'f'
  ? Q extends '*'
    ? {}
    : DropsOf<E>
  : {}
// the facts of a builder whose response is replaced by a plan or a collection: no row of the call to remove
export type NoDrops<F> = F extends unknown ? Omit<F, 'drops'> : never
type WideOf<X> = X extends { wide: true } ? true : never
type OrderedOf<X> = X extends { ordered: true } ? true : never
type WidenedEmbeds<X> = X extends { embeds: infer Em }
  ? { [P in keyof Em]: Em[P] extends { widen: true } ? P : never }[keyof Em]
  : never
type Widening<X> = ([WideOf<X>] extends [never] ? {} : { wide: true }) &
  ([OrderedOf<X>] extends [never] ? {} : { ordered: true }) &
  ([WidenedEmbeds<X>] extends [never]
    ? {}
    : { embeds: { [P in WidenedEmbeds<X>]: { widen: true } } })

// The facts a `.select()` after a filter keeps. The facts of embeds are keyed by the embeds of the select they were
// made under, and the request keeps the filters (PostgREST applies each to whichever embed of the final select answers to
// its name), so nothing says they are the embeds of the new select: an embed that was widened (or the filter named by a
// `referencedTable`) widens every left-joined to-one embed, and `nn` is dropped. So does an order through a
// `referencedTable` (`ordered`), whichever embed it was checked against: the new select can bind that name to another.
// Facts of columns of the row are kept, but for the null tests: an embed of the new select that is named like the column
// takes the test (`NotNullFact`). Precision loss: a column the filter proved non-null is nullable again after a select.
export type ReselectFacts<F> = F extends { embeds: unknown } | { ordered: true }
  ? (F extends { cols: infer C } ? { cols: Unproven<C> } : {}) &
      (F extends { drops: true } ? { drops: true } : {}) &
      (F extends { wide: true } | { ordered: true }
        ? { wide: true }
        : [WidenedEmbeds<F>] extends [never]
          ? {}
          : { wide: true })
  : F extends { cols: infer C }
    ? Omit<F, 'cols'> & { cols: Unproven<C> }
    : F
// the column facts that are not null tests (`{}` is what a null test proves of a column)
type Unproven<C> = {
  [K in keyof C as [C[K]] extends [null] ? never : {} extends C[K] ? never : K]: C[K]
}

// enum / boolean-like: a finite set of literals (text, numbers, json are not narrowed)
export type IsFinite<T> = T extends string
  ? string extends T
    ? false
    : true
  : T extends number
    ? number extends T
      ? false
      : true
    : T extends boolean
      ? true
      : false
export type Narrowable<T> =
  false extends IsFinite<NonNullable<T>> ? false : [NonNullable<T>] extends [never] ? false : true

// A filter that tests a column of the row for null (`ColFact`, `NotNullFact`) tests the embed instead when the select has
// one named like it (PostgREST, `addNullEmbedFilters`): the planner's entry for the operand says so (`kind: 'embed'`),
// and what it proves is about the embed, never about the column.
type ShadowedBy<B extends BState, C extends string> = [TestedEmbedOf<B, C>] extends [never]
  ? false
  : true
// An operand that was not planned says nothing of what answers to its name, and the select does: an embed of the root
// that outputs the name (its alias, or its relation when it has none: `addNullEmbedFilters` reads `fromMaybe relName
// relAlias`) is the one a null test of that name tests, even when it outputs nothing (`slug:channel_details()` is in the
// metadata with no outputs). Precision loss: the proof of a column is withheld whenever the select has an embed of that
// name, planned operand or not.
type NamedBySelect<B extends BState, C extends string> = B['q'] extends infer Q extends string
  ? Q extends unknown
    ? Entry<B, Q> extends infer En
      ? En extends { embeds: infer Em }
        ? C extends keyof Em
          ? true
          : false
        : false
      : never
    : never
  : never
// PostgREST reads these keys of the query string as request parameters, whatever the operator: `limit=not.is.null` is a
// range that does not parse (no limit, no predicate), not a test of a column named `limit` (`QueryParams.hs`: the
// parameters, and the keys that end in one of the embeddable ones). A column named so is never narrowed by a filter.
type LastWord<C extends string> = C extends `${string}.${infer R}` ? LastWord<R> : C
type IsReserved<C extends string> = C extends 'select' | 'columns' | 'on_conflict'
  ? true
  : LastWord<C> extends 'order' | 'limit' | 'offset' | 'and' | 'or'
    ? true
    : false
// A column named as an operand is (a `.`: the column of an embed, a `->`: a JSON path, or what PostgREST reads as
// another name: `IsUnreadable`) is not what the request filters: it is read back as the embed's or the path, so the
// column gets no proof from the filter and the filter widens all (`OpFacts`). Precision loss: a physical column named
// so is never narrowed.
export type IsPathSpelled<C extends string> = C extends
  | `${string}.${string}`
  | `${string}->${string}`
  ? true
  : IsUnreadable<C>
export type ColFact<B extends BState, C extends string, T> = C extends keyof B['opRow']
  ? IsReserved<C> extends true
    ? {}
    : true extends IsPathSpelled<C>
      ? {}
      : ShadowedBy<B, C> extends true
        ? {}
        : true extends NamedBySelect<B, C>
          ? {}
          : { cols: { [P in C]: T } }
  : {}
// the value an enum member stands for: `E.A & 'a'` is `never` (two unit types), so the member narrows as its literal
type Literal<V> = V extends string
  ? `${V}`
  : V extends number
    ? `${V}` extends `${infer N extends number}`
      ? N
      : V
    : V
export type EqFact<B extends BState, C extends string, V> = C extends keyof B['opRow']
  ? IsReserved<C> extends true
    ? {}
    : true extends IsPathSpelled<C>
      ? {}
      : Narrowable<B['opRow'][C]> extends true
        ? { cols: { [P in C]: Literal<V> } }
        : {}
  : {}

// widening from embedded operands, or from a column the planner can't place (dynamic, no operand entry, or a dynamic
// select that leaves the row unknown: a later known select keeps the fact, so the filter can't be dropped as plain)
//
// The embeds a filter widens are the ones its column names as it is written too, not only the one the planner resolved
// it to in the select alone: the request may resolve a legacy name (the relation of an aliased embed) to another embed
// that answers to it (`Candidates`). A column whose written path PostgREST reads differently (`IsUnreadable`) widens all.
export type OpFacts<B extends BState, C extends string> =
  true extends IsDynamic<C>
    ? { wide: true }
    : C extends keyof B['opRow']
      ? ShadowedBy<B, C> extends true
        ? EmbedOpFacts<B, C>
        : true extends IsPathSpelled<C>
          ? { wide: true }
          : {}
      : true extends IsDynamic<B['q']>
        ? { wide: true }
        : Unbranded extends OperandEntry<B, C> // an unplanned entry, or that of an unbranded Database
          ? { wide: true }
          : Dynamic extends OperandEntry<B, C>
            ? { wide: true }
            : EmbedOpFacts<B, C>
type EmbedOpFacts<B extends BState, C extends string> =
  true extends IsUnreadable<C>
    ? { wide: true }
    : {
        embeds: {
          [P in EmbedPathOf<B, C> | EnclosingOf<B, C> | WrittenEmbeds<B, C>]: { widen: true }
        }
      }
// the embeds the column names as written: the embed a null test names and the one it is written under, or the embed a
// column of an embed is written under
type WrittenEmbeds<B extends BState, C extends string> =
  OperandEntry<B, C> extends infer En
    ? En extends { kind: 'embed' }
      ? C | DottedPrefix<C>
      : ColumnPrefix<C>
    : never

type UnionToIntersection<U> = (U extends unknown ? (x: U) => void : never) extends (
  x: infer I
) => void
  ? I
  : never
// the facts of filters on several columns at once (`match`)
export type MultiOpFacts<B extends BState, K extends string> = [K] extends [never]
  ? {}
  : UnionToIntersection<K extends unknown ? OpFacts<B, K> : never>
// the keys of every member of a union of objects (`keyof` keeps only the keys they share): the request carries them all
export type KeysOf<Q> = Q extends unknown ? keyof Q & string : never

// `IS NOT NULL` on a root JSON path removes the SQL NULL of the expression (a NULL column, a member that is not there),
// and the JSON `null` of a `->>` too, as text has none: the fact is keyed by the expression itself (`expr`, which only
// a field that reads exactly it shares). A `->` path keeps a JSON `null` it can hold, which is no SQL NULL: `jnull`
// says whether it can.
type JsonNotNull<En> = En extends { expr: infer X extends string }
  ? En extends { jnull: true }
    ? {}
    : { cols: { [P in X]: {} } }
  : never

// The embed a null test proves present is the one the planner resolved it to, and only when no other embed of the select
// answers to the name as it is written: a legacy name (the relation of an aliased embed) is resolved in the request, where
// the filters on the other embeds move it first, and the select can be one of several (`TestedEmbedOf` is then a union).
//
// The same holds of every parent of the name (`channels` of `channels.slug`): the request resolves each segment on its own,
// and the child of the one the planner picked can be a column of the one it binds (`ParentsOne`). The embeds that output
// nothing are in the metadata (without outputs), so they are candidates too.
type Unambiguous<E, P extends string, N extends string> = E extends { embeds: infer Em }
  ? [P] extends [Candidates<Em, N>]
    ? [Candidates<Em, N>] extends [P]
      ? false extends ParentsOne<Em, N>
        ? false
        : true
      : false
    : false
  : false
// the parents of a written path: `a.b.c` has `a` and `a.b`
type Prefixes<N extends string, A extends string = ''> = N extends `${infer H}.${infer R}`
  ? `${A}${H}` | Prefixes<R, `${A}${H}.`>
  : never
// every parent of the written path is answered by one embed (`never` for a path with no parent)
type ParentsOne<Em, N extends string> =
  Prefixes<N> extends infer P
    ? P extends string
      ? [Candidates<Em, P>] extends [never]
        ? false
        : IsOne<Candidates<Em, P>>
      : never
    : never
export type NotNullFact<B extends BState, E, C extends string> =
  true extends IsDynamic<C>
    ? {}
    : C extends keyof B['opRow']
      ? IsReserved<C> extends true
        ? {}
        : true extends IsPathSpelled<C>
          ? {}
          : ShadowedBy<B, C> extends true
            ? TestedEmbedFact<B, E, C>
            : true extends NamedBySelect<B, C>
              ? {}
              : { cols: { [P in C]: {} } }
      : [JsonNotNull<OperandEntry<B, C>>] extends [never]
        ? TestedEmbedFact<B, E, C>
        : JsonNotNull<OperandEntry<B, C>>
type TestedEmbedFact<B extends BState, E, C extends string> =
  IsOne<TestedEmbedOf<B, C>> extends true
    ? true extends IsUnreadable<C>
      ? {}
      : false extends Unambiguous<E, TestedEmbedOf<B, C>, C>
        ? {}
        : { embeds: { [P in TestedEmbedOf<B, C>]: { nn: true } } }
    : {}

// the table an option bag member names: `referencedTable`, and `foreignTable` (its deprecated alias) when that is
// `undefined`, like the runtime's default
type RefValue<T, U> = Exclude<T, undefined> | (undefined extends T ? U : never)
// the effective table of every member of the option bag (`undefined` when it names none)
type RefValues<O> = O extends unknown
  ? RefValue<
      'referencedTable' extends keyof O ? O['referencedTable'] : undefined,
      'foreignTable' extends keyof O ? O['foreignTable'] : undefined
    >
  : never
// the tables an option may name, over every member of the bag: `never` when none ever has one (or only `undefined` or
// an empty string), like the runtime's truthiness check. A member without it still contributes the others' tables.
export type RefTables<O> =
  Exclude<RefValues<O>, undefined | ''> extends infer S extends string ? S : never
// the option may name an embed: its column belongs to that embed, not to the root
export type HasRef<O> = [RefTables<O>] extends [never] ? false : true
// some member of the bag filters the root: no table, or one that is `undefined` or empty (sent unprefixed)
export type HitsRoot<O> =
  undefined extends RefValues<O> ? true : '' extends RefValues<O> ? true : false

// PostgREST removes the quotes and the padding of each segment of a name before it reads the path (also around the dash
// of `a - b`, which reaches `a-b`), reads `->` as the start of a JSON path and drops a `not` segment (the negation of a
// logic group), and the planner does none of it: a name with any of these can name any embed, like one that is not a
// literal. So does one with a character no identifier has (`!inner`, `::text`): PostgREST stops reading the path where an
// identifier ends and keeps the embed path it has read, so the name can be that of any embed above the one it spells (the
// JSON path of a column comes after its own `->`, and is not an embed path). Precision loss: a name that is written so on
// purpose (`"a.b"`, `not`) widens all.
// an ASCII letter, a digit, `_`, `$`, a space, the dots and dashes of paths (the digits are spelled out: `${number}` also
// takes a tab or a newline, which PostgREST does not read as part of a name). PostgREST's `letter` is any Unicode
// alphabetic, but a character that merely has a case (`Ⓐ`) is not one and there is no safe test for the rest, so a
// non-ASCII character is no identifier character here. Precision loss: a name with an accented letter widens all.
type IsIdentChar<H extends string> = H extends
  | 'a'
  | 'b'
  | 'c'
  | 'd'
  | 'e'
  | 'f'
  | 'g'
  | 'h'
  | 'i'
  | 'j'
  | 'k'
  | 'l'
  | 'm'
  | 'n'
  | 'o'
  | 'p'
  | 'q'
  | 'r'
  | 's'
  | 't'
  | 'u'
  | 'v'
  | 'w'
  | 'x'
  | 'y'
  | 'z'
  | 'A'
  | 'B'
  | 'C'
  | 'D'
  | 'E'
  | 'F'
  | 'G'
  | 'H'
  | 'I'
  | 'J'
  | 'K'
  | 'L'
  | 'M'
  | 'N'
  | 'O'
  | 'P'
  | 'Q'
  | 'R'
  | 'S'
  | 'T'
  | 'U'
  | 'V'
  | 'W'
  | 'X'
  | 'Y'
  | 'Z'
  | '_'
  | '$'
  | ' '
  | '.'
  | '-'
  | '0'
  | '1'
  | '2'
  | '3'
  | '4'
  | '5'
  | '6'
  | '7'
  | '8'
  | '9'
  ? true
  : false
type OnlyIdentChars<S extends string> = S extends `${infer H}${infer R}`
  ? IsIdentChar<H> extends true
    ? OnlyIdentChars<R>
    : false
  : true
type BeforeArrow<S extends string> = S extends `${infer N}->${string}` ? N : S
type IsUnreadable<T extends string> = T extends unknown
  ?
      | IsDynamic<T>
      | (OnlyIdentChars<BeforeArrow<T>> extends true ? false : true)
      | (T extends
          | `${string}"${string}`
          | ` ${string}`
          | `${string} `
          | `${string} .${string}`
          | `${string}. ${string}`
          | `${string} -${string}`
          | `${string}- ${string}`
          | 'not'
          | `not.${string}`
          | `${string}.not`
          | `${string}.not.${string}`
          ? true
          : false)
  : never

// the name of a referenced table is a path key too, where a `->` makes the embed path the root: it is read differently (a
// column's `->` is a JSON path, which `ColumnPrefix` handles)
type IsUnreadableRef<T extends string> = T extends unknown
  ? IsUnreadable<T> | (T extends `${string}->${string}` ? true : false)
  : never

// a literal widens that embed, a non-literal one (or a possibly-present one) can be any: widen them all
export type RefFacts<O> =
  RefTables<O> extends infer T extends string
    ? [T] extends [never]
      ? {}
      : true extends IsUnreadableRef<T>
        ? { wide: true }
        : { embeds: { [P in T]: { widen: true } } }
    : {}

// An order of an embed by a set-returning computed field removes the embedded row when its set is empty: the planner's
// entry for the order says so (`removes`), and the embed is widened like the one a filter names (`RefFacts`). What is
// not proven to remove nothing is widened, since a type never proves non-null what PostgreSQL can return as NULL: only
// the column of one literal table that the option bag always names (`OrderColumn` checks it against that embed), a
// literal column, and an entry that is planned and none of whose members removes, keep the embed as it is. A table
// that is not a literal, a union of tables, a bag that may not name one (the order then goes to the root or to the
// embed), a column that is not a literal, a column the planner has no entry for (or rejects) and an entry nothing was
// checked for (`unchecked`: a dynamic select, the `*` of a mutation or an rpc before its select) all widen. A table that
// more than one embed answers to (an alias and a legacy name) widens too: the request decides which the order names. An
// order that names no embed at all is the root's, which removes no embed.
// What is kept is marked (`ordered`): the order was checked against this select only, so a later select widens
// (`ReselectFacts`).
type KeepsRows<En> = [En] extends [never]
  ? false
  : false extends (
        En extends { removes: true }
          ? false
          : En extends { unchecked: true }
            ? false
            : En extends { ok: true }
              ? true
              : false
      )
    ? false
    : true
// (a parent of the name that more than one embed answers to counts as well: `ParentsOne`)
type Answering<E, T extends string> = E extends { embeds: infer Em }
  ? [Candidates<Em, T>] extends [never]
    ? false
    : IsOne<Candidates<Em, T>> extends true
      ? false extends ParentsOne<Em, T>
        ? true
        : false
      : true
  : false
export type OrderFacts<B extends BState, E, C extends string, O> =
  HasRef<O> extends false
    ? {}
    : HitsRoot<O> extends true
      ? RefFacts<O>
      : RefTables<O> extends infer T extends string
        ? true extends IsUnreadableRef<T>
          ? RefFacts<O>
          : IsOne<T> extends true
            ? true extends IsDynamic<C>
              ? RefFacts<O>
              : KeepsRows<OrderEntry<B, C, T>> extends true
                ? true extends Answering<E, T>
                  ? RefFacts<O>
                  : { ordered: true }
                : RefFacts<O>
            : RefFacts<O>
        : {}

// A `filter` written under `referencedTable` T filters the embed its column names below T: PostgREST reads the key
// `T.org.slug` as the field `slug` of the embed path `T.org`, so the embed is T plus the dotted prefix of the column (a
// JSON path comes after the field, and can hold dots). A quoted name can hold a dot too, which the pattern can't tell:
// no embed is known then.
type DottedPrefix<N extends string> = N extends `${infer H}.${infer R}`
  ? R extends `${string}.${string}`
    ? `${H}.${DottedPrefix<R>}`
    : H
  : never
type ColumnPrefix<C extends string> = C extends `${infer N}->${string}`
  ? DottedPrefix<N>
  : DottedPrefix<C>
type FilteredEmbed<T extends string, C extends string> = C extends unknown
  ? [ColumnPrefix<C>] extends [never]
    ? T
    : `${T}.${ColumnPrefix<C>}`
  : never

export type RefFilterFacts<O, C extends string> =
  RefTables<O> extends infer T extends string
    ? [T] extends [never]
      ? {}
      : true extends IsUnreadableRef<T> | IsUnreadable<C>
        ? { wide: true }
        : { embeds: { [P in FilteredEmbed<T, C>]: { widen: true } } }
    : {}

export type Cols<F> = F extends { cols: infer C } ? C : {}
export type EmbedFactsOf<F, K> = F extends { embeds: infer Em }
  ? K extends keyof Em
    ? Em[K]
    : {}
  : {}

// Facts land on an embed's `outputs`: the result paths its join nullability reaches (the embed's own key, or the
// flattened fields of a spread). `OutMap` inverts them (output path -> embed key) from pre-split metadata, so a
// result path is looked up, never parsed. A spread's output differs from its embed key.
export type Outs<I> = I extends { outputs: infer O extends readonly (readonly string[])[] }
  ? Join<O[number]>
  : never
export type OutMap<E> = { [K in keyof E & string as Outs<E[K]>]: K }

// nn on an ordinary embed: the embed value is non-null. On a spread it only cancels the widening: the planned
// field type stays, because a spread field can be null on its own.
export type EmbedFact<V, Info, Em, F, Spread> = Em extends { nn: true }
  ? Spread extends true
    ? V
    : NonNullable<V>
  : (Em extends { widen: true } ? true : [WideOf<F>] extends [never] ? false : true) extends true
    ? Info extends { join: 'left'; cardinality: 'one' }
      ? V | null
      : V
    : V

// Root-level fields go through `sources` (column facts) or `outputs` (embed facts). Embedded rows are
// walked only when some embed fact exists; their fields are keyed by the mapper's pre-joined result path
// (`messages.channels`), so applying a fact is a lookup, not a parse. Embedded columns aren't narrowed.
// One alternative of a union of fact sets is enough (a filter on `'id' | 'channels.id'`): the widening of any alternative
// applies to the whole (`WideOf`), so neither this nor the embed fact distributes over the alternatives. Precision loss:
// an alternative that does not widen is widened with the others.
export type NeedsWalk<F> = [F extends { embeds: unknown } | { wide: true } ? true : never] extends [
  never,
]
  ? false
  : true

// How many arrays the value at output path `O` sits in beyond the ones the walk has already descended into. A to-many
// *spread* ancestor flattens its children into the parent as arrays, so its array sits at the very output path its
// children claim (an ordinary to-many ancestor keeps them in its own elements, at a shorter path the walk has entered).
// That is read per output occurrence: one embed can be both an ordinary and a spread occurrence, and an ancestor that
// lists `O` among its outputs introduces one layer there.
export type SpreadLift<E, P extends readonly string[], O, D extends unknown[] = []> = [
  Init<P>,
] extends [never]
  ? D
  : Init<P> extends infer Q extends string
    ? Q extends keyof E
      ? E[Q] extends { path: infer Pa extends readonly string[]; cardinality: infer C }
        ? SpreadLift<
            E,
            Pa,
            O,
            C extends 'many' ? ([O] extends [Outs<E[Q]>] ? [...D, unknown] : D) : D
          >
        : D
      : D
    : D

// the embed fact lands on the elements of the arrays a spread ancestor introduces
export type AtDepth<V, D extends unknown[], Info, Em, F, Spread> = D extends [unknown, ...infer R]
  ? V extends readonly (infer U)[]
    ? AtDepth<U, R, Info, Em, F, Spread>[]
    : V
  : EmbedFact<V, Info, Em, F, Spread>

// One output path can be claimed by several embeds (a spread and the embeds it flattens). A to-many embed never turns
// null, so when another claimant exists the to-many one is left out rather than unioned in as the unchanged value.
type NonMany<E, EK> = EK extends keyof E
  ? E[EK] extends { cardinality: 'many' }
    ? never
    : EK
  : never
// Whether the value at output path `Path` is a field of a spread of the embed `EK`: its output path differs from the
// embed key, unless the embed says it is a spread (`spread: true`, printed where a spread has an output at the very
// path of its key: `...channels(channels:slug)`, whose output path is the key but whose value is the field)
type IsSpreadOutput<I, Path, EK> = I extends { spread: true }
  ? true
  : Path extends EK
    ? false
    : true
type Claim<V, E, F, Path, EK> = EK extends keyof E
  ? AtDepth<
      V,
      E[EK] extends { path: infer Pa extends readonly string[] } ? SpreadLift<E, Pa, Path> : [],
      E[EK],
      EmbedFactsOf<F, EK>,
      F,
      IsSpreadOutput<E[EK], Path, EK>
    >
  : never
type Claims<V, E, F, Path, EK> = [NonMany<E, EK>] extends [never]
  ? Claim<V, E, F, Path, EK>
  : Claim<V, E, F, Path, NonMany<E, EK>>

export type EmbedField<V, E, OM, F, Path, W> = W extends true
  ? Path extends keyof OM
    ? Claims<Walk<V, E, OM, F, Path & string>, E, F, Path, OM[Path]>
    : V
  : V

export type Walk<V, E, OM, F, P extends string> = V extends readonly (infer U)[]
  ? Walk<U, E, OM, F, P>[]
  : V extends object
    ? { [K in keyof V]: EmbedField<V[K], E, OM, F, `${P}.${K & string}`, true> }
    : V

export type FieldFact<V, K, S, E, OM, F, W> = K extends keyof S
  ? S[K] extends keyof Cols<F>
    ? V & Cols<F>[S[K]]
    : V
  : EmbedField<V, E, OM, F, K, W>

// A `widen` fact is recorded on the embed path a filter names. The embed that actually turns null is the nearest
// left-joined to-one at or above it: the walk goes up through `!inner` joins, to-many ones included (removing an
// inner-joined row removes its parent, whatever the cardinality), and stops at a left-joined to-many (which loses
// elements, not its parent) or at the root.
export type Land<E, P> = P extends keyof E
  ? E[P] extends { join: 'inner'; path: infer Pa extends readonly string[] }
    ? Land<E, Init<Pa>>
    : E[P] extends { cardinality: 'many' }
      ? never
      : P
  : never
// A `referencedTable` names an embed by its alias, or (`url-use-legacy-target-names`, on by default in PostgREST) by the
// relation it embeds even when it has an alias, and PostgREST takes the first node of a level that answers to the name
// either way. Which one that is depends on the order of the select, so every embed whose path answers to the name at
// every segment may be the one: the embed keyed by the name, and the embeds whose `rels` (the relation of each
// segment, printed only where it differs from the key) hold it. A name that no embed answers to widens none: PostgREST
// refuses the request.
type Segments<N extends string> = N extends `${infer H}.${infer R}` ? [H, ...Segments<R>] : [N]
type Answers<
  N extends readonly string[],
  Pa extends readonly string[],
  Rl extends readonly string[],
> = N extends readonly [infer H extends string, ...infer NR extends string[]]
  ? Pa extends readonly [infer P extends string, ...infer PR extends string[]]
    ? Rl extends readonly [infer L extends string, ...infer LR extends string[]]
      ? [H] extends [P | L]
        ? Answers<NR, PR, LR>
        : false
      : false
    : false
  : Pa extends readonly []
    ? true
    : false
type ViaRels<E, N extends string> = {
  [K in keyof E]: E[K] extends {
    path: infer Pa extends readonly string[]
    rels: infer Rl extends readonly string[]
  }
    ? Answers<Segments<N>, Pa, Rl> extends true
      ? K
      : never
    : never
}[keyof E]
type Candidates<E, N> = N extends string ? (N & keyof E) | ViaRels<E, N> : never

type KeysWith<Em, T> = { [K in keyof Em]: Em[K] extends T ? K : never }[keyof Em]

// the facts as the response applies them: `widen` on the embeds the walk lands on, `nn` where it was recorded
export type ResolveFacts<E, F> = F extends { embeds: infer Em }
  ? (F extends { cols: infer C } ? { cols: C } : {}) &
      (F extends { wide: true } ? { wide: true } : {}) & {
        embeds: {
          [K in Land<E, Candidates<E, KeysWith<Em, { widen: true }>>>]: { widen: true }
        } & {
          [K in KeysWith<Em, { nn: true }>]: { nn: true }
        }
      }
  : F

// no fact at all: a union of fact sets (a filter on a union of columns) is empty only when every member is. The markers
// `ordered` and `drops` are about a later select and the response, not about a field.
type NoFacts<F> = [
  F extends unknown
    ? [Exclude<keyof F, 'ordered' | 'drops'>] extends [never]
      ? true
      : false
    : never,
] extends [true]
  ? true
  : false

export type ApplyFacts<D, F> = D extends { row: infer R; sources: infer S; embeds: infer E }
  ? NoFacts<F> extends true
    ? R
    : R extends object
      ? ResolveFacts<E, F> extends infer Fx
        ? { [K in keyof R]: FieldFact<R[K], K, S, E, OutMap<E>, Fx, NeedsWalk<Fx>> }
        : never
      : R
  : never
