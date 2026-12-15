import type { FilterCondition, FilterOperator, FilterTree } from '../../PostgrestFilterBuilder'
import type { HasRef } from './facts'
import type { BState, IsNullTest, NullTestColArg, ValueOf } from './lookup'

// ---------------------------------------------------------------- `.or([...])`
// The structured form of `or()`: a tree of `{ column, operator, value }` conditions. Each node is checked like the
// matching filter method (`eq`, `in`, `is`, `contains`, ...): the column through `ColArg`, the value against the
// column's type. The argument is rebuilt node by node from the inferred literal (`N`), so an error lands on the
// offending `column`, `value` or `config`.

type SearchOperator = 'fts' | 'plfts' | 'phfts' | 'wfts'

// the value an operator takes, `T` being the column's type (`unknown` when the column isn't known). An operator the
// type can't tell (`FilterOperator` itself, from a tree typed `FilterTree`) leaves the value unchecked.
type ConditionValue<Op, T> = FilterOperator extends Op
  ? unknown
  : Op extends 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'isdistinct'
    ? NonNullable<T>
    : Op extends 'in'
      ? readonly NonNullable<T>[]
      : Op extends 'is'
        ? boolean | null
        : Op extends 'cs' | 'cd'
          ? string | readonly unknown[] | Record<string, unknown>
          : Op extends 'ov'
            ? string | readonly unknown[]
            : string

// PostgREST's `pField` reads a column name and a JSON path, never an embed path: `author.name` does not parse inside
// a tree (`data->a.b` does, the dot sits in the path)
type EmbedPathInTree<C extends string> =
  `PGRST100 at '${C}': an or() tree can't filter on an embed path. Use { referencedTable } to filter an embedded table, or the string form of or().`

type IsEmbedPath<C extends string> = (
  C extends `${infer Name}->${string}` ? Name : C
) extends `${string}.${string}`
  ? true
  : false

// `Null`: the condition is a null test, the only filter an embed takes
type RootColumn<B extends BState, C extends string, Null extends boolean> =
  IsEmbedPath<C> extends true ? EmbedPathInTree<C> : NullTestColArg<B, C, Null>

type CheckCondition<B extends BState, X, O> = X extends {
  column: infer C extends string
  operator: infer Op extends FilterOperator
}
  ? {
      // with a referencedTable the column belongs to the embed: not checked against the root, nor is its value. The
      // value of a column that is rejected isn't checked either: one error says what is wrong
      column: HasRef<O> extends true
        ? C
        : RootColumn<B, C, IsNullTest<Op, X extends { value: infer V } ? V : unknown>>
      operator: Op
      value: ConditionValue<
        Op,
        HasRef<O> extends true ? unknown : IsEmbedPath<C> extends true ? unknown : ValueOf<B, C>
      >
      config?: Op extends SearchOperator ? string : never
    }
  : never

// whether a type is as wide as one of the shapes a `FilterCondition` is: a general condition, which names any column
type CoversCondition<X, C = FilterCondition> = C extends unknown
  ? [C] extends [X]
    ? true
    : never
  : never

type CheckMember<B extends BState, X, O> = X extends { and: infer L extends readonly unknown[] }
  ? { and: CheckNodes<B, L, O> }
  : X extends { or: infer L extends readonly unknown[] }
    ? { or: CheckNodes<B, L, O> }
    : X extends { not: infer Y }
      ? { not: CheckNode<B, Y, O> }
      : CheckCondition<B, X, O>

// a node typed as the general `FilterTree` names any column and any value, and walking the recursive `FilterTree`
// would not end: it is left as it is. A general `FilterCondition` is left as it is too, but only its own part of a
// union: the literal nodes next to it (a group, a condition) are checked, in a union as in a list
type CheckNode<B extends BState, X, O> = [FilterTree] extends [X]
  ? X
  : [FilterCondition] extends [X]
    ? X extends unknown
      ? [CoversCondition<X>] extends [never]
        ? CheckMember<B, X, O>
        : X
      : never
    : CheckMember<B, X, O>

type CheckNodes<B extends BState, L, O> = {
  [I in keyof L]: CheckNode<B, L[I], O>
}

type Fixed<T> = [T][T extends unknown ? 0 : never]

/**
 * The argument of `.or(...)`, given the tree or string `N` it was inferred as and the options `O` of the call: `N`
 * itself when it checks out, otherwise the checked tree, so the error names the node and says why. A string is the
 * raw PostgREST form and goes through as is. A node typed as the general `FilterTree` or `FilterCondition` (alone, or
 * as the elements of a spread) can't be checked and is let through, the nodes next to it are not.
 */
export type OrArg<B extends BState, N, O> = [N] extends [string]
  ? N
  : [N] extends [CheckNodes<B, Fixed<N>, O>]
    ? N
    : CheckNodes<B, Fixed<N>, O>

// a tree typed as the general `FilterTree` names any column
type TreeColumns<X> = [FilterTree] extends [X] ? string : ColumnsOf<X>
type ColumnsOf<X> = X extends { and: infer L extends readonly unknown[] }
  ? TreeColumns<L[number]>
  : X extends { or: infer L extends readonly unknown[] }
    ? TreeColumns<L[number]>
    : X extends { not: infer Y }
      ? TreeColumns<Y>
      : X extends { column: infer C extends string }
        ? C
        : never

/** Every column the tree names, for the facts of a filter on those columns. */
export type OrColumns<N> = N extends readonly unknown[] ? TreeColumns<N[number]> : never
