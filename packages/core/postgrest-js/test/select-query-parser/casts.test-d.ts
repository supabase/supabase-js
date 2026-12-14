import { expectType, TypeEqual } from '../types'
import { PostgrestClient } from '../../src/index'
import type { Json } from '../../src/select-query-parser/types'

type Database = {
  public: {
    Tables: {
      items: {
        Row: {
          data: {
            quantity: string
            payload: string
            kind: 'A' | 'B'
            count: number
            scores: number[]
            meta: { a: number }
            opt_scores?: number[]
            mixed: string | { a: number }
          }
          quantity: string | null
          flag: string
          label: string
          created_at: string
          amount: number
        }
        Insert: {}
        Update: {}
        Relationships: []
      }
    }
    Views: {}
    Functions: {}
    Enums: {}
    CompositeTypes: {}
  }
}

const client = new PostgrestClient<Database>('http://localhost')

// An explicit cast is applied on top of the `->` / `->>` accessor
{
  const result = await client
    .from('items')
    .select(
      'text_jsonb:data->>quantity::jsonb, text_json:data->>payload::json, json_text:data->kind::text, json_citext:data->kind::citext, json_kind:data->kind, json_int:data->count::int4, json_num_jsonb:data->count::jsonb'
    )
    .single()
  if (result.error) throw new Error(result.error.message)
  expectType<TypeEqual<typeof result.data.text_jsonb, Json>>(true)
  expectType<TypeEqual<typeof result.data.text_json, Json>>(true)
  expectType<TypeEqual<typeof result.data.json_text, string>>(true)
  expectType<TypeEqual<typeof result.data.json_citext, string>>(true)
  expectType<TypeEqual<typeof result.data.json_kind, 'A' | 'B'>>(true)
  expectType<TypeEqual<typeof result.data.json_int, number>>(true)
  expectType<TypeEqual<typeof result.data.json_num_jsonb, number>>(true)
}

// A JSON cast of a `->>` text value keeps a non-string declared type
{
  const result = await client
    .from('items')
    .select(
      'scores_json:data->>scores::json, scores_jsonb:data->>scores::jsonb, meta_jsonb:data->>meta::jsonb, opt_json:data->>opt_scores::json, mixed_jsonb:data->>mixed::jsonb'
    )
    .single()
  if (result.error) throw new Error(result.error.message)
  expectType<TypeEqual<typeof result.data.scores_json, number[]>>(true)
  expectType<TypeEqual<typeof result.data.scores_jsonb, number[]>>(true)
  expectType<TypeEqual<typeof result.data.meta_jsonb, { a: number }>>(true)
  expectType<TypeEqual<typeof result.data.opt_json, number[] | null>>(true)
  // A string member parses to arbitrary JSON
  expectType<TypeEqual<typeof result.data.mixed_jsonb, Json>>(true)
}

// count() drops input casts; min/max/sum/avg keep them
{
  const result = await client
    .from('items')
    .select(
      'flag_count:flag::bool.count(), avg_int:amount.avg()::int, avg_text:amount::int.avg()::text, max_label:label::text.max(), min_date:created_at::date.min(), max_date:created_at::date.max()'
    )
    .single()
  if (result.error) throw new Error(result.error.message)
  expectType<TypeEqual<typeof result.data.max_label, string | null>>(true)
  expectType<TypeEqual<typeof result.data.min_date, string | null>>(true)
  expectType<TypeEqual<typeof result.data.max_date, string | null>>(true)
  expectType<TypeEqual<typeof result.data.flag_count, number>>(true)
  expectType<TypeEqual<typeof result.data.avg_int, number | null>>(true)
  expectType<TypeEqual<typeof result.data.avg_text, string | null>>(true)
}

// Aggregates other than count() are null over no rows (#2928)
{
  const result = await client
    .from('items')
    .select('amount.sum(), avg:amount.avg(), min:amount.min(), max:amount.max(), n:amount.count()')
    .single()
  if (result.error) throw new Error(result.error.message)
  expectType<TypeEqual<typeof result.data.sum, number | null>>(true)
  expectType<TypeEqual<typeof result.data.avg, number | null>>(true)
  expectType<TypeEqual<typeof result.data.min, number | null>>(true)
  expectType<TypeEqual<typeof result.data.max, number | null>>(true)
  expectType<TypeEqual<typeof result.data.n, number>>(true)
}

// A plain cast keeps the column nullability
{
  const result = await client
    .from('items')
    .select('int4:quantity::int4, integer:quantity::integer, text:flag::text')
    .single()
  if (result.error) throw new Error(result.error.message)
  expectType<TypeEqual<typeof result.data.int4, number | null>>(true)
  expectType<TypeEqual<typeof result.data.integer, number | null>>(true)
  expectType<TypeEqual<typeof result.data.text, string>>(true)
}

// A plain cast of a column typed as Json stays non-null: its null member is a JSON null, which
// a NOT NULL column can hold, and `Json | null` is the same type
{
  type LegacyJson = string | number | boolean | null | { [key: string]: LegacyJson } | LegacyJson[]
  const jsonClient = new PostgrestClient<{
    public: {
      Tables: {
        docs: {
          Row: {
            data: Json
            legacy: LegacyJson
            required: NonNullable<Json>
            meta: { a: number } | null
          }
          Insert: {}
          Update: {}
          Relationships: []
        }
      }
      Views: {}
      Functions: {}
      Enums: {}
      CompositeTypes: {}
    }
  }>('http://localhost')
  const result = await jsonClient
    .from('docs')
    .select('data::text, legacy::text, required::text, meta::text')
    .single()
  if (result.error) throw new Error(result.error.message)
  expectType<TypeEqual<typeof result.data.data, string>>(true)
  expectType<TypeEqual<typeof result.data.legacy, string>>(true)
  expectType<TypeEqual<typeof result.data.required, string>>(true)
  // A narrower JSON type keeps its nullability
  expectType<TypeEqual<typeof result.data.meta, string | null>>(true)
}

// Spread fields without a schema keep aggregate and cast types
{
  const schemaless = new PostgrestClient('http://localhost')
  const result = await schemaless
    .from('orders')
    .select(
      'id, ...customers(total:credit::int.sum(), name_max:name::text.max(), n:id.count(), credit_int:credit::int)'
    )
    .single()
  if (result.error) throw new Error(result.error.message)
  expectType<TypeEqual<typeof result.data.total, number | null>>(true)
  expectType<TypeEqual<typeof result.data.name_max, string | null>>(true)
  expectType<TypeEqual<typeof result.data.n, number>>(true)
  expectType<TypeEqual<typeof result.data.credit_int, number>>(true)
}

// Top-level aggregates without a schema
{
  const schemaless = new PostgrestClient('http://localhost')
  const result = await schemaless.from('orders').select('amount.sum(), count()').single()
  if (result.error) throw new Error(result.error.message)
  expectType<TypeEqual<typeof result.data.sum, number | null>>(true)
  expectType<TypeEqual<typeof result.data.count, number>>(true)
}

// An uncast min/max in a schema-less spread stays any
{
  const schemaless = new PostgrestClient('http://localhost')
  const result = await schemaless
    .from('orders')
    .select('id, ...customers(subscription_date.max())')
    .single()
  if (result.error) throw new Error(result.error.message)
  expectType<TypeEqual<typeof result.data.max, any>>(true)
}

// max over an uncast `->>` accessor in a schema-less spread is text
{
  const schemaless = new PostgrestClient('http://localhost')
  const result = await schemaless
    .from('orders')
    .select('id, ...customers(name:data->>name.max())')
    .single()
  if (result.error) throw new Error(result.error.message)
  expectType<TypeEqual<typeof result.data.name, string | null>>(true)
}

// A JSON cast of an unknown value is Json, and a missing key is null
{
  const dynamic = new PostgrestClient<{
    public: {
      Tables: {
        docs: {
          Row: { data: Record<string, unknown>; opt: { count?: number } }
          Insert: {}
          Update: {}
          Relationships: []
        }
      }
      Views: {}
      Functions: {}
      Enums: {}
      CompositeTypes: {}
    }
  }>('http://localhost')
  const result = await dynamic
    .from('docs')
    .select('unknown_jsonb:data->key::jsonb, missing:opt->count::jsonb')
    .single()
  if (result.error) throw new Error(result.error.message)
  expectType<TypeEqual<typeof result.data.unknown_jsonb, Json>>(true)
  expectType<TypeEqual<typeof result.data.missing, number | null>>(true)
}

// Without an explicit cast an optional JSON key keeps its declared type, only an explicit cast maps a
// missing key to null
{
  type DB = {
    public: {
      Tables: {
        t: {
          Row: {
            cfg: {
              size?: string
              n?: number
              deleted_at?: null
              stamp?: `${string}Z`
              duration?: '60 seconds'
            }
          }
          Insert: {}
          Update: {}
          Relationships: []
        }
      }
      Views: {}
      Functions: {}
      Enums: {}
      CompositeTypes: {}
    }
  }
  const optClient = new PostgrestClient<DB>('x')
  const result = await optClient
    .from('t')
    .select(
      'size:cfg->>size, n:cfg->n, n_jsonb:cfg->n::jsonb, deleted:cfg->deleted_at::text, deleted_jsonb:cfg->>deleted_at::jsonb, stamp:cfg->>stamp::timestamptz, duration:cfg->>duration::interval, deleted_arrow_jsonb:cfg->deleted_at::jsonb'
    )
    .single()
  if (result.error) throw new Error(result.error.message)
  expectType<TypeEqual<typeof result.data.size, string>>(true)
  expectType<TypeEqual<typeof result.data.n, number | undefined>>(true)
  expectType<TypeEqual<typeof result.data.n_jsonb, number | null>>(true)
  expectType<TypeEqual<typeof result.data.deleted, string | null>>(true)
  expectType<TypeEqual<typeof result.data.deleted_jsonb, null>>(true)
  expectType<TypeEqual<typeof result.data.stamp, string | null>>(true)
  expectType<TypeEqual<typeof result.data.duration, string | null>>(true)
  expectType<TypeEqual<typeof result.data.deleted_arrow_jsonb, null>>(true)
}
