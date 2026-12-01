import { expectType, TypeEqual } from '../types'
import { JsonPathToType } from '../../src/select-query-parser/utils'
import { PostgrestClient } from '../../src/index'

// Test JsonPathToType with non-nullable JSON
{
  type Data = {
    a: {
      b: number
    }
  }

  type result = JsonPathToType<Data, 'a.b'>
  expectType<TypeEqual<result, number>>(true)
}

// Test JsonPathToType with nullable JSON
{
  type Data = {
    a: {
      b: number
    }
  } | null

  type result = JsonPathToType<Data, 'a.b'>
  expectType<TypeEqual<result, number | null>>(true)
}

// Test JsonPathToType with nested nullable JSON
{
  type Data = {
    a: {
      b: {
        c: string
      } | null
    }
  }

  type result = JsonPathToType<Data, 'a.b.c'>
  expectType<TypeEqual<result, string | null>>(true)
}

// Test JsonPathToType with nullable root and path
{
  type Data = {
    key: string
  } | null

  type result = JsonPathToType<Data, 'key'>
  expectType<TypeEqual<result, string | null>>(true)
}

// Test JsonPathToType keeps never for a missing key on nullable JSON, so callers can fall back
{
  type Data = {
    key: string
  } | null

  type result = JsonPathToType<Data, 'missing'>
  expectType<TypeEqual<result, never>>(true)
}

// ->> on an untyped record stays `string` on a non-null column, since `unknown` can't carry null
{
  type Database = {
    public: {
      Tables: {
        t: {
          Row: { id: number; meta: Record<string, unknown> }
          Insert: { id?: number; meta: Record<string, unknown> }
          Update: { id?: number; meta?: Record<string, unknown> }
          Relationships: []
        }
      }
      Views: {}
      Functions: {}
      Enums: {}
      CompositeTypes: {}
    }
  }
  const result = await new PostgrestClient<Database>('http://localhost')
    .from('t')
    .select('text:meta->>key, json:meta->key')
    .single()
  if (result.error) {
    throw new Error(result.error.message)
  }
  expectType<TypeEqual<typeof result.data.text, string>>(true)
  expectType<TypeEqual<typeof result.data.json, unknown>>(true)
}

// An explicit cast on a string JSON property decides the type (#2929)
{
  type Database = {
    public: {
      Tables: {
        items: {
          Row: {
            metadata: { quantity: string; kind: 'A' | 'B' }
            extra: { quantity: string } | null
          }
          Insert: { metadata: { quantity: string; kind: 'A' | 'B' } }
          Update: { metadata?: { quantity: string; kind: 'A' | 'B' } }
          Relationships: []
        }
      }
      Views: {}
      Functions: {}
      Enums: {}
      CompositeTypes: {}
    }
  }
  const result = await new PostgrestClient<Database>('http://localhost')
    .from('items')
    .select(
      'quantity:metadata->>quantity::int4, kind:metadata->>kind, varchar_kind:metadata->>kind::varchar, enum_kind:metadata->>kind::item_kind, jsonb_kind:metadata->kind::jsonb, int_quantity:metadata->>quantity::int, bigint_quantity:metadata->>quantity::bigint, bool_flag:metadata->>quantity::boolean, nullable_quantity:extra->>quantity::int4'
    )
    .single()
  if (result.error) {
    throw new Error(result.error.message)
  }
  expectType<TypeEqual<typeof result.data.quantity, number>>(true)
  expectType<TypeEqual<typeof result.data.kind, 'A' | 'B'>>(true)
  expectType<TypeEqual<typeof result.data.varchar_kind, 'A' | 'B'>>(true)
  expectType<TypeEqual<typeof result.data.enum_kind, 'A' | 'B'>>(true)
  expectType<TypeEqual<typeof result.data.jsonb_kind, 'A' | 'B'>>(true)
  expectType<TypeEqual<typeof result.data.int_quantity, number>>(true)
  expectType<TypeEqual<typeof result.data.bigint_quantity, number>>(true)
  expectType<TypeEqual<typeof result.data.bool_flag, boolean>>(true)
  expectType<TypeEqual<typeof result.data.nullable_quantity, number | null>>(true)
}
