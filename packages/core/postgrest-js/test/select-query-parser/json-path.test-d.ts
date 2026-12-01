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
