/**
 * AUTO-GENERATED FILE - DO NOT EDIT
 *
 * This file is automatically synchronized from @supabase/postgrest-js
 * Source: packages/core/postgrest-js/src/types/common/
 *
 * To update this file, modify the source in postgrest-js and run:
 *   pnpm run codegen
 */

import type { GenericFunction, GenericSchema, GenericSetofOption } from './common'
import type { GetComputedFields } from './computed-fields'

// Functions matching utils
type IsMatchingArgs<
  FnArgs extends GenericFunction['Args'],
  PassedArgs extends GenericFunction['Args'],
> = [FnArgs] extends [Record<PropertyKey, never>]
  ? PassedArgs extends Record<PropertyKey, never>
    ? true
    : false
  : keyof PassedArgs extends keyof FnArgs
    ? PassedArgs extends FnArgs
      ? true
      : false
    : false

type MatchingFunctionArgs<
  Fn extends GenericFunction,
  Args extends GenericFunction['Args'],
> = Fn extends { Args: infer A extends GenericFunction['Args'] }
  ? IsMatchingArgs<A, Args> extends true
    ? Fn
    : never
  : false

type FindMatchingFunctionByArgs<
  FnUnion,
  Args extends GenericFunction['Args'],
> = FnUnion extends infer Fn extends GenericFunction ? MatchingFunctionArgs<Fn, Args> : false

// Types for working with database schemas
type TablesAndViews<Schema extends GenericSchema> = Schema['Tables'] & Exclude<Schema['Views'], ''>

// Utility types for working with unions
type UnionToIntersection<U> = (U extends any ? (k: U) => void : never) extends (k: infer I) => void
  ? I
  : never

type LastOf<T> =
  UnionToIntersection<T extends any ? () => T : never> extends () => infer R ? R : never

type IsAny<T> = 0 extends 1 & T ? true : false

type ExactMatch<T, S> = [T] extends [S] ? ([S] extends [T] ? true : false) : false

type ExtractExactFunction<Fns, Args> = Fns extends infer F
  ? F extends GenericFunction
    ? ExactMatch<F['Args'], Args> extends true
      ? F
      : never
    : never
  : never

type IsNever<T> = [T] extends [never] ? true : false

type RpcFunctionNotFound<FnName> = {
  Row: any
  Result: {
    error: true
  } & "Couldn't infer function definition matching provided arguments"
  RelationName: FnName
  Relationships: null
}

type CrossSchemaError<TableRef extends string> = {
  error: true
} & `Function returns SETOF from a different schema ('${TableRef}'). Use .overrideTypes<YourReturnType>() to specify the return type explicitly.`

// The relation a SETOF function returns. Typegen names another schema in `toSchema` (older
// clients ignore it and read the bare `to` in the request schema); a hand-written `to` may also be
// `schema.table`. The row comes from that schema, but PostgREST resolves embeds by the bare name in
// the request schema, so relationships stay there.
type SetofTarget<Options, Schema extends GenericSchema, Database> = Options extends {
  to: infer To extends string
  toSchema: infer S extends string
}
  ? S extends keyof Database
    ? Database[S] extends GenericSchema
      ? { schema: Database[S]; name: To; qualified: true }
      : { schema: Schema; name: To; qualified: false }
    : { schema: Schema; name: To; qualified: false }
  : Options extends { to: `${infer S}.${infer T}` }
    ? S extends keyof Database
      ? Database[S] extends GenericSchema
        ? { schema: Database[S]; name: T; qualified: true }
        : { schema: Schema; name: Options['to']; qualified: false }
      : { schema: Schema; name: Options['to']; qualified: false }
    : { schema: Schema; name: Options extends { to: infer To } ? To : never; qualified: false }

type OmitComputed<T, Fields extends PropertyKey> = [Fields] extends [never]
  ? T
  : T extends any[]
    ? Omit<T[number], Fields>[]
    : T extends Record<string, unknown>
      ? Omit<T, Fields>
      : T

type NullableFields<T> = T extends Record<string, unknown> ? { [K in keyof T]: T[K] | null } : T

type SetofRow<Target, Schema extends GenericSchema> = Target extends {
  schema: infer S extends GenericSchema
  name: infer N
}
  ? N extends keyof TablesAndViews<S>
    ? // Computed fields of a relation in another schema are left out here: `*` drops them, and the
      // request schema's computed fields are what an explicit selection can reach.
      [S] extends [Schema]
      ? TablesAndViews<S>[N]['Row']
      : Omit<TablesAndViews<S>[N]['Row'], GetComputedFields<S, N & string>>
    : never
  : never

export type GetRpcFunctionFilterBuilderByArgs<
  Schema extends GenericSchema,
  FnName extends string & keyof Schema['Functions'],
  Args,
  Database = unknown,
> = {
  0: Schema['Functions'][FnName]
  // If the Args is exactly never (function call without any params)
  1: IsAny<Schema> extends true
    ? any
    : IsNever<Args> extends true
      ? // Generated types spell a zero-argument definition either `Args: never` or
        // `Args: Record<PropertyKey, never>`, so both are matched before falling back to the last
        // function definition matched by name, which is for retro compatibility with a single
        // return and an union of Args
        IsNever<ExtractExactFunction<Schema['Functions'][FnName], Args>> extends true
        ? IsNever<
            ExtractExactFunction<Schema['Functions'][FnName], Record<PropertyKey, never>>
          > extends true
          ? LastOf<Schema['Functions'][FnName]>
          : ExtractExactFunction<Schema['Functions'][FnName], Record<PropertyKey, never>>
        : ExtractExactFunction<Schema['Functions'][FnName], Args>
      : Args extends Record<PropertyKey, never>
        ? LastOf<Schema['Functions'][FnName]>
        : // Otherwise, we attempt to match with one of the function definition in the union based
          // on the function arguments provided
          Args extends GenericFunction['Args']
          ? // This is for retro compatibility, if the funcition is defined with an single return and an union of Args
            // we fallback to the last function definition matched by name
            IsNever<
              LastOf<FindMatchingFunctionByArgs<Schema['Functions'][FnName], Args>>
            > extends true
            ? LastOf<Schema['Functions'][FnName]>
            : // Otherwise, we use the arguments based function definition narrowing to get the right value
              LastOf<FindMatchingFunctionByArgs<Schema['Functions'][FnName], Args>>
          : // If we can't find a matching function by args, we try to find one by function name
            ExtractExactFunction<Schema['Functions'][FnName], Args> extends GenericFunction
            ? ExtractExactFunction<Schema['Functions'][FnName], Args>
            : any
}[1] extends infer Fn
  ? // If we are dealing with an non-typed client everything is any
    IsAny<Fn> extends true
    ? { Row: any; Result: any; RelationName: FnName; Relationships: null }
    : // Otherwise, we use the arguments based function definition narrowing to get the right value
      Fn extends GenericFunction
      ? Fn['SetofOptions'] extends GenericSetofOption
        ? SetofTarget<Fn['SetofOptions'], Schema, Database> extends infer Target extends {
            schema: GenericSchema
            name: string
            qualified: boolean
          }
          ? {
              Row: [SetofRow<Target, Schema>] extends [never]
                ? // Cross-schema fallback: use Returns type when table is not in current schema
                  Fn['Returns'] extends any[]
                  ? Fn['Returns'][number] extends Record<string, unknown>
                    ? Fn['Returns'][number]
                    : CrossSchemaError<Fn['SetofOptions']['to'] & string>
                  : Fn['Returns'] extends Record<string, unknown>
                    ? Fn['Returns']
                    : CrossSchemaError<Fn['SetofOptions']['to'] & string>
                : Fn['SetofOptions']['isSetofReturn'] extends false
                  ? NullableFields<SetofRow<Target, Schema>>
                  : SetofRow<Target, Schema>
              Result: (
                (
                  Fn['SetofOptions']['isSetofReturn'] extends true
                    ? Fn['SetofOptions']['isOneToOne'] extends true
                      ? Fn['Returns'][]
                      : Fn['Returns']
                    : Fn['Returns']
                ) extends infer Result
                  ? // Without a select PostgREST leaves computed fields out, as `*` does. Only applied to a
                    // schema-qualified target: removing keys from same-schema results would break callers.
                    Target['qualified'] extends true
                    ? Target['name'] extends keyof TablesAndViews<Target['schema']>
                      ? OmitComputed<Result, GetComputedFields<Target['schema'], Target['name']>>
                      : Result
                    : Result
                  : never
              ) extends infer Result
                ? Fn['SetofOptions']['isSetofReturn'] extends false
                  ? // `RETURNS <table>` (not SETOF) answers an object whose fields are all null when the
                    // function finds no row, and null once a filter or a root `!inner` removes the row.
                    NullableFields<Result> | null
                  : Result
                : never
              RelationName: Target['name']
              Relationships: Target['name'] extends keyof Schema['Tables']
                ? Schema['Tables'][Target['name']]['Relationships']
                : string extends keyof Schema['Views']
                  ? null
                  : Target['name'] extends keyof Schema['Views']
                    ? Schema['Views'][Target['name']]['Relationships']
                    : null
            }
          : RpcFunctionNotFound<FnName>
        : {
            Row: Fn['Returns'] extends any[]
              ? Fn['Returns'][number] extends Record<string, unknown>
                ? Fn['Returns'][number]
                : never
              : Fn['Returns'] extends Record<string, unknown>
                ? Fn['Returns']
                : never
            Result: [Fn['Returns']] extends [undefined] ? Fn['Returns'] | null : Fn['Returns'] // Typegen writes `RETURNS void` as `undefined`; PostgREST answers with null.
            RelationName: FnName
            Relationships: null
          }
      : // If we failed to find the function by argument, we still pass with any but also add an overridable
        Fn extends false
        ? RpcFunctionNotFound<FnName>
        : RpcFunctionNotFound<FnName>
  : RpcFunctionNotFound<FnName>
