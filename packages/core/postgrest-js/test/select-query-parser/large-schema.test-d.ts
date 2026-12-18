import { PostgrestClient, PostgrestQueryBuilder } from '../../src/index'
import { UnionToTuple } from '../../src/select-query-parser/types'
import { expectType, TypeEqual } from '../types'

// A computed relationship requires searching the incoming foreign keys before
// falling back to the function. These 60 relationships used to exhaust the
// compiler's instantiation depth while converting that union into a tuple.
type ChildName = `child_${0 | 1 | 2 | 3 | 4 | 5}${0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`

type Database = {
  public: {
    Tables: {
      items: {
        Row: { id: number }
        Insert: { id: number }
        Update: { id?: number }
        Relationships: []
      }
      details: {
        Row: { value: string }
        Insert: { value: string }
        Update: { value?: string }
        Relationships: []
      }
    } & {
      [Name in ChildName]: {
        Row: { id: number; item_id: number }
        Insert: { id: number; item_id: number }
        Update: { id?: number; item_id?: number }
        Relationships: [
          {
            foreignKeyName: `${Name}_item_id_fkey`
            columns: ['item_id']
            referencedRelation: 'items'
            referencedColumns: ['id']
          },
        ]
      }
    }
    Views: {}
    Functions: {
      item_details: {
        Args: { item: { id: number } }
        Returns: { value: string }[]
        SetofOptions: {
          from: 'items'
          to: 'details'
          isOneToOne: false
          isSetofReturn: true
        }
      }
    }
  }
}

const postgrest = new PostgrestClient<Database>('http://localhost:54321/rest/v1')
const query = postgrest.from('items').select('id, item_details!inner(value)')
type Result = Exclude<Awaited<typeof query>['data'], null>
expectType<TypeEqual<Result, { id: number; item_details: { value: string }[] }[]>>(true)

// Conversion retains every member, including the empty and singleton cases.
expectType<TypeEqual<UnionToTuple<never>, []>>(true)
expectType<TypeEqual<UnionToTuple<'only'>, ['only']>>(true)
expectType<TypeEqual<UnionToTuple<ChildName>['length'], 60>>(true)
expectType<TypeEqual<UnionToTuple<ChildName>[number], ChildName>>(true)

// An unknown relation resolves to a `never` builder instead of falling back to the union
// of every table in the schema, avoiding excessive instantiations and spurious TS2589 errors.
{
  // @ts-expect-error No overload matches this call.
  const invalidQuery = postgrest.from('child_0O')
  const invalidSelect = invalidQuery.select('id')
  type InvalidResult = Exclude<Awaited<typeof invalidSelect>['data'], null>
  expectType<TypeEqual<InvalidResult, never[]>>(true)

  // @ts-expect-error No overload matches this call.
  const invalidSchemaQuery = postgrest.schema('public').from('child_0O')
  const invalidSchemaSelect = invalidSchemaQuery.select('id')
  type InvalidSchemaResult = Exclude<Awaited<typeof invalidSchemaSelect>['data'], null>
  expectType<TypeEqual<InvalidSchemaResult, never[]>>(true)
}

// Valid table unions and generic wrappers continue to resolve normally.
{
  const twoChildren = 'child_00' as 'child_00' | 'child_01'
  const unionQuery = postgrest.from(twoChildren).select('id')
  type UnionResult = Exclude<Awaited<typeof unionQuery>['data'], null>
  expectType<TypeEqual<UnionResult, { id: number }[]>>(true)

  // Generic wrappers retain exact PostgrestQueryBuilder assignability without deferred conditionals.
  function fromTable<T extends string & keyof Database['public']['Tables']>(
    client: PostgrestClient<Database>,
    table: T
  ): PostgrestQueryBuilder<{}, Database['public'], Database['public']['Tables'][T], T> {
    return client.from(table)
  }
  const wrapped = fromTable(postgrest, 'items').select('id')
  type WrappedResult = Exclude<Awaited<typeof wrapped>['data'], null>
  expectType<TypeEqual<WrappedResult, { id: number }[]>>(true)
}
