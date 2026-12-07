/**
 * AUTO-GENERATED FILE - DO NOT EDIT
 *
 * This file is automatically synchronized from @supabase/postgrest-js
 * Source: packages/core/postgrest-js/src/types/common/
 *
 * To update this file, modify the source in postgrest-js and run:
 *   pnpm run codegen
 */

import type { GenericSchema } from './common'

// Lives in `types/common` because the RPC result types need it and this directory is the part of
// postgrest-js that supabase-js copies (scripts/sync-common-types.js).

type TablesAndViews<Schema extends GenericSchema> = Schema['Tables'] & Exclude<Schema['Views'], ''>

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

// The type of a function's only argument when it has exactly one and it is required,
// whatever the argument is called. `Args: never` (a zero-argument function in older
// generated types), `Args: Record<PropertyKey, never>`, an optional argument and several
// arguments all resolve to `never`.
type SoleRequiredArgument<Args> = [Args] extends [never]
  ? never
  : IsUnion<keyof Args> extends true
    ? never
    : {} extends Args
      ? never
      : Args[keyof Args]

// Whether one signature of a function (one member of an overload union, as `Fn` is a
// naked type parameter and distributes) is a computed field of a relation: PostgREST
// treats a function whose only argument is the relation's row type as one. The argument
// is matched on its keys rather than its exact type, so that a `Row` whose column types
// were overridden (`MergeDeep`) still matches the generated `Row` the argument references.
type IsComputedFieldFunction<Fn, Row> = Fn extends { Args: infer Args }
  ? [SoleRequiredArgument<Args>] extends [never]
    ? false
    : SameKeys<SoleRequiredArgument<Args>, Row>
  : false

type ComputedField<
  Schema extends GenericSchema,
  RelationName extends keyof TablesAndViews<Schema>,
  FieldName extends keyof TablesAndViews<Schema>[RelationName]['Row'],
> = FieldName extends keyof Schema['Functions']
  ? true extends IsComputedFieldFunction<
      Schema['Functions'][FieldName],
      TablesAndViews<Schema>[RelationName]['Row']
    >
    ? FieldName
    : never
  : never

// Computed fields of a relation inferred from its `Row` keys and the schema functions, for
// types generated before the relation declared them in `ComputedFields`.
type InferredComputedFields<
  Schema extends GenericSchema,
  RelationName extends keyof TablesAndViews<Schema>,
> = {
  [K in keyof TablesAndViews<Schema>[RelationName]['Row']]: ComputedField<Schema, RelationName, K>
}[keyof TablesAndViews<Schema>[RelationName]['Row']]

// Given a relation name (Table or View) extract all the "computed fields", which PostgREST
// leaves out of a `*` selection: the names the relation declares in `ComputedFields`, or
// otherwise the ones inferred from the schema functions definitions.
export type GetComputedFields<
  Schema extends GenericSchema,
  RelationName extends keyof TablesAndViews<Schema>,
> = 'ComputedFields' extends keyof TablesAndViews<Schema>[RelationName]
  ? TablesAndViews<Schema>[RelationName] extends { ComputedFields?: infer Fields extends string }
    ? Fields
    : never
  : InferredComputedFields<Schema, RelationName>
