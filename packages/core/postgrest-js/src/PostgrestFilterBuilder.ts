import PostgrestTransformBuilder from './PostgrestTransformBuilder'
import { encodeListValue, encodeValue } from './encodeValue'

// The comma-separated list inside `in.(...)`. Upstream turns the list `[""]` into `= ANY('{}')` (empty membership,
// SqlFragment.hs: `[""] -> "= ANY('{}') "`), so a lone empty string is sent twice, which it formats as
// `= ANY('{"",""}')` and matches an empty-string value.
const encodeInList = (values: readonly unknown[]): string => {
  const encoded = Array.from(new Set(values)).map(encodeListValue)
  if (encoded.length === 1 && encoded[0] === '""') encoded.push('""')
  return encoded.join(',')
}

// The fulltext operators take an optional text search configuration: `fts(english).value`.
const SEARCH_OPERATORS: ReadonlySet<string> = new Set(['fts', 'plfts', 'phfts', 'wfts'])

// One filter of an `or()` tree: `column.[not.]operator.value`. Upstream's `pLogicTree` reads a value up to `,` or `)`
// (or a quoted one), so every value but a boolean goes through the list encoder.
const encodeCondition = (condition: FilterCondition, negated: boolean): string => {
  const { column, operator, value, config } = condition
  const sign = negated ? 'not.' : ''
  if (operator === 'in') {
    if (!Array.isArray(value)) throw new TypeError(`or(): \`in\` on \`${column}\` takes an array`)
    return `${column}.${sign}in.(${encodeInList(value)})`
  }
  if (operator === 'is') {
    if (value !== true && value !== false && value !== null) {
      throw new TypeError(`or(): \`is\` on \`${column}\` takes true, false or null`)
    }
    return `${column}.${sign}is.${value}`
  }
  const name =
    SEARCH_OPERATORS.has(operator) && config !== undefined ? `${operator}(${config})` : operator
  return `${column}.${sign}${name}.${encodeListValue(value)}`
}

const encodeNodes = (nodes: readonly FilterTree[]): string => {
  if (nodes.length === 0) throw new TypeError('or(): a group needs at least one condition')
  return nodes.map((node) => encodeNode(node, false)).join(',')
}

const encodeNode = (node: FilterTree, negated: boolean): string => {
  if ('not' in node) return encodeNode(node.not, true)
  const sign = negated ? 'not.' : ''
  if ('and' in node) return `${sign}and(${encodeNodes(node.and)})`
  if ('or' in node) return `${sign}or(${encodeNodes(node.or)})`
  return encodeCondition(node, negated)
}
import type {
  Gate,
  KeysOf,
  MultiOpFacts,
  NotNullFact,
  OpFacts,
  ColFact,
  EqFact,
  RefFacts,
  RefFilterFacts,
  HasRef,
  HitsRoot,
} from './types/planner/facts'
import type {
  BState,
  ColArg,
  IsNullTest,
  MatchArg,
  MState,
  NullTestColArg,
  ValueOf,
} from './types/planner/lookup'
import type { RefOpts } from './types/planner/options'
import type { OrArg, OrColumns } from './types/planner/or'

export type FilterOperator =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'like'
  | 'ilike'
  | 'is'
  | 'isdistinct'
  | 'in'
  | 'cs'
  | 'cd'
  | 'sl'
  | 'sr'
  | 'nxl'
  | 'nxr'
  | 'adj'
  | 'ov'
  | 'fts'
  | 'plfts'
  | 'phfts'
  | 'wfts'
  | 'match'
  | 'imatch'

/**
 * One filter of an `or()` tree: a column, one of the operators `filter()` takes, and a value of the type that operator
 * takes: `in` a list, `is` a boolean or `null`, any other operator a value of its own.
 */
export type FilterCondition =
  | {
      column: string
      operator: 'in'
      value: readonly unknown[]
      /** The text search configuration (`english`): only for `fts`, `plfts`, `phfts` and `wfts`. */
      config?: string
    }
  | { column: string; operator: 'is'; value: boolean | null; config?: string }
  | {
      column: string
      operator: Exclude<FilterOperator, 'in' | 'is'>
      value: unknown
      config?: string
    }

/** A tree of filters for `or()`: a condition, an `and` or `or` group of trees, or the negation of one of those. */
export type FilterTree =
  | FilterCondition
  | { and: readonly FilterTree[] }
  | { or: readonly FilterTree[] }
  | { not: FilterCondition | { and: readonly FilterTree[] } | { or: readonly FilterTree[] } }

export type InvalidMethodError<S extends string> = { Error: S }

export type TextSearchOptions = { config?: string; type?: 'plain' | 'phrase' | 'websearch' }

export default class PostgrestFilterBuilder<
  B extends BState,
  E,
  F,
  M extends MState,
> extends PostgrestTransformBuilder<B, E, F, M> {
  /**
   * Match only rows where `column` is equal to `value`.
   *
   * A JS array is always sent as a Postgres array literal. To compare a `json` or `jsonb` column with a JSON array,
   * pass `JSON.stringify(value)`: the array literal is not valid JSON (the empty array is sent as `{{}}`, which a
   * `jsonb` column rejects rather than reading it as an empty JSON object).
   *
   * To check if the value of `column` is NULL, you should use `.is()` instead.
   *
   * @param column - The column to filter on
   * @param value - The value to filter with
   *
   * @category Database
   * @subcategory Using filters
   *
   * @example With `select()`
   * ```ts
   * const { data, error } = await supabase
   *   .from('characters')
   *   .select()
   *   .eq('name', 'Leia')
   * ```
   *
   * @exampleSql With `select()`
   * ```sql
   * create table
   *   characters (id int8 primary key, name text);
   *
   * insert into
   *   characters (id, name)
   * values
   *   (1, 'Luke'),
   *   (2, 'Leia'),
   *   (3, 'Han');
   * ```
   *
   * @exampleResponse With `select()`
   * ```json
   * {
   *   "data": [
   *     {
   *       "id": 2,
   *       "name": "Leia"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   */
  eq<const C extends string, const V extends NonNullable<ValueOf<B, C>>>(
    column: ColArg<B, C>,
    value: V
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C> & EqFact<B, C, V>>, M>
  eq(column: string, value: unknown): any {
    this.url.searchParams.append(column as string, `eq.${encodeValue(value)}`)
    return this
  }

  /**
   * Match only rows where `column` is not equal to `value`.
   *
   * This filter does not include rows where `column` is `NULL`. To match null
   * values, use `.is(column, null)` instead.
   *
   * @param column - The column to filter on
   * @param value - The value to filter with
   *
   * @category Database
   * @subcategory Using filters
   *
   * @example With `select()`
   * ```ts
   * const { data, error } = await supabase
   *   .from('characters')
   *   .select()
   *   .neq('name', 'Leia')
   * ```
   *
   * @exampleSql With `select()`
   * ```sql
   * create table
   *   characters (id int8 primary key, name text);
   *
   * insert into
   *   characters (id, name)
   * values
   *   (1, 'Luke'),
   *   (2, 'Leia'),
   *   (3, 'Han');
   * ```
   *
   * @exampleResponse With `select()`
   * ```json
   * {
   *   "data": [
   *     {
   *       "id": 1,
   *       "name": "Luke"
   *     },
   *     {
   *       "id": 3,
   *       "name": "Han"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   */
  neq<const C extends string, const V extends NonNullable<ValueOf<B, C>>>(
    column: ColArg<B, C>,
    value: V
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  neq(column: string, value: unknown): any {
    this.url.searchParams.append(column as string, `neq.${encodeValue(value)}`)
    return this
  }

  /**
   * Match only rows where `column` is greater than `value`.
   *
   * @param column - The column to filter on
   * @param value - The value to filter with
   *
   * @category Database
   * @subcategory Using filters
   *
   * @exampleDescription With `select()`
   * When using [reserved words](https://www.postgresql.org/docs/current/sql-keywords-appendix.html) for column names you need
   * to add double quotes e.g. `.gt('"order"', 2)`
   *
   * @example With `select()`
   * ```ts
   * const { data, error } = await supabase
   *   .from('characters')
   *   .select()
   *   .gt('id', 2)
   * ```
   *
   * @exampleSql With `select()`
   * ```sql
   * create table
   *   characters (id int8 primary key, name text);
   *
   * insert into
   *   characters (id, name)
   * values
   *   (1, 'Luke'),
   *   (2, 'Leia'),
   *   (3, 'Han');
   * ```
   *
   * @exampleResponse With `select()`
   * ```json
   * {
   *   "data": [
   *     {
   *       "id": 3,
   *       "name": "Han"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   */
  gt<const C extends string>(
    column: ColArg<B, C>,
    value: NonNullable<ValueOf<B, C>>
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  gt(column: string, value: unknown): any {
    this.url.searchParams.append(column, `gt.${encodeValue(value)}`)
    return this
  }

  /**
   * Match only rows where `column` is greater than or equal to `value`.
   *
   * @param column - The column to filter on
   * @param value - The value to filter with
   *
   * @category Database
   * @subcategory Using filters
   *
   * @example With `select()`
   * ```ts
   * const { data, error } = await supabase
   *   .from('characters')
   *   .select()
   *   .gte('id', 2)
   * ```
   *
   * @exampleSql With `select()`
   * ```sql
   * create table
   *   characters (id int8 primary key, name text);
   *
   * insert into
   *   characters (id, name)
   * values
   *   (1, 'Luke'),
   *   (2, 'Leia'),
   *   (3, 'Han');
   * ```
   *
   * @exampleResponse With `select()`
   * ```json
   * {
   *   "data": [
   *     {
   *       "id": 2,
   *       "name": "Leia"
   *     },
   *     {
   *       "id": 3,
   *       "name": "Han"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   */
  gte<const C extends string>(
    column: ColArg<B, C>,
    value: NonNullable<ValueOf<B, C>>
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  gte(column: string, value: unknown): any {
    this.url.searchParams.append(column, `gte.${encodeValue(value)}`)
    return this
  }

  /**
   * Match only rows where `column` is less than `value`.
   *
   * @param column - The column to filter on
   * @param value - The value to filter with
   *
   * @category Database
   * @subcategory Using filters
   *
   * @example With `select()`
   * ```ts
   * const { data, error } = await supabase
   *   .from('characters')
   *   .select()
   *   .lt('id', 2)
   * ```
   *
   * @exampleSql With `select()`
   * ```sql
   * create table
   *   characters (id int8 primary key, name text);
   *
   * insert into
   *   characters (id, name)
   * values
   *   (1, 'Luke'),
   *   (2, 'Leia'),
   *   (3, 'Han');
   * ```
   *
   * @exampleResponse With `select()`
   * ```json
   * {
   *   "data": [
   *     {
   *       "id": 1,
   *       "name": "Luke"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   */
  lt<const C extends string>(
    column: ColArg<B, C>,
    value: NonNullable<ValueOf<B, C>>
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  lt(column: string, value: unknown): any {
    this.url.searchParams.append(column, `lt.${encodeValue(value)}`)
    return this
  }

  /**
   * Match only rows where `column` is less than or equal to `value`.
   *
   * @param column - The column to filter on
   * @param value - The value to filter with
   *
   * @category Database
   * @subcategory Using filters
   *
   * @example With `select()`
   * ```ts
   * const { data, error } = await supabase
   *   .from('characters')
   *   .select()
   *   .lte('id', 2)
   * ```
   *
   * @exampleSql With `select()`
   * ```sql
   * create table
   *   characters (id int8 primary key, name text);
   *
   * insert into
   *   characters (id, name)
   * values
   *   (1, 'Luke'),
   *   (2, 'Leia'),
   *   (3, 'Han');
   * ```
   *
   * @exampleResponse With `select()`
   * ```json
   * {
   *   "data": [
   *     {
   *       "id": 1,
   *       "name": "Luke"
   *     },
   *     {
   *       "id": 2,
   *       "name": "Leia"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   */
  lte<const C extends string>(
    column: ColArg<B, C>,
    value: NonNullable<ValueOf<B, C>>
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  lte(column: string, value: unknown): any {
    this.url.searchParams.append(column, `lte.${encodeValue(value)}`)
    return this
  }

  /**
   * Match only rows where `column` matches `pattern` case-sensitively.
   *
   * @param column - The column to filter on
   * @param pattern - The pattern to match with
   *
   * @category Database
   * @subcategory Using filters
   *
   * @example With `select()`
   * ```ts
   * const { data, error } = await supabase
   *   .from('characters')
   *   .select()
   *   .like('name', '%Lu%')
   * ```
   *
   * @exampleSql With `select()`
   * ```sql
   * create table
   *   characters (id int8 primary key, name text);
   *
   * insert into
   *   characters (id, name)
   * values
   *   (1, 'Luke'),
   *   (2, 'Leia'),
   *   (3, 'Han');
   * ```
   *
   * @exampleResponse With `select()`
   * ```json
   * {
   *   "data": [
   *     {
   *       "id": 1,
   *       "name": "Luke"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   */
  like<const C extends string>(
    column: ColArg<B, C>,
    pattern: string
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  like(column: string, pattern: string): any {
    this.url.searchParams.append(column, `like.${pattern}`)
    return this
  }

  /**
   * Match only rows where `column` matches all of `patterns` case-sensitively.
   *
   * @param column - The column to filter on
   * @param patterns - The patterns to match with
   *
   * @category Database
   * @subcategory Using filters
   */
  likeAllOf<const C extends string>(
    column: ColArg<B, C>,
    patterns: readonly string[]
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  likeAllOf(column: string, patterns: readonly string[]): any {
    this.url.searchParams.append(column, `like(all).${encodeValue(patterns)}`)
    return this
  }

  /**
   * Match only rows where `column` matches any of `patterns` case-sensitively.
   *
   * @param column - The column to filter on
   * @param patterns - The patterns to match with
   *
   * @category Database
   * @subcategory Using filters
   */
  likeAnyOf<const C extends string>(
    column: ColArg<B, C>,
    patterns: readonly string[]
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  likeAnyOf(column: string, patterns: readonly string[]): any {
    this.url.searchParams.append(column, `like(any).${encodeValue(patterns)}`)
    return this
  }

  /**
   * Match only rows where `column` matches `pattern` case-insensitively.
   *
   * @param column - The column to filter on
   * @param pattern - The pattern to match with
   *
   * @category Database
   * @subcategory Using filters
   *
   * @example With `select()`
   * ```ts
   * const { data, error } = await supabase
   *   .from('characters')
   *   .select()
   *   .ilike('name', '%lu%')
   * ```
   *
   * @exampleSql With `select()`
   * ```sql
   * create table
   *   characters (id int8 primary key, name text);
   *
   * insert into
   *   characters (id, name)
   * values
   *   (1, 'Luke'),
   *   (2, 'Leia'),
   *   (3, 'Han');
   * ```
   *
   * @exampleResponse With `select()`
   * ```json
   * {
   *   "data": [
   *     {
   *       "id": 1,
   *       "name": "Luke"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   */
  ilike<const C extends string>(
    column: ColArg<B, C>,
    pattern: string
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  ilike(column: string, pattern: string): any {
    this.url.searchParams.append(column, `ilike.${pattern}`)
    return this
  }

  /**
   * Match only rows where `column` matches all of `patterns` case-insensitively.
   *
   * @param column - The column to filter on
   * @param patterns - The patterns to match with
   *
   * @category Database
   * @subcategory Using filters
   */
  ilikeAllOf<const C extends string>(
    column: ColArg<B, C>,
    patterns: readonly string[]
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  ilikeAllOf(column: string, patterns: readonly string[]): any {
    this.url.searchParams.append(column, `ilike(all).${encodeValue(patterns)}`)
    return this
  }

  /**
   * Match only rows where `column` matches any of `patterns` case-insensitively.
   *
   * @param column - The column to filter on
   * @param patterns - The patterns to match with
   *
   * @category Database
   * @subcategory Using filters
   */
  ilikeAnyOf<const C extends string>(
    column: ColArg<B, C>,
    patterns: readonly string[]
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  ilikeAnyOf(column: string, patterns: readonly string[]): any {
    this.url.searchParams.append(column, `ilike(any).${encodeValue(patterns)}`)
    return this
  }

  /**
   * Match only rows where `column` matches the PostgreSQL regex `pattern`
   * case-sensitively (using the `~` operator).
   *
   * @param column - The column to filter on
   * @param pattern - The PostgreSQL regular expression pattern to match with
   */
  regexMatch<const C extends string>(
    column: ColArg<B, C>,
    pattern: string
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  regexMatch(column: string, pattern: string): any {
    this.url.searchParams.append(column, `match.${pattern}`)
    return this
  }

  /**
   * Match only rows where `column` matches the PostgreSQL regex `pattern`
   * case-insensitively (using the `~*` operator).
   *
   * @param column - The column to filter on
   * @param pattern - The PostgreSQL regular expression pattern to match with
   */
  regexIMatch<const C extends string>(
    column: ColArg<B, C>,
    pattern: string
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  regexIMatch(column: string, pattern: string): any {
    this.url.searchParams.append(column, `imatch.${pattern}`)
    return this
  }

  /**
   * Match only rows where `column` IS `value`.
   *
   * For non-boolean columns, this is only relevant for checking if the value of
   * `column` is NULL by setting `value` to `null`.
   *
   * For boolean columns, you can also set `value` to `true` or `false` and it
   * will behave the same way as `.eq()`.
   *
   * @param column - The column to filter on
   * @param value - The value to filter with
   *
   * @category Database
   * @subcategory Using filters
   *
   * @exampleDescription Checking for nullness, true or false
   * Using the `eq()` filter doesn't work when filtering for `null`.
   *
   * Instead, you need to use `is()`.
   *
   * @example Checking for nullness, true or false
   * ```ts
   * const { data, error } = await supabase
   *   .from('countries')
   *   .select()
   *   .is('name', null)
   * ```
   *
   * @exampleSql Checking for nullness, true or false
   * ```sql
   * create table
   *   countries (id int8 primary key, name text);
   *
   * insert into
   *   countries (id, name)
   * values
   *   (1, 'null'),
   *   (2, null);
   * ```
   *
   * @exampleResponse Checking for nullness, true or false
   * ```json
   * {
   *   "data": [
   *     {
   *       "id": 2,
   *       "name": "null"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   */
  is<const C extends string, const V extends boolean | null>(
    column: NullTestColArg<B, C, IsNullTest<'is', V>>,
    value: V
  ): PostgrestFilterBuilder<
    B,
    E,
    F & Gate<B, E, OpFacts<B, C> & (V extends null ? ColFact<B, C, null> : {})>,
    M
  >
  is(column: string, value: boolean | null): any {
    this.url.searchParams.append(column, `is.${value}`)
    return this
  }

  /**
   * Match only rows where `column` IS DISTINCT FROM `value`.
   *
   * Unlike `.neq()`, rows where `column` is `NULL` match: a `NULL` column is
   * distinct from any non-NULL `value`.
   *
   * `value` can't be `null`: PostgREST would compare against the text `'null'`,
   * not SQL `NULL`. To filter on nullness use `.not(column, 'is', null)` or
   * `.is(column, null)`.
   *
   * @param column - The column to filter on
   * @param value - The value to filter with
   */
  isDistinct<const C extends string>(
    column: ColArg<B, C>,
    value: NonNullable<ValueOf<B, C>>
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  isDistinct(column: string, value: unknown): any {
    this.url.searchParams.append(column, `isdistinct.${encodeValue(value)}`)
    return this
  }

  /**
   * Match only rows where `column` is included in the `values` array.
   *
   * @param column - The column to filter on
   * @param values - The values array to filter with
   *
   * @category Database
   * @subcategory Using filters
   *
   * @example With `select()`
   * ```ts
   * const { data, error } = await supabase
   *   .from('characters')
   *   .select()
   *   .in('name', ['Leia', 'Han'])
   * ```
   *
   * @exampleSql With `select()`
   * ```sql
   * create table
   *   characters (id int8 primary key, name text);
   *
   * insert into
   *   characters (id, name)
   * values
   *   (1, 'Luke'),
   *   (2, 'Leia'),
   *   (3, 'Han');
   * ```
   *
   * @exampleResponse With `select()`
   * ```json
   * {
   *   "data": [
   *     {
   *       "id": 2,
   *       "name": "Leia"
   *     },
   *     {
   *       "id": 3,
   *       "name": "Han"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   */
  in<const C extends string, const V extends NonNullable<ValueOf<B, C>>>(
    column: ColArg<B, C>,
    values: readonly V[]
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C> & EqFact<B, C, V>>, M>
  in(column: string, values: readonly unknown[]): any {
    this.url.searchParams.append(column, `in.(${encodeInList(values)})`)
    return this
  }

  /**
   * Match only rows where `column` is NOT included in the `values` array.
   *
   * @param column - The column to filter on
   * @param values - The values array to filter with
   */
  notIn<const C extends string, const V extends NonNullable<ValueOf<B, C>>>(
    column: ColArg<B, C>,
    values: readonly V[]
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  notIn(column: string, values: readonly unknown[]): any {
    this.url.searchParams.append(column, `not.in.(${encodeInList(values)})`)
    return this
  }

  /**
   * Only relevant for jsonb, array, and range columns. Match only rows where
   * `column` contains every element appearing in `value`.
   *
   * @param column - The jsonb, array, or range column to filter on
   * @param value - The jsonb, array, or range value to filter with
   *
   * @category Database
   * @subcategory Using filters
   *
   * @example On array columns
   * ```ts
   * const { data, error } = await supabase
   *   .from('issues')
   *   .select()
   *   .contains('tags', ['is:open', 'priority:low'])
   * ```
   *
   * @exampleSql On array columns
   * ```sql
   * create table
   *   issues (
   *     id int8 primary key,
   *     title text,
   *     tags text[]
   *   );
   *
   * insert into
   *   issues (id, title, tags)
   * values
   *   (1, 'Cache invalidation is not working', array['is:open', 'severity:high', 'priority:low']),
   *   (2, 'Use better names', array['is:open', 'severity:low', 'priority:medium']);
   * ```
   *
   * @exampleResponse On array columns
   * ```json
   * {
   *   "data": [
   *     {
   *       "title": "Cache invalidation is not working"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   *
   * @exampleDescription On range columns
   * Postgres supports a number of [range
   * types](https://www.postgresql.org/docs/current/rangetypes.html). You
   * can filter on range columns using the string representation of range
   * values.
   *
   * @example On range columns
   * ```ts
   * const { data, error } = await supabase
   *   .from('reservations')
   *   .select()
   *   .contains('during', '[2000-01-01 13:00, 2000-01-01 13:30)')
   * ```
   *
   * @exampleSql On range columns
   * ```sql
   * create table
   *   reservations (
   *     id int8 primary key,
   *     room_name text,
   *     during tsrange
   *   );
   *
   * insert into
   *   reservations (id, room_name, during)
   * values
   *   (1, 'Emerald', '[2000-01-01 13:00, 2000-01-01 15:00)'),
   *   (2, 'Topaz', '[2000-01-02 09:00, 2000-01-02 10:00)');
   * ```
   *
   * @exampleResponse On range columns
   * ```json
   * {
   *   "data": [
   *     {
   *       "id": 1,
   *       "room_name": "Emerald",
   *       "during": "[\"2000-01-01 13:00:00\",\"2000-01-01 15:00:00\")"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   *
   * @example On `jsonb` columns
   * ```ts
   * const { data, error } = await supabase
   *   .from('users')
   *   .select('name')
   *   .contains('address', { postcode: 90210 })
   * ```
   *
   * @exampleSql On `jsonb` columns
   * ```sql
   * create table
   *   users (
   *     id int8 primary key,
   *     name text,
   *     address jsonb
   *   );
   *
   * insert into
   *   users (id, name, address)
   * values
   *   (1, 'Michael', '{ "postcode": 90210, "street": "Melrose Place" }'),
   *   (2, 'Jane', '{}');
   * ```
   *
   * @exampleResponse On `jsonb` columns
   * ```json
   * {
   *   "data": [
   *     {
   *       "name": "Michael"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   */
  contains<const C extends string>(
    column: ColArg<B, C>,
    value: string | readonly unknown[] | Record<string, unknown>
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  contains(column: string, value: string | readonly unknown[] | Record<string, unknown>): any {
    // a string is a range literal and goes as is, an array becomes an array literal, an object JSON
    this.url.searchParams.append(column, `cs.${encodeValue(value)}`)
    return this
  }

  /**
   * Only relevant for jsonb, array, and range columns. Match only rows where
   * every element appearing in `column` is contained by `value`.
   *
   * @param column - The jsonb, array, or range column to filter on
   * @param value - The jsonb, array, or range value to filter with
   *
   * @category Database
   * @subcategory Using filters
   *
   * @example On array columns
   * ```ts
   * const { data, error } = await supabase
   *   .from('classes')
   *   .select('name')
   *   .containedBy('days', ['monday', 'tuesday', 'wednesday', 'friday'])
   * ```
   *
   * @exampleSql On array columns
   * ```sql
   * create table
   *   classes (
   *     id int8 primary key,
   *     name text,
   *     days text[]
   *   );
   *
   * insert into
   *   classes (id, name, days)
   * values
   *   (1, 'Chemistry', array['monday', 'friday']),
   *   (2, 'History', array['monday', 'wednesday', 'thursday']);
   * ```
   *
   * @exampleResponse On array columns
   * ```json
   * {
   *   "data": [
   *     {
   *       "name": "Chemistry"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   *
   * @exampleDescription On range columns
   * Postgres supports a number of [range
   * types](https://www.postgresql.org/docs/current/rangetypes.html). You
   * can filter on range columns using the string representation of range
   * values.
   *
   * @example On range columns
   * ```ts
   * const { data, error } = await supabase
   *   .from('reservations')
   *   .select()
   *   .containedBy('during', '[2000-01-01 00:00, 2000-01-01 23:59)')
   * ```
   *
   * @exampleSql On range columns
   * ```sql
   * create table
   *   reservations (
   *     id int8 primary key,
   *     room_name text,
   *     during tsrange
   *   );
   *
   * insert into
   *   reservations (id, room_name, during)
   * values
   *   (1, 'Emerald', '[2000-01-01 13:00, 2000-01-01 15:00)'),
   *   (2, 'Topaz', '[2000-01-02 09:00, 2000-01-02 10:00)');
   * ```
   *
   * @exampleResponse On range columns
   * ```json
   * {
   *   "data": [
   *     {
   *       "id": 1,
   *       "room_name": "Emerald",
   *       "during": "[\"2000-01-01 13:00:00\",\"2000-01-01 15:00:00\")"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   *
   * @example On `jsonb` columns
   * ```ts
   * const { data, error } = await supabase
   *   .from('users')
   *   .select('name')
   *   .containedBy('address', {})
   * ```
   *
   * @exampleSql On `jsonb` columns
   * ```sql
   * create table
   *   users (
   *     id int8 primary key,
   *     name text,
   *     address jsonb
   *   );
   *
   * insert into
   *   users (id, name, address)
   * values
   *   (1, 'Michael', '{ "postcode": 90210, "street": "Melrose Place" }'),
   *   (2, 'Jane', '{}');
   * ```
   *
   * @exampleResponse On `jsonb` columns
   * ```json
   *   {
   *     "data": [
   *       {
   *         "name": "Jane"
   *       }
   *     ],
   *     "status": 200,
   *     "statusText": "OK"
   *   }
   *
   * ```
   */
  containedBy<const C extends string>(
    column: ColArg<B, C>,
    value: string | readonly unknown[] | Record<string, unknown>
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  containedBy(column: string, value: string | readonly unknown[] | Record<string, unknown>): any {
    // a string is a range literal and goes as is, an array becomes an array literal, an object JSON
    this.url.searchParams.append(column, `cd.${encodeValue(value)}`)
    return this
  }

  /**
   * Only relevant for range columns. Match only rows where every element in
   * `column` is greater than any element in `range`.
   *
   * @param column - The range column to filter on
   * @param range - The range to filter with
   *
   * @category Database
   * @subcategory Using filters
   *
   * @exampleDescription With `select()`
   * Postgres supports a number of [range
   * types](https://www.postgresql.org/docs/current/rangetypes.html). You
   * can filter on range columns using the string representation of range
   * values.
   *
   * @example With `select()`
   * ```ts
   * const { data, error } = await supabase
   *   .from('reservations')
   *   .select()
   *   .rangeGt('during', '[2000-01-02 08:00, 2000-01-02 09:00)')
   * ```
   *
   * @exampleSql With `select()`
   * ```sql
   * create table
   *   reservations (
   *     id int8 primary key,
   *     room_name text,
   *     during tsrange
   *   );
   *
   * insert into
   *   reservations (id, room_name, during)
   * values
   *   (1, 'Emerald', '[2000-01-01 13:00, 2000-01-01 15:00)'),
   *   (2, 'Topaz', '[2000-01-02 09:00, 2000-01-02 10:00)');
   * ```
   *
   * @exampleResponse With `select()`
   * ```json
   *   {
   *     "data": [
   *       {
   *         "id": 2,
   *         "room_name": "Topaz",
   *         "during": "[\"2000-01-02 09:00:00\",\"2000-01-02 10:00:00\")"
   *       }
   *     ],
   *     "status": 200,
   *     "statusText": "OK"
   *   }
   *
   * ```
   */
  rangeGt<const C extends string>(
    column: ColArg<B, C>,
    range: string
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  rangeGt(column: string, range: string): any {
    this.url.searchParams.append(column, `sr.${range}`)
    return this
  }

  /**
   * Only relevant for range columns. Match only rows where every element in
   * `column` is either contained in `range` or greater than any element in
   * `range`.
   *
   * @param column - The range column to filter on
   * @param range - The range to filter with
   *
   * @category Database
   * @subcategory Using filters
   *
   * @exampleDescription With `select()`
   * Postgres supports a number of [range
   * types](https://www.postgresql.org/docs/current/rangetypes.html). You
   * can filter on range columns using the string representation of range
   * values.
   *
   * @example With `select()`
   * ```ts
   * const { data, error } = await supabase
   *   .from('reservations')
   *   .select()
   *   .rangeGte('during', '[2000-01-02 08:30, 2000-01-02 09:30)')
   * ```
   *
   * @exampleSql With `select()`
   * ```sql
   * create table
   *   reservations (
   *     id int8 primary key,
   *     room_name text,
   *     during tsrange
   *   );
   *
   * insert into
   *   reservations (id, room_name, during)
   * values
   *   (1, 'Emerald', '[2000-01-01 13:00, 2000-01-01 15:00)'),
   *   (2, 'Topaz', '[2000-01-02 09:00, 2000-01-02 10:00)');
   * ```
   *
   * @exampleResponse With `select()`
   * ```json
   *   {
   *     "data": [
   *       {
   *         "id": 2,
   *         "room_name": "Topaz",
   *         "during": "[\"2000-01-02 09:00:00\",\"2000-01-02 10:00:00\")"
   *       }
   *     ],
   *     "status": 200,
   *     "statusText": "OK"
   *   }
   *
   * ```
   */
  rangeGte<const C extends string>(
    column: ColArg<B, C>,
    range: string
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  rangeGte(column: string, range: string): any {
    this.url.searchParams.append(column, `nxl.${range}`)
    return this
  }

  /**
   * Only relevant for range columns. Match only rows where every element in
   * `column` is less than any element in `range`.
   *
   * @param column - The range column to filter on
   * @param range - The range to filter with
   *
   * @category Database
   * @subcategory Using filters
   *
   * @exampleDescription With `select()`
   * Postgres supports a number of [range
   * types](https://www.postgresql.org/docs/current/rangetypes.html). You
   * can filter on range columns using the string representation of range
   * values.
   *
   * @example With `select()`
   * ```ts
   * const { data, error } = await supabase
   *   .from('reservations')
   *   .select()
   *   .rangeLt('during', '[2000-01-01 15:00, 2000-01-01 16:00)')
   * ```
   *
   * @exampleSql With `select()`
   * ```sql
   * create table
   *   reservations (
   *     id int8 primary key,
   *     room_name text,
   *     during tsrange
   *   );
   *
   * insert into
   *   reservations (id, room_name, during)
   * values
   *   (1, 'Emerald', '[2000-01-01 13:00, 2000-01-01 15:00)'),
   *   (2, 'Topaz', '[2000-01-02 09:00, 2000-01-02 10:00)');
   * ```
   *
   * @exampleResponse With `select()`
   * ```json
   * {
   *   "data": [
   *     {
   *       "id": 1,
   *       "room_name": "Emerald",
   *       "during": "[\"2000-01-01 13:00:00\",\"2000-01-01 15:00:00\")"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   */
  rangeLt<const C extends string>(
    column: ColArg<B, C>,
    range: string
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  rangeLt(column: string, range: string): any {
    this.url.searchParams.append(column, `sl.${range}`)
    return this
  }

  /**
   * Only relevant for range columns. Match only rows where every element in
   * `column` is either contained in `range` or less than any element in
   * `range`.
   *
   * @param column - The range column to filter on
   * @param range - The range to filter with
   *
   * @category Database
   * @subcategory Using filters
   *
   * @exampleDescription With `select()`
   * Postgres supports a number of [range
   * types](https://www.postgresql.org/docs/current/rangetypes.html). You
   * can filter on range columns using the string representation of range
   * values.
   *
   * @example With `select()`
   * ```ts
   * const { data, error } = await supabase
   *   .from('reservations')
   *   .select()
   *   .rangeLte('during', '[2000-01-01 14:00, 2000-01-01 16:00)')
   * ```
   *
   * @exampleSql With `select()`
   * ```sql
   * create table
   *   reservations (
   *     id int8 primary key,
   *     room_name text,
   *     during tsrange
   *   );
   *
   * insert into
   *   reservations (id, room_name, during)
   * values
   *   (1, 'Emerald', '[2000-01-01 13:00, 2000-01-01 15:00)'),
   *   (2, 'Topaz', '[2000-01-02 09:00, 2000-01-02 10:00)');
   * ```
   *
   * @exampleResponse With `select()`
   * ```json
   *   {
   *     "data": [
   *       {
   *         "id": 1,
   *         "room_name": "Emerald",
   *         "during": "[\"2000-01-01 13:00:00\",\"2000-01-01 15:00:00\")"
   *       }
   *     ],
   *     "status": 200,
   *     "statusText": "OK"
   *   }
   *
   * ```
   */
  rangeLte<const C extends string>(
    column: ColArg<B, C>,
    range: string
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  rangeLte(column: string, range: string): any {
    this.url.searchParams.append(column, `nxr.${range}`)
    return this
  }

  /**
   * Only relevant for range columns. Match only rows where `column` is
   * mutually exclusive to `range` and there can be no element between the two
   * ranges.
   *
   * @param column - The range column to filter on
   * @param range - The range to filter with
   *
   * @category Database
   * @subcategory Using filters
   *
   * @exampleDescription With `select()`
   * Postgres supports a number of [range
   * types](https://www.postgresql.org/docs/current/rangetypes.html). You
   * can filter on range columns using the string representation of range
   * values.
   *
   * @example With `select()`
   * ```ts
   * const { data, error } = await supabase
   *   .from('reservations')
   *   .select()
   *   .rangeAdjacent('during', '[2000-01-01 12:00, 2000-01-01 13:00)')
   * ```
   *
   * @exampleSql With `select()`
   * ```sql
   * create table
   *   reservations (
   *     id int8 primary key,
   *     room_name text,
   *     during tsrange
   *   );
   *
   * insert into
   *   reservations (id, room_name, during)
   * values
   *   (1, 'Emerald', '[2000-01-01 13:00, 2000-01-01 15:00)'),
   *   (2, 'Topaz', '[2000-01-02 09:00, 2000-01-02 10:00)');
   * ```
   *
   * @exampleResponse With `select()`
   * ```json
   * {
   *   "data": [
   *     {
   *       "id": 1,
   *       "room_name": "Emerald",
   *       "during": "[\"2000-01-01 13:00:00\",\"2000-01-01 15:00:00\")"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   */
  rangeAdjacent<const C extends string>(
    column: ColArg<B, C>,
    range: string
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  rangeAdjacent(column: string, range: string): any {
    this.url.searchParams.append(column, `adj.${range}`)
    return this
  }

  /**
   * Only relevant for array and range columns. Match only rows where
   * `column` and `value` have an element in common.
   *
   * @param column - The array or range column to filter on
   * @param value - The array or range value to filter with
   *
   * @category Database
   * @subcategory Using filters
   *
   * @example On array columns
   * ```ts
   * const { data, error } = await supabase
   *   .from('issues')
   *   .select('title')
   *   .overlaps('tags', ['is:closed', 'severity:high'])
   * ```
   *
   * @exampleSql On array columns
   * ```sql
   * create table
   *   issues (
   *     id int8 primary key,
   *     title text,
   *     tags text[]
   *   );
   *
   * insert into
   *   issues (id, title, tags)
   * values
   *   (1, 'Cache invalidation is not working', array['is:open', 'severity:high', 'priority:low']),
   *   (2, 'Use better names', array['is:open', 'severity:low', 'priority:medium']);
   * ```
   *
   * @exampleResponse On array columns
   * ```json
   * {
   *   "data": [
   *     {
   *       "title": "Cache invalidation is not working"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   *
   * @exampleDescription On range columns
   * Postgres supports a number of [range
   * types](https://www.postgresql.org/docs/current/rangetypes.html). You
   * can filter on range columns using the string representation of range
   * values.
   *
   * @example On range columns
   * ```ts
   * const { data, error } = await supabase
   *   .from('reservations')
   *   .select()
   *   .overlaps('during', '[2000-01-01 12:45, 2000-01-01 13:15)')
   * ```
   *
   * @exampleSql On range columns
   * ```sql
   * create table
   *   reservations (
   *     id int8 primary key,
   *     room_name text,
   *     during tsrange
   *   );
   *
   * insert into
   *   reservations (id, room_name, during)
   * values
   *   (1, 'Emerald', '[2000-01-01 13:00, 2000-01-01 15:00)'),
   *   (2, 'Topaz', '[2000-01-02 09:00, 2000-01-02 10:00)');
   * ```
   *
   * @exampleResponse On range columns
   * ```json
   * {
   *   "data": [
   *     {
   *       "id": 1,
   *       "room_name": "Emerald",
   *       "during": "[\"2000-01-01 13:00:00\",\"2000-01-01 15:00:00\")"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   */
  overlaps<const C extends string>(
    column: ColArg<B, C>,
    value: string | readonly unknown[]
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  overlaps(column: string, value: string | readonly unknown[]): any {
    // a string is a range literal and goes as is, an array becomes an array literal
    this.url.searchParams.append(column, `ov.${encodeValue(value)}`)
    return this
  }

  /**
   * Only relevant for text and tsvector columns. Match only rows where
   * `column` matches the query string in `query`.
   *
   * @param column - The text or tsvector column to filter on
   * @param query - The query text to match with
   * @param options - Named parameters
   * @param options.config - The text search configuration to use
   * @param options.type - Change how the `query` text is interpreted
   *
   * @category Database
   * @subcategory Using filters
   *
   * @remarks
   * - For more information, see [Postgres full text search](/docs/guides/database/full-text-search).
   *
   * @example Text search
   * ```ts
   * const result = await supabase
   *   .from("texts")
   *   .select("content")
   *   .textSearch("content", `'eggs' & 'ham'`, {
   *     config: "english",
   *   });
   * ```
   *
   * @exampleSql Text search
   * ```sql
   * create table texts (
   *   id      bigint
   *           primary key
   *           generated always as identity,
   *   content text
   * );
   *
   * insert into texts (content) values
   *     ('Four score and seven years ago'),
   *     ('The road goes ever on and on'),
   *     ('Green eggs and ham')
   * ;
   * ```
   *
   * @exampleResponse Text search
   * ```json
   * {
   *   "data": [
   *     {
   *       "content": "Green eggs and ham"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   *
   * @exampleDescription Basic normalization
   * Uses PostgreSQL's `plainto_tsquery` function.
   *
   * @example Basic normalization
   * ```ts
   * const { data, error } = await supabase
   *   .from('quotes')
   *   .select('catchphrase')
   *   .textSearch('catchphrase', `'fat' & 'cat'`, {
   *     type: 'plain',
   *     config: 'english'
   *   })
   * ```
   *
   * @exampleDescription Full normalization
   * Uses PostgreSQL's `phraseto_tsquery` function.
   *
   * @example Full normalization
   * ```ts
   * const { data, error } = await supabase
   *   .from('quotes')
   *   .select('catchphrase')
   *   .textSearch('catchphrase', `'fat' & 'cat'`, {
   *     type: 'phrase',
   *     config: 'english'
   *   })
   * ```
   *
   * @exampleDescription Websearch
   * Uses PostgreSQL's `websearch_to_tsquery` function.
   * This function will never raise syntax errors, which makes it possible to use raw user-supplied input for search, and can be used
   * with advanced operators.
   *
   * - `unquoted text`: text not inside quote marks will be converted to terms separated by & operators, as if processed by plainto_tsquery.
   * - `"quoted text"`: text inside quote marks will be converted to terms separated by `<->` operators, as if processed by phraseto_tsquery.
   * - `OR`: the word “or” will be converted to the | operator.
   * - `-`: a dash will be converted to the ! operator.
   *
   * @example Websearch
   * ```ts
   * const { data, error } = await supabase
   *   .from('quotes')
   *   .select('catchphrase')
   *   .textSearch('catchphrase', `'fat or cat'`, {
   *     type: 'websearch',
   *     config: 'english'
   *   })
   * ```
   */
  textSearch<const C extends string>(
    column: ColArg<B, C>,
    query: string,
    options?: TextSearchOptions
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, OpFacts<B, C>>, M>
  textSearch(column: string, query: string, { config, type }: TextSearchOptions = {}): any {
    let typePart = ''
    if (type === 'plain') {
      typePart = 'pl'
    } else if (type === 'phrase') {
      typePart = 'ph'
    } else if (type === 'websearch') {
      typePart = 'w'
    }
    const configPart = config === undefined ? '' : `(${config})`
    this.url.searchParams.append(column, `${typePart}fts${configPart}.${query}`)
    return this
  }

  /**
   * Match only rows where each column in `query` keys is equal to its
   * associated value. Shorthand for multiple `.eq()`s.
   *
   * @param query - The object to filter with, with column names as keys mapped
   * to their filter values
   *
   * @category Database
   * @subcategory Using filters
   *
   * @example With `select()`
   * ```ts
   * const { data, error } = await supabase
   *   .from('characters')
   *   .select('name')
   *   .match({ id: 2, name: 'Leia' })
   * ```
   *
   * @exampleSql With `select()`
   * ```sql
   * create table
   *   characters (id int8 primary key, name text);
   *
   * insert into
   *   characters (id, name)
   * values
   *   (1, 'Luke'),
   *   (2, 'Leia'),
   *   (3, 'Han');
   * ```
   *
   * @exampleResponse With `select()`
   * ```json
   * {
   *   "data": [
   *     {
   *       "name": "Leia"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   */
  match<const Q extends Record<string, unknown>>(
    query: MatchArg<B, Q>
  ): PostgrestFilterBuilder<B, E, F & Gate<B, E, MultiOpFacts<B, KeysOf<Q>>>, M>
  match(query: Record<string, unknown>): any {
    // every value is encoded before any is appended, so a value that throws leaves the builder unchanged
    const filters = Object.entries(query)
      // columns with `undefined` value needs to be filtered out, otherwise it'll
      // show up as `?column=eq.undefined`
      .filter(([_, value]) => value !== undefined)
      .map(([column, value]) => [column, `eq.${encodeValue(value)}`] as const)
    for (const [column, filter] of filters) this.url.searchParams.append(column, filter)
    return this
  }

  /**
   * Match only rows which doesn't satisfy the filter.
   *
   * Unlike most filters, `opearator` and `value` are used as-is and need to
   * follow [PostgREST
   * syntax](https://postgrest.org/en/stable/api.html#operators). You also need
   * to make sure they are properly sanitized.
   *
   * @param column - The column to filter on
   * @param operator - The operator to be negated to filter with, following
   * PostgREST syntax
   * @param value - The value to filter with, following PostgREST syntax
   *
   * @category Database
   * @subcategory Using filters
   *
   * @remarks
   * not() expects you to use the raw PostgREST syntax for the filter values.
   *
   * ```ts
   * .not('id', 'in', '(5,6,7)')  // Use `()` for `in` filter
   * .not('arraycol', 'cs', '{"a","b"}')  // Use `cs` for `contains()`, `{}` for array values
   * ```
   *
   * @example With `select()`
   * ```ts
   * const { data, error } = await supabase
   *   .from('countries')
   *   .select()
   *   .not('name', 'is', null)
   * ```
   *
   * @exampleSql With `select()`
   * ```sql
   * create table
   *   countries (id int8 primary key, name text);
   *
   * insert into
   *   countries (id, name)
   * values
   *   (1, 'null'),
   *   (2, null);
   * ```
   *
   * @exampleResponse With `select()`
   * ```json
   *   {
   *     "data": [
   *       {
   *         "id": 1,
   *         "name": "null"
   *       }
   *     ],
   *     "status": 200,
   *     "statusText": "OK"
   *   }
   *
   * ```
   */
  not<const C extends string, const Op extends FilterOperator | (string & {}), const V>(
    column: NullTestColArg<B, C, IsNullTest<Op, V>>,
    operator: Op,
    value: V
  ): PostgrestFilterBuilder<
    B,
    E,
    F &
      Gate<
        B,
        E,
        OpFacts<B, C> & (Op extends 'is' ? (V extends null ? NotNullFact<B, E, C> : {}) : {})
      >,
    M
  >
  not(column: string, operator: string, value: unknown): any {
    this.url.searchParams.append(column, `not.${operator}.${value}`)
    return this as any
  }

  /**
   * Match only rows which satisfy at least one of the filters.
   *
   * Pass a list of conditions (`{ column, operator, value }`), or a string in
   * the raw [PostgREST
   * syntax](https://postgrest.org/en/stable/api.html#operators).
   *
   * With a list, every column is checked like the column of `.eq()` and every
   * value like the value of the matching filter method (`.in()` takes a list,
   * `.is()` a boolean or `null`, `.contains()` an array or an object, ...). The
   * values are encoded for you: a value such as `'Smith, John'` can't change
   * the filter. Nest conditions with `{ and: [...] }` and `{ or: [...] }`
   * and negate one with `{ not: ... }` (it takes a condition, `and` or `or`,
   * not another `not`). `config` sets the text search configuration of `fts`,
   * `plfts`, `phfts` and `wfts`. A list or group needs at least one condition.
   *
   * A list built by code, such as `terms.map(...)`, needs its operators kept as
   * literals: annotate the callback (`(t): FilterCondition => ...`) or write
   * `operator: 'ilike' as const`. Its column and value are then checked only as
   * far as their types say.
   *
   * The columns of a list can't be embed paths (`author.name`): PostgREST
   * doesn't read them inside a group. Use `referencedTable` to filter an
   * embedded table instead.
   *
   * With a string, `filters` is used as-is and needs to follow PostgREST
   * syntax. You also need to make sure it's properly sanitized
   * (`encodeFilterValue()` encodes a value for it).
   *
   * It's currently not possible to do an `.or()` filter across multiple tables.
   *
   * @param filters - The conditions to use, or the filters following PostgREST
   * syntax
   * @param options - Named parameters
   * @param options.referencedTable - Set this to filter on referenced tables
   * instead of the parent table
   * @param options.foreignTable - Deprecated, use `referencedTable` instead
   *
   * @category Database
   * @subcategory Using filters
   *
   * @remarks
   * or() expects you to use the raw PostgREST syntax for the filter names and values.
   *
   * ```ts
   * .or('id.in.(5,6,7), arraycol.cs.{"a","b"}')  // Use `()` for `in` filter, `{}` for array values and `cs` for `contains()`.
   * .or('id.in.(5,6,7), arraycol.cd.{"a","b"}')  // Use `cd` for `containedBy()`
   * ```
   *
   * @example With `select()`
   * ```ts
   * const { data, error } = await supabase
   *   .from('characters')
   *   .select('name')
   *   .or('id.eq.2,name.eq.Han')
   * ```
   *
   * @exampleSql With `select()`
   * ```sql
   * create table
   *   characters (id int8 primary key, name text);
   *
   * insert into
   *   characters (id, name)
   * values
   *   (1, 'Luke'),
   *   (2, 'Leia'),
   *   (3, 'Han');
   * ```
   *
   * @exampleResponse With `select()`
   * ```json
   * {
   *   "data": [
   *     {
   *       "name": "Leia"
   *     },
   *     {
   *       "name": "Han"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   *
   * @example Use `or` with a list of conditions
   * ```ts
   * const input = 'Han, Solo'
   * const { data, error } = await supabase
   *   .from('characters')
   *   .select('name')
   *   .or([
   *     { column: 'name', operator: 'eq', value: input },
   *     { and: [{ column: 'id', operator: 'gte', value: 2 }, { column: 'id', operator: 'lt', value: 3 }] },
   *   ])
   * ```
   *
   * @exampleSql Use `or` with a list of conditions
   * ```sql
   * create table
   *   characters (id int8 primary key, name text);
   *
   * insert into
   *   characters (id, name)
   * values
   *   (1, 'Luke'),
   *   (2, 'Leia'),
   *   (3, 'Han, Solo');
   * ```
   *
   * @exampleResponse Use `or` with a list of conditions
   * ```json
   * {
   *   "data": [
   *     {
   *       "name": "Leia"
   *     },
   *     {
   *       "name": "Han, Solo"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   *
   * @example Use `or` with `and`
   * ```ts
   * const { data, error } = await supabase
   *   .from('characters')
   *   .select('name')
   *   .or('id.gt.3,and(id.eq.1,name.eq.Luke)')
   * ```
   *
   * @exampleSql Use `or` with `and`
   * ```sql
   * create table
   *   characters (id int8 primary key, name text);
   *
   * insert into
   *   characters (id, name)
   * values
   *   (1, 'Luke'),
   *   (2, 'Leia'),
   *   (3, 'Han');
   * ```
   *
   * @exampleResponse Use `or` with `and`
   * ```json
   * {
   *   "data": [
   *     {
   *       "name": "Luke"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   *
   * @example Use `or` on referenced tables
   * ```ts
   * const { data, error } = await supabase
   *   .from('orchestral_sections')
   *   .select(`
   *     name,
   *     instruments!inner (
   *       name
   *     )
   *   `)
   *   .or('section_id.eq.1,name.eq.guzheng', { referencedTable: 'instruments' })
   * ```
   *
   * @exampleSql Use `or` on referenced tables
   * ```sql
   * create table
   *   orchestral_sections (id int8 primary key, name text);
   * create table
   *   instruments (
   *     id int8 primary key,
   *     section_id int8 not null references orchestral_sections,
   *     name text
   *   );
   *
   * insert into
   *   orchestral_sections (id, name)
   * values
   *   (1, 'strings'),
   *   (2, 'woodwinds');
   * insert into
   *   instruments (id, section_id, name)
   * values
   *   (1, 2, 'flute'),
   *   (2, 1, 'violin');
   * ```
   *
   * @exampleResponse Use `or` on referenced tables
   * ```json
   * {
   *   "data": [
   *     {
   *       "name": "strings",
   *       "instruments": [
   *         {
   *           "name": "violin"
   *         }
   *       ]
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   */
  or<const N extends string | readonly FilterTree[], const O extends RefOpts | undefined = {}>(
    filters: OrArg<B, N, O>,
    // a rest tuple, like `.order()`: an optional parameter would drop `undefined` from the inferred `O`, and an option
    // bag that may be absent filters the root
    ...options: [] | [options: O]
  ): PostgrestFilterBuilder<
    B,
    E,
    F & Gate<B, E, (HitsRoot<O> extends true ? MultiOpFacts<B, OrColumns<N>> : {}) & RefFacts<O>>,
    M
  >
  or(
    filters: string | readonly FilterTree[],
    { foreignTable, referencedTable = foreignTable }: RefOpts = {}
  ): any {
    const key = referencedTable ? `${referencedTable}.or` : 'or'
    // the whole tree is encoded before it is appended, so a group that throws leaves the builder unchanged
    const body = typeof filters === 'string' ? filters : encodeNodes(filters)
    this.url.searchParams.append(key, `(${body})`)
    return this
  }

  /**
   * Match only rows which satisfy the filter. This is an escape hatch - you
   * should use the specific filter methods wherever possible.
   *
   * Unlike most filters, `opearator` and `value` are used as-is and need to
   * follow [PostgREST
   * syntax](https://postgrest.org/en/stable/api.html#operators). You also need
   * to make sure they are properly sanitized.
   *
   * @param column - The column to filter on
   * @param operator - The operator to filter with, following PostgREST syntax
   * @param value - The value to filter with, following PostgREST syntax
   *
   * @category Database
   * @subcategory Using filters
   *
   * @remarks
   * filter() expects you to use the raw PostgREST syntax for the filter values.
   *
   * ```ts
   * .filter('id', 'in', '(5,6,7)')  // Use `()` for `in` filter
   * .filter('arraycol', 'cs', '{"a","b"}')  // Use `cs` for `contains()`, `{}` for array values
   * ```
   *
   * @example With `select()`
   * ```ts
   * const { data, error } = await supabase
   *   .from('characters')
   *   .select()
   *   .filter('name', 'in', '("Han","Yoda")')
   * ```
   *
   * @exampleSql With `select()`
   * ```sql
   * create table
   *   characters (id int8 primary key, name text);
   *
   * insert into
   *   characters (id, name)
   * values
   *   (1, 'Luke'),
   *   (2, 'Leia'),
   *   (3, 'Han');
   * ```
   *
   * @exampleResponse With `select()`
   * ```json
   * {
   *   "data": [
   *     {
   *       "id": 3,
   *       "name": "Han"
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   *
   * @example On a referenced table
   * ```ts
   * const { data, error } = await supabase
   *   .from('orchestral_sections')
   *   .select(`
   *     name,
   *     instruments!inner (
   *       name
   *     )
   *   `)
   *   .filter('instruments.name', 'eq', 'flute')
   * ```
   *
   * @exampleSql On a referenced table
   * ```sql
   * create table
   *   orchestral_sections (id int8 primary key, name text);
   * create table
   *    instruments (
   *     id int8 primary key,
   *     section_id int8 not null references orchestral_sections,
   *     name text
   *   );
   *
   * insert into
   *   orchestral_sections (id, name)
   * values
   *   (1, 'strings'),
   *   (2, 'woodwinds');
   * insert into
   *   instruments (id, section_id, name)
   * values
   *   (1, 2, 'flute'),
   *   (2, 1, 'violin');
   * ```
   *
   * @exampleResponse On a referenced table
   * ```json
   * {
   *   "data": [
   *     {
   *       "name": "woodwinds",
   *       "instruments": [
   *         {
   *           "name": "flute"
   *         }
   *       ]
   *     }
   *   ],
   *   "status": 200,
   *   "statusText": "OK"
   * }
   * ```
   */
  filter<
    const C extends string,
    const Op extends `${'' | 'not.'}${FilterOperator}` | (string & {}),
    const V,
    const O extends RefOpts | undefined = {},
  >(
    // a referencedTable filter column belongs to the embed: not checked against the root
    column: HasRef<O> extends true ? C : NullTestColArg<B, C, IsNullTest<Op, V, 'is' | 'not.is'>>,
    operator: Op,
    value: V,
    // a rest tuple, like `.order()`: an option bag that may be absent filters the root
    ...options: [] | [options: O]
  ): PostgrestFilterBuilder<
    B,
    E,
    F & Gate<B, E, (HitsRoot<O> extends true ? OpFacts<B, C> : {}) & RefFilterFacts<O, C>>,
    M
  >
  filter(
    column: string,
    operator: string,
    value: unknown,
    { foreignTable, referencedTable = foreignTable }: RefOpts = {}
  ): any {
    this.url.searchParams.append(
      referencedTable ? `${referencedTable}.${column}` : column,
      `${operator}.${value}`
    )
    return this
  }
}
