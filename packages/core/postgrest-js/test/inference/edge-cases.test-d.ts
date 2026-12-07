import { expectType, TypeEqual } from '../types'
import { ParseQuery, ParserError } from '../../src/select-query-parser/parser'
import { postgrest, REST_URL } from './client'
import { PostgrestClient } from '../../src/index'
import { Database } from '../types.generated'
import { JsonPathToType } from '../../src/select-query-parser/utils'
import type { StripNulls } from '../../src/types/types'
import type { SelectQueryError } from '../../src/select-query-parser/utils'

type Data<Q> = Q extends PromiseLike<{ data: infer D }> ? D : never

// PostgREST emits columns before embeds, so the embed wins a key collision in either order.
{
  const a = postgrest.from('messages').select('id:users(username),id')
  const b = postgrest.from('messages').select('id,id:users(username)')
  expectType<TypeEqual<Data<typeof a>, { id: { username: string } }[] | null>>(true)
  expectType<TypeEqual<Data<typeof b>, { id: { username: string } }[] | null>>(true)
  // `*` keeps every column when a named column repeats one of them
  const c = postgrest.from('channels').select('id,*')
  const d = postgrest.from('channels').select('*')
  expectType<TypeEqual<Data<typeof c>, Data<typeof d>>>(true)
}

// head: true types data as null, including an explicit Query type argument and single().
{
  const a = postgrest.from('users').select('username', { head: true, count: 'exact' })
  const b = postgrest.from('users').select<'username'>('username', { head: true })
  const c = postgrest.from('users').select('username', { head: true }).single()
  const d = postgrest.from('users').select('username')
  expectType<TypeEqual<Data<typeof a>, null>>(true)
  expectType<TypeEqual<Data<typeof b>, { username: string }[] | null>>(true)
  expectType<TypeEqual<Data<typeof c>, null>>(true)
  expectType<TypeEqual<Data<typeof d>, { username: string }[] | null>>(true)
}

// stripNulls() keeps the builder, so filters chain after it.
{
  const a = postgrest
    .from('users')
    .select('username, data')
    .stripNulls()
    .eq('username', 'x')
    .single()
  expectType<TypeEqual<Data<typeof a>, { username: string; data?: unknown } | null>>(true)
}

// PostgREST rejects a negative JSON index inside an embed (PGRST100); the top level accepts it.
{
  type Embedded = ParseQuery<'users(data->-1)'>
  expectType<Embedded extends ParserError<string> ? true : false>(true)
  type Top = ParseQuery<'data->-1'>
  expectType<Top extends ParserError<string> ? true : false>(false)
}

// A tuple index within bounds keeps its element type; an array index can be out of bounds.
{
  type Payload = { pair: [number, string]; list: string[] }
  expectType<TypeEqual<JsonPathToType<Payload, 'pair.0', true>, number>>(true)
  expectType<TypeEqual<JsonPathToType<Payload, 'list.0', true>, string | null>>(true)
  // filter values keep the declared element type
  expectType<TypeEqual<JsonPathToType<Payload, 'pair.1'>, string>>(true)
}

// Older generated types omit `isSetofReturn`: only `false` marks a single composite row.
{
  type Fns = Database['public']['Functions']
  type Fn = Fns['function_returning_set_of_rows']
  type OldDb = Omit<Database, 'public'> & {
    public: Omit<Database['public'], 'Functions'> & {
      Functions: Omit<Fns, 'function_returning_set_of_rows'> & {
        function_returning_set_of_rows: Omit<Fn, 'SetofOptions'> & {
          SetofOptions: Omit<Fn['SetofOptions'], 'isSetofReturn'>
        }
      }
    }
  }
  const old = new PostgrestClient<OldDb>(REST_URL)
  const q = old.rpc('function_returning_set_of_rows')
  const current = postgrest.rpc('function_returning_set_of_rows')
  expectType<TypeEqual<Data<typeof q>, Data<typeof current>>>(true)
}

// `Views: Record<string, never>` names no view, so to-one embeds keep their nullability.
{
  type NoViews = Omit<Database, 'public'> & {
    public: Omit<Database['public'], 'Views'> & { Views: Record<string, never> }
  }
  const client = new PostgrestClient<NoViews>(REST_URL)
  const q = client.from('messages').select('id, users(username)')
  const current = postgrest.from('messages').select('id, users(username)')
  expectType<TypeEqual<Data<typeof q>, Data<typeof current>>>(true)
}

// A cast repeating an `any` column replaces it (mutual assignability would keep `any`).
{
  const client = new PostgrestClient<any>(REST_URL)
  const q = client.from('t').select('a::text, a')
  expectType<TypeEqual<Data<typeof q>, { a: any }[] | null>>(true)
}

// The RPC select path applies last-wins too.
{
  const q = postgrest.rpc('get_messages', { user_row: null as never }).select('id::text, id')
  type Row = Data<typeof q> extends (infer R)[] | null ? R : never
  expectType<TypeEqual<Row['id'], number>>(true)
}

// stripNulls() keeps column validation on chained filters.
{
  // @ts-expect-error Argument of type '"nope"' is not assignable
  postgrest.from('users').select('username').stripNulls().eq('nope', 'x')
}

{
  // A `head` that may be true keeps null through single() and maybeSingle().
  const head = Math.random() > 0.5
  const s = postgrest.from('users').select('username', { head }).single()
  const m = postgrest.from('users').select('username', { head }).maybeSingle()
  expectType<TypeEqual<Data<typeof s>, { username: string } | null>>(true)
  expectType<TypeEqual<Data<typeof m>, { username: string } | null>>(true)
  // single() keeps a scalar result's null (only a composite row's null is an error)
  const v = postgrest.rpc('void_func').single()
  expectType<null extends Data<typeof v> ? true : false>(true)
}
{
  // A spread wins a collision with a column, including `...rel(*)`.
  const a = postgrest.from('messages').select('...users(username),username:id')
  const b = postgrest.from('messages').select('...users(*),username:id')
  type A = Data<typeof a> extends (infer R)[] | null ? R : never
  type B = Data<typeof b> extends (infer R)[] | null ? R : never
  expectType<TypeEqual<A['username'], string>>(true)
  expectType<TypeEqual<B['username'], string>>(true)
}
{
  // Untyped client: the embed wins over a same-named column.
  const client = new PostgrestClient<any>(REST_URL)
  const q = client.from('t').select('thing:users(id),thing:id::text')
  type R = Data<typeof q> extends (infer X)[] | null ? X : never
  expectType<TypeEqual<R, { thing: { id: any }[] }>>(true)
  // A partial override on an untyped row keeps the other fields readable
  const o = client.from('t').select('a, b').overrideTypes<{ a: string }[]>()
  type O = Data<typeof o> extends (infer X)[] | null ? X : never
  expectType<'b' extends keyof O ? true : false>(true)
}
{
  // Inside an embed a negative index is accepted unless it ends the embed, and is named after
  // the last key, as PostgREST 16.5 returns `users(data->-1, username)`.
  type P = ParseQuery<'users(data->-1, username)'>
  expectType<P extends ParserError<string> ? true : false>(false)
  type Alias = P extends [{ children: [infer C, ...unknown[]] }]
    ? C extends { alias: infer A }
      ? A
      : never
    : never
  expectType<TypeEqual<Alias, 'data'>>(true)
  type Q = ParseQuery<'users(data->"-1")'>
  expectType<Q extends ParserError<string> ? true : false>(false)
}
{
  // stripNulls keeps tuples positional.
  type T = StripNulls<{ pair: [number, string | null] }>
  expectType<TypeEqual<T, { pair: [number, string | null] }>>(true)
}

{
  // An empty options object is not a HEAD request.
  const q = postgrest.from('users').select('username', {})
  expectType<TypeEqual<Data<typeof q>, { username: string }[] | null>>(true)
  // `...rel(*)` wins only the colliding key; other columns of the level stay.
  const s = postgrest.from('messages').select('id, ...users(*), username:id')
  type S = Data<typeof s> extends (infer R)[] | null ? R : never
  expectType<'id' extends keyof S ? true : false>(true)
  expectType<TypeEqual<S['username'], string>>(true)
  // overrideTypes of a primitive array on an untyped client replaces it
  const client = new PostgrestClient<any>(REST_URL)
  const o = client.rpc('f').overrideTypes<string[]>()
  // (the untyped rpc result also keeps the array-mismatch hint)
  expectType<TypeEqual<Extract<Data<typeof o>, unknown[]>, string[]>>(true)
  // StripNulls leaves an index-signature type (the generated Json) as declared
  type J = { [key: string]: J | string | null }
  expectType<TypeEqual<StripNulls<{ j: J; n: string | null }>, { j: J; n?: string }>>(true)
}

{
  // Repeated collisions stay cheap: each node only drops its own taken keys.
  const q = postgrest
    .from('messages')
    .select(
      'a0:id::text,a0:id,a1:id::text,a1:id,a2:id::text,a2:id,a3:id::text,a3:id,a4:id::text,a4:id,a5:id::text,a5:id,a6:id::text,a6:id,a7:id::text,a7:id,a8:id::text,a8:id,a9:id::text,a9:id,a10:id::text,a10:id,a11:id::text,a11:id'
    )
  type R = Data<typeof q> extends (infer X)[] | null ? X : never
  expectType<TypeEqual<R['a11'], number>>(true)
  // A spread only owns the keys it returns; nested spreads count too.
  const s = postgrest.from('messages').select('id::text,id,...users(*)')
  type S = Data<typeof s> extends (infer X)[] | null ? X : never
  expectType<TypeEqual<S['id'], number>>(true)
  const n = postgrest.from('messages').select('...channels(...channel_details(id)),id::text')
  type N = Data<typeof n> extends (infer X)[] | null ? X : never
  expectType<string extends N['id'] ? true : false>(false)
}
{
  // Options unions are judged per branch; an optional `head` may be either.
  const opts =
    Math.random() > 0.5 ? ({ head: true, count: 'exact' } as const) : ({ count: 'exact' } as const)
  const a = postgrest.from('users').select('username', opts)
  expectType<TypeEqual<Data<typeof a>, { username: string }[] | null>>(true)
  const maybe: { head?: true } = {}
  const b = postgrest.from('users').select('username', maybe)
  expectType<TypeEqual<Data<typeof b>, { username: string }[] | null>>(true)
  // A boolean head with overrideTypes keeps the override without a shape error
  const head = Math.random() > 0.5
  const c = postgrest
    .from('users')
    .select('username', { head })
    .overrideTypes<{ username: 'x' }[]>()
  expectType<TypeEqual<Extract<Data<typeof c>, unknown[]>, { username: 'x' }[]>>(true)
}
{
  // Embed index naming: before a comma like at the top level, at the end of the embed the key "0".
  type A =
    ParseQuery<'users(data->0, username)'> extends [{ children: [infer C, ...unknown[]] }]
      ? C extends { alias: infer X }
        ? X
        : never
      : never
  type B =
    ParseQuery<'users(username, data->0)'> extends [{ children: [unknown, infer C] }]
      ? C extends { alias: infer X }
        ? X
        : never
      : never
  expectType<TypeEqual<A, 'data'>>(true)
  expectType<TypeEqual<B, '0'>>(true)
}
{
  // StripNulls keeps query errors, dates, and the index signature of a type with explicit keys.
  type E = StripNulls<{ e: SelectQueryError<'x'>; d: Date | null }>
  expectType<TypeEqual<E, { e: SelectQueryError<'x'>; d?: Date }>>(true)
  type P = StripNulls<{ [k: string]: unknown; preferredName: string | null }>
  expectType<P extends { preferredName?: string } ? true : false>(true)
  expectType<{ preferredName: undefined } extends P ? true : false>(true)
}

{
  // Filter values on a plain array index accept any value the cast accepts.
  type Payload = { values: number[]; pair: [number, string] }
  expectType<TypeEqual<JsonPathToType<Payload, 'values.0'>, never>>(true)
  // A quoted numeric key and an index that ends an embed are object keys, not tuple positions.
  type Quoted = ParseQuery<'data->"0"'> extends [{ jsonPath: infer P }] ? P : never
  expectType<TypeEqual<Quoted, '"0"'>>(true)
  expectType<TypeEqual<JsonPathToType<Payload, 'pair."0"', true>, never>>(true)
  type Terminal =
    ParseQuery<'users(data->0)'> extends [{ children: [{ jsonPath: infer P }] }] ? P : never
  expectType<TypeEqual<Terminal, '"0"'>>(true)
  type Inner =
    ParseQuery<'users(data->0, id)'> extends [{ children: [{ jsonPath: infer P }, ...unknown[]] }]
      ? P
      : never
  expectType<TypeEqual<Inner, '0'>>(true)
}
{
  // An override on a nullable single result reports only the shape mismatch.
  const q = postgrest
    .from('users')
    .select('username')
    .maybeSingle()
    .overrideTypes<{ username: 'x' }[]>()
  type D = Data<typeof q>
  expectType<NonNullable<D> extends { Error: string } ? true : false>(true)
}
