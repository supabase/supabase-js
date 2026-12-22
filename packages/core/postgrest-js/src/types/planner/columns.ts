import type { DefaultSchemaNameOf } from '../../PostgrestClient'
import type { ApplyFacts } from './facts'
import type { Flat } from './response'
import type { BState, Desc, Descs, IsAny, Q0, RB } from './lookup'

// ---------------------------------------------------------------- `.select([...])`
// A column list names plain columns of the relation the chain reads, so what it selects is read from the descriptor
// `.select('*')` answers with on the same chain (`Descs<B, '*'>`: the Row of the Database with the declared read types,
// the identity sources over its FactColumns; a write builder has its own), never one built here. A computed field is not a column of the Row and is left
// to the select string, as an embed, an alias and a cast are.
export type ArrayOnRpcMessage =
  'a column list is for a table or a view: an rpc result is selected with a select string'
export type EmptyListMessage =
  'a column list must name at least one column: an empty list would select every column'

/** The names of the columns a list may hold, of the chain `B`: the keys every member of a relation union shares. */
export type ColumnName<B extends BState> =
  IsAny<B['s']> extends true
    ? string
    : B['k'] extends 'f'
      ? ArrayOnRpcMessage
      : [Descs<B, Q0>] extends [{ row: infer R }]
        ? keyof R & string
        : never

/**
 * The argument: the list itself, which must be one of two things. A tuple with a first element (`{ 0: unknown }`
 * holds for a tuple that names a column and for a generic `Cols extends readonly [C, ...C[]]`, whose constraint is
 * one), or an array whose length is not known (`readonly C[]`, which may hold any number of columns, none
 * included). An empty tuple, and a union with one among its members, is neither.
 */
export type ListArg<Cols> = (Cols & { readonly 0: unknown }) | (Cols & NonTuple<Cols>)
type NonTuple<Cols> = Cols extends { readonly length: infer L }
  ? number extends L
    ? unknown
    : EmptyListMessage
  : never

// the columns a tuple names on its own: a position holding a single name is one the request certainly selects, a
// position holding a union (`[flag ? 'a' : 'b']`) selects one of its members, so none of them is certain
type Certain<Cols extends readonly string[]> = {
  [I in keyof Cols]: Cols[I] extends infer C extends string ? Only<C> : never
}[number]
type Only<C extends string, U extends string = C> = C extends unknown
  ? [U] extends [C]
    ? C
    : never
  : never

// the descriptor of one list: a tuple selects exactly the columns it names on its own, and may select the ones a
// condition picks; any other array may leave some of its element type out, so its columns are all optional
type OfList<D, Cols extends readonly string[]> = D extends { row: infer R; sources: infer S }
  ? Desc<
      number extends Cols['length']
        ? Flat<Partial<Pick<R, Cols[number] & keyof R>>>
        : [Exclude<Cols[number], Certain<Cols>>] extends [never]
          ? Flat<Pick<R, Cols[number] & keyof R>>
          : Flat<
              Pick<R, Certain<Cols> & keyof R> &
                Partial<Pick<R, Exclude<Cols[number], Certain<Cols>> & keyof R>>
            >,
      S
    >
  : never

/** The descriptor `.select(list)` answers with: one per member of a union of lists (and of the relation). */
export type ListDesc<B extends BState, Cols extends readonly string[]> = Cols extends unknown
  ? IsAny<B['s']> extends true
    ? Desc<any>
    : OfList<Descs<B, Q0>, Cols>
  : never

// ---------------------------------------------------------------- public helpers
/**
 * The columns of the table or view `Relation` of the database `DB` (the type argument of the client), in the schema
 * `Schema` (the default schema of `DB` when not given) that a column list may name.
 *
 * @example
 * ```ts
 * type Col = ColumnOf<Database, 'projects'>
 * ```
 */
export type ColumnOf<
  DB,
  Relation extends string,
  Schema extends string = DefaultSchemaNameOf<DB>,
> = ColumnName<RB<DB, Schema, Relation, Q0>>

/**
 * The row `.select(columns)` returns for the column list `Cols` of the table or view `Relation` of the database `DB`:
 * `Pick<Row, Cols[number]>` for a tuple (a column a condition picks inside it, `[flag ? 'a' : 'b']`, is optional), a
 * union of those for a union of tuples, and `Partial<Pick<Row, Cols[number]>>` for an array that is not a tuple, which
 * may leave some columns out. Every column has the type a
 * select string gives it (the declared read type, when there is one).
 *
 * @example
 * ```ts
 * async function getProject<const Cols extends readonly [ColumnOf<Database, 'projects'>, ...ColumnOf<Database, 'projects'>[]]>(
 *   id: number,
 *   columns: Cols
 * ): Promise<ColumnsRow<Database, 'projects', Cols> | null> {
 *   const { data } = await client.from('projects').select(columns).eq('id', id).maybeSingle()
 *   return data
 * }
 * ```
 */
export type ColumnsRow<
  DB,
  Relation extends string,
  Cols extends readonly string[],
  Schema extends string = DefaultSchemaNameOf<DB>,
> = ApplyFacts<ListDesc<RB<DB, Schema, Relation, Q0>, Cols>, {}>
