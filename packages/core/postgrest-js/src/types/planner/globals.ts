import type { GenericSchema } from '../common/common'

// Global interfaces filled by the generator (`@supabase/postgrest-mapper`). Without it they stay empty and every
// builder chain falls back to loose, unplanned behaviour.
declare global {
  /** Planned selects: `${kind}|${schema}|${relation}|${select}` -> entry */
  interface SupabaseSelects {}
  /**
   * Planned filter operands, `${kind}|${schema}|${relation}|${select}|${column}` -> entry, and planned `.order()`
   * columns, `order|${kind}|${schema}|${relation}|${select}|${column}` -> entry (`order@${table}|${kind}|...` for the
   * column of an order through a single literal `referencedTable`, the embed `table` of the select)
   */
  interface SupabaseOperands {}
  /**
   * The database types (`supabase gen types typescript` shape) the client reads. The generator brands it with a
   * type-only unique-symbol key (`IsPlanned`): the planned entries are those of this database and no other.
   */
  interface SupabaseDatabase {}
  /** User-owned column type overrides: `'schema.relation.column'` -> type. */
  interface SupabaseColumnTypes {}
  /** Emitted by the generator: planner state, strictness and the features of the release line. */
  interface SupabasePgrstStatus {}
}

/**
 * The type of a source column value: the user's override from `SupabaseColumnTypes` when there is one, the
 * derived type otherwise. The generator wraps every source column value in it.
 */
export type SupabaseColumnType<K extends string, Derived> = K extends keyof SupabaseColumnTypes
  ? SupabaseColumnTypes[K]
  : Derived

// ---------------------------------------------------------------- database
/** What the client reads when the generator isn't set up: any schema, any relation, `Record<string, unknown>` rows. */
export type GenericDatabase = { [schema: string]: GenericSchema }

/** The client's default database: the generator's `SupabaseDatabase`, or `GenericDatabase` without it. */
export type DefaultDatabase = keyof SupabaseDatabase extends never
  ? GenericDatabase
  : SupabaseDatabase

// ---------------------------------------------------------------- brand
// the brand key the generated module gave `SupabaseDatabase`: its symbol key. `never` while no generated module is
// loaded (the interface is empty), when no database is branded
type BrandKey = Extract<keyof SupabaseDatabase, symbol>

/**
 * Whether the database is the one the generator wrote the planned entries for: it carries the generated module's
 * unique-symbol brand, which no hand-written type, nor one from another generator, has. The key is a module-private
 * symbol of the generated file, so it is the symbol key `SupabaseDatabase` itself has: a database whose symbol key is
 * another one, whatever its value, is not it. Only a branded database is looked up in the planned entries and held to
 * the `unplanned` policy. Without a generated module there is no brand and no database is planned.
 */
export type IsPlanned<DB> = [BrandKey] extends [never]
  ? false
  : [BrandKey] extends [keyof DB]
    ? DB[BrandKey & keyof DB] extends true
      ? true
      : false
    : false

// ---------------------------------------------------------------- policy
/**
 * `SupabasePgrstStatus['unplanned']` is `'error'`: a select the planner didn't index is a type error (for a branded
 * database only: `StrictOf`).
 */
export type Strict = SupabasePgrstStatus extends { unplanned: 'error' } ? true : false

/**
 * Whether a release-line feature is available. Without the generator (`features` absent), or for a feature it
 * doesn't list, everything is enabled.
 */
export type PgrstFeature<K extends string> = SupabasePgrstStatus extends { features: infer Fs }
  ? K extends keyof Fs
    ? Fs[K] extends false
      ? false
      : true
    : true
  : true

export type UnplannedSelectMessage =
  "not indexed by @supabase/postgrest-mapper: the scanner couldn't connect this select to a relation in the same file. Call .select() on a builder from .from() in this file, or pass it as a string (select(cols as string)) and type the rows with .cast<T>()"
export type UnplannedOperandMessage =
  'not indexed by @supabase/postgrest-mapper: no operand entry for this column in this select. Check the scanner resolved the select, or pass the column as a string'
export type UnplannedRpcMessage =
  'not indexed by @supabase/postgrest-mapper: no planned call matches this rpc name, argument key set and method'
export type DynamicRpcMessage =
  'cannot tell which planned call this rpc takes: the argument keys are not known (an index signature, or more than 6 optional keys for a function with overloads). Pass an object with a more specific shape'
