import { expectType, TypeEqual } from '../types'
import { PostgrestClient } from '../../src/index'
import type { UnstableGetResult } from '../../src/index'
import type { Json } from '../../src/select-query-parser/types'
import type { ParserError } from '../../src/select-query-parser/parser'
import type { SelectQueryError } from '../../src/select-query-parser/utils'
import { Database } from '../types.generated'

// Exact contracts (TypeEqual, so `any` fails too); quirks marked "pinned" stay visible if a refactor changes them.

const REST_URL = 'http://localhost:54321/rest/v1'
const postgrest = new PostgrestClient<Database>(REST_URL)
const schemaless = new PostgrestClient(REST_URL)

type Schema = Database['public']
type Msg<Q extends string> = UnstableGetResult<
  Schema,
  Schema['Tables']['messages']['Row'],
  'messages',
  Schema['Tables']['messages']['Relationships'],
  Q,
  {}
>
type Friends<Q extends string> = UnstableGetResult<
  Schema,
  Schema['Tables']['best_friends']['Row'],
  'best_friends',
  Schema['Tables']['best_friends']['Relationships'],
  Q,
  {}
>

type Tb<N extends keyof Schema['Tables'], Q extends string> = UnstableGetResult<
  Schema,
  Schema['Tables'][N]['Row'],
  N,
  Schema['Tables'][N]['Relationships'],
  Q,
  {}
>
type Vw<N extends keyof Schema['Views'], Q extends string> = UnstableGetResult<
  Schema,
  Schema['Views'][N]['Row'],
  N,
  Schema['Views'][N] extends { Relationships: infer R } ? R : never,
  Q,
  {}
>
type Rpc<Row extends Record<string, unknown>, Q extends string> = UnstableGetResult<
  Schema,
  Row,
  'f',
  null,
  Q,
  {}
>

type JsonDb = {
  public: {
    Tables: {
      docs: {
        Row: {
          id: number
          body: {
            a: { b: number } | null
            opt?: { c: string }
            list: number[]
            kind: 'x' | 'y'
          }
          maybe: { k: { v: string } } | null
          loose: Json
        }
        Insert: {}
        Update: {}
        Relationships: []
      }
    }
    Views: {}
    Functions: {}
  }
}
const jsonClient = new PostgrestClient<JsonDb>(REST_URL)

// UnstableGetResult: fields and many-to-one embeds
{
  type T1 = Msg<'id, message, users(username, status), channels(slug)'>
  expectType<
    TypeEqual<
      T1,
      {
        id: number
        message: string | null
        users: { username: string; status: 'ONLINE' | 'OFFLINE' | null }
        channels: { slug: string | null }
      }
    >
  >(true)
}

// UnstableGetResult: star
{
  type T2 = Msg<'*'>
  expectType<
    TypeEqual<
      T2,
      { id: number; message: string | null; username: string; channel_id: number; data: unknown }
    >
  >(true)
}

// UnstableGetResult: renames and !inner
{
  type T3 = Msg<'id, text:message, users!inner(name:username)'>
  expectType<TypeEqual<T3, { id: number; text: string | null; users: { name: string } }>>(true)
}

// UnstableGetResult: unknown column is a whole-result SelectQueryError
{
  type T4 = Msg<'id, nope'>
  expectType<TypeEqual<T4, { error: true } & "column 'nope' does not exist on 'messages'.">>(true)
}

// UnstableGetResult: unknown relation is a per-key SelectQueryError
{
  type T5 = Msg<'id, nope(id)'>
  expectType<
    TypeEqual<
      T5,
      {
        id: number
        nope: SelectQueryError<'could not find the relation between messages and nope'>
      }
    >
  >(true)
}

// UnstableGetResult: an empty select is `*`, as in PostgREST
{
  type T6 = Msg<''>
  expectType<TypeEqual<T6, Msg<'*'>>>(true)
}

// UnstableGetResult: parser error with trailing comma
{
  type T7 = Msg<'id,'>
  expectType<TypeEqual<T7, { error: true } & 'Empty string'>>(true)
}

// UnstableGetResult: unterminated embed
{
  type T8 = Msg<'users('>
  expectType<TypeEqual<T8, { error: true } & 'Empty string'>>(true)
}

// UnstableGetResult: unexpected input
{
  type T9 = Msg<'id message'>
  expectType<TypeEqual<T9, { error: true } & 'Unexpected input: message'>>(true)
}

// UnstableGetResult: generic string
{
  type T10 = Msg<string>
  expectType<TypeEqual<T10, { error: true } & 'Received a generic string'>>(true)
}

// UnstableGetResult: cast of a column, with and without a known type
{
  type T11 = Msg<'id, a:message::int4, b:message::mycustom'>
  expectType<TypeEqual<T11, { id: number; a: number | null; b: unknown }>>(true)
}

// UnstableGetResult: union query strings are not distributed (pinned)
{
  type T12 = Msg<'id' | 'id, message'>
  expectType<
    TypeEqual<T12, { error: true } & ('Unexpected input: ' | 'Unexpected input: , message')>
  >(true)
}

// Ambiguity unhinted: more than one FK from best_friends to users
{
  type T13 = Friends<'id, users(*)'>
  expectType<
    TypeEqual<
      T13,
      {
        id: number
        users: SelectQueryError<"Could not embed because more than one relationship was found for 'users' and 'best_friends' you need to hint the column with users!<columnName> ?">
      }
    >
  >(true)
}

// Ambiguity hinted by column
{
  type T14 = Friends<'id, users!first_user(username)'>
  expectType<TypeEqual<T14, { id: number; users: { username: string } }>>(true)
}

// Ambiguity hinted by constraint name, nullable FK column is a nullable embed
{
  type T15 =
    Friends<'id, a:users!best_friends_second_user_fkey(username), b:users!third_wheel(username)'>
  expectType<
    TypeEqual<T15, { id: number; a: { username: string }; b: { username: string } | null }>
  >(true)
}

// Ambiguity hinted with !inner
{
  type T16 = Friends<'id, users!first_user!inner(username)'>
  expectType<TypeEqual<T16, { id: number; users: { username: string } }>>(true)
}

// Ambiguity unhinted from the referenced side
{
  const q = await postgrest.from('users').select('username, best_friends(id)')
  type T17 = Awaited<typeof q>['data']
  expectType<
    TypeEqual<
      T17,
      | {
          username: string
          best_friends: SelectQueryError<"Could not embed because more than one relationship was found for 'best_friends' and 'users' you need to hint the column with best_friends!<columnName> ?">
        }[]
      | null
    >
  >(true)
}

// Public result: fields and embeds
{
  const q = await postgrest
    .from('messages')
    .select('id, message, users(username, status), channels(slug)')
  type T18 = Awaited<typeof q>['data']
  expectType<
    TypeEqual<
      T18,
      | {
          id: number
          message: string | null
          users: { username: string; status: 'ONLINE' | 'OFFLINE' | null }
          channels: { slug: string | null }
        }[]
      | null
    >
  >(true)
}

// Public result: unhinted ambiguity
{
  const q = await postgrest.from('best_friends').select('id, users(*)')
  type T19 = Awaited<typeof q>['data']
  expectType<
    TypeEqual<
      T19,
      | {
          id: number
          users: SelectQueryError<"Could not embed because more than one relationship was found for 'users' and 'best_friends' you need to hint the column with users!<columnName> ?">
        }[]
      | null
    >
  >(true)
}

// Public result: hinted ambiguity
{
  const q = await postgrest.from('best_friends').select('id, users!first_user(username)')
  type T20 = Awaited<typeof q>['data']
  expectType<TypeEqual<T20, { id: number; users: { username: string } }[] | null>>(true)
}

// Public result: unknown column
{
  const q = await postgrest.from('messages').select('id, nope')
  type T21 = Awaited<typeof q>['data']
  expectType<
    TypeEqual<T21, SelectQueryError<"column 'nope' does not exist on 'messages'.">[] | null>
  >(true)
}

// Public result: parser error
{
  const q = await postgrest.from('messages').select('id,')
  type T22 = Awaited<typeof q>['data']
  expectType<TypeEqual<T22, ParserError<'Empty string'>[] | null>>(true)
}

// Public result: union query string is a ParserError (pinned)
{
  const q = await postgrest.from('messages').select(Math.random() > 0.5 ? 'id' : 'id, message')
  type T23 = Awaited<typeof q>['data']
  expectType<
    TypeEqual<T23, ParserError<'Unexpected input: ' | 'Unexpected input: , message'>[] | null>
  >(true)
}

// Public result: widened query string
{
  const q = await postgrest.from('messages').select('id' as string)
  type T24 = Awaited<typeof q>['data']
  expectType<TypeEqual<T24, ParserError<'Received a generic string'>[] | null>>(true)
}

// Public result: .single() and .maybeSingle()
{
  const q = await postgrest.from('messages').select('id, message').single()
  type T25 = Awaited<typeof q>['data']
  expectType<TypeEqual<T25, { id: number; message: string | null } | null>>(true)
}

// Public result: .maybeSingle()
{
  const q = await postgrest.from('messages').select('id, message').maybeSingle()
  type T26 = Awaited<typeof q>['data']
  expectType<TypeEqual<T26, { id: number; message: string | null } | null>>(true)
}

// rpc().select() on a setof function
{
  const q = await postgrest
    .rpc('get_messages_by_username', { search_username: 'x' })
    .select('id, message')
  type T27 = Awaited<typeof q>['data']
  expectType<TypeEqual<T27, { id: number; message: string | null }[] | null>>(true)
}

// rpc().select().single()
{
  const q = await postgrest
    .rpc('get_messages_by_username', { search_username: 'x' })
    .select('id, message')
    .single()
  type T28 = Awaited<typeof q>['data']
  expectType<TypeEqual<T28, { id: number; message: string | null } | null>>(true)
}

// rpc().select() with an embed
{
  const q = await postgrest
    .rpc('get_messages_by_username', { search_username: 'x' })
    .select('id, users(username)')
  type T29 = Awaited<typeof q>['data']
  expectType<TypeEqual<T29, { id: number; users: { username: string } }[] | null>>(true)
}

// Returning .insert().select()
{
  const q = await postgrest
    .from('messages')
    .insert({ channel_id: 1, username: 'x' })
    .select('id, message')
  type T30 = Awaited<typeof q>['data']
  expectType<TypeEqual<T30, { id: number; message: string | null }[] | null>>(true)
}

// Returning .insert().select().single()
{
  const q = await postgrest
    .from('messages')
    .insert({ channel_id: 1, username: 'x' })
    .select('id, message')
    .single()
  type T31 = Awaited<typeof q>['data']
  expectType<TypeEqual<T31, { id: number; message: string | null } | null>>(true)
}

// Returning .update().select() with an embed
{
  const q = await postgrest
    .from('messages')
    .update({ message: 'y' })
    .eq('id', 1)
    .select('id, users(username)')
  type T32 = Awaited<typeof q>['data']
  expectType<TypeEqual<T32, { id: number; users: { username: string } }[] | null>>(true)
}

// Returning .delete().select()
{
  const q = await postgrest.from('messages').delete().eq('id', 1).select('id')
  type T33 = Awaited<typeof q>['data']
  expectType<TypeEqual<T33, { id: number }[] | null>>(true)
}

// Schema-less client: fields, embeds and renames
{
  const q = await schemaless.from('t').select('a, b(c), d:e')
  type T34 = Awaited<typeof q>['data']
  expectType<TypeEqual<T34, { a: any; b: { c: any }[]; d: any }[] | null>>(true)
}

// Schema-less client: rpc().select()
{
  const q = await schemaless.rpc('f').select('a, b(c)')
  type T35 = Awaited<typeof q>['data']
  expectType<TypeEqual<T35, { a: any; b: { c: any }[] } | { a: any; b: { c: any }[] }[] | null>>(
    true
  )
}

// Schema-less client: star
{
  const q = await schemaless.from('t').select()
  type T36 = Awaited<typeof q>['data']
  expectType<TypeEqual<T36, any[] | null>>(true)
}

// JSON path: nullable segments; an absent optional segment is null
{
  const q = await jsonClient
    .from('docs')
    .select(
      'a:body->a->b, o:body->opt->c, m:maybe->k->v, l:body->list, k:body->kind, t:body->>kind'
    )
  type T37 = Awaited<typeof q>['data']
  expectType<
    TypeEqual<
      T37,
      | {
          a: number | null
          o: string | null
          m: string | null
          l: number[]
          k: 'x' | 'y'
          t: 'x' | 'y'
        }[]
      | null
    >
  >(true)
}

// JSON path: unknown key on a typed object
{
  const q = await jsonClient.from('docs').select('x:body->nope')
  type T38 = Awaited<typeof q>['data']
  expectType<TypeEqual<T38, { x: Json }[] | null>>(true)
}

// JSON path: untyped Json column
{
  const q = await jsonClient.from('docs').select('x:loose->a->b, y:loose->>a')
  type T39 = Awaited<typeof q>['data']
  expectType<TypeEqual<T39, { x: Json; y: string }[] | null>>(true)
}

// JSON path with casts
{
  const q = await jsonClient
    .from('docs')
    .select(
      'n:body->list->>0::int4, k:body->kind::text, c:body->kind::mycustom, a:body->a->b::numeric'
    )
  type T40 = Awaited<typeof q>['data']
  // an array index can be out of bounds
  expectType<
    TypeEqual<T40, { n: number | null; k: string; c: 'x' | 'y'; a: number | null }[] | null>
  >(true)
}

// Duplicate embeds: two hints to the same table collapse the whole level into one error
{
  type Dup = {
    users: SelectQueryError<'table "best_friends" specified more than once use hinting for desambiguation'>
  }
  expectType<
    TypeEqual<Tb<'best_friends', 'users!first_user(username), users!second_user(username)'>, Dup>
  >(true)
  // the sibling field is dropped too (pinned)
  expectType<
    TypeEqual<
      Tb<'best_friends', 'id, users!first_user(username), users!second_user(username)'>,
      Dup
    >
  >(true)
  // spreads count as duplicates
  expectType<
    TypeEqual<
      Tb<'best_friends', 'id, ...users!first_user(username), ...users!second_user(username)'>,
      Dup
    >
  >(true)
  expectType<
    TypeEqual<
      Tb<'best_friends', 'id, users!first_user(username), ...users!second_user(username)'>,
      Dup
    >
  >(true)
  // nested: only the child embed is replaced, the parent keeps its other fields
  expectType<
    TypeEqual<
      Tb<
        'users',
        'username, bf:best_friends!first_user(id, users!first_user(username), users!second_user(username))'
      >,
      { username: string; bf: Dup[] }
    >
  >(true)
  // the same hint twice is deduplicated, not an error (pinned)
  expectType<
    TypeEqual<
      Tb<'best_friends', 'users!first_user(*), users!first_user(*)'>,
      {
        users: {
          username: string
          data: unknown
          status: 'ONLINE' | 'OFFLINE' | null
          age_range: unknown
          catchphrase: unknown
        }
      }
    >
  >(true)
}

// Relationship lookup: one-to-many, many-to-one and one-to-one
{
  expectType<
    TypeEqual<Tb<'channels', 'id, messages(id)'>, { id: number; messages: { id: number }[] }>
  >(true)
  expectType<
    TypeEqual<
      Tb<'messages', 'id, channels(slug)'>,
      { id: number; channels: { slug: string | null } }
    >
  >(true)
  // nullable FK column: nullable embed, and !inner makes it non-null
  expectType<
    TypeEqual<
      Tb<'best_friends', 'id, users!third_wheel(username)'>,
      { id: number; users: { username: string } | null }
    >
  >(true)
  expectType<
    TypeEqual<
      Tb<'best_friends', 'id, users!third_wheel!inner(username)'>,
      { id: number; users: { username: string } }
    >
  >(true)
  // one-to-one: nullable from the referenced side, non-null from the FK side
  expectType<
    TypeEqual<
      Tb<'channels', 'id, channel_details(details)'>,
      { id: number; channel_details: { details: string | null } | null }
    >
  >(true)
  expectType<
    TypeEqual<
      Tb<'channel_details', 'id, channels(slug)'>,
      { id: number; channels: { slug: string | null } }
    >
  >(true)
}

// Relationship lookup: many-to-many through a join table, both directions
{
  expectType<
    TypeEqual<
      Tb<'products', 'id, categories(id, name)'>,
      { id: number; categories: { id: number; name: string }[] }
    >
  >(true)
  expectType<
    TypeEqual<Tb<'categories', 'id, products(id)'>, { id: number; products: { id: number }[] }>
  >(true)
}

// Relationship lookup: self references are always arrays, even through the FK column (pinned)
{
  expectType<
    TypeEqual<
      Tb<'collections', 'id, parent:collections!parent_id(id)'>,
      { id: number; parent: { id: number }[] }
    >
  >(true)
  expectType<
    TypeEqual<
      Tb<'collections', 'id, collections(id)'>,
      { id: number; collections: { id: number }[] }
    >
  >(true)
  // two FKs to itself: hinted by column or by constraint name resolves, unhinted is ambiguous
  expectType<
    TypeEqual<
      Tb<'lab', 'id, m:lab!main(id), p:lab!parent(id)'>,
      { id: number; m: { id: number }[]; p: { id: number }[] }
    >
  >(true)
  expectType<
    TypeEqual<
      Tb<'lab', 'id, m:lab!lab_main_fkey(id), p:lab!lab_parent_fkey(id)'>,
      // PostgREST rejects a constraint-name hint on a self-referencing embed (PGRST200)
      {
        id: number
        m: SelectQueryError<"Could not find a relationship between 'lab' and 'lab' using the hint 'lab_main_fkey': use a column name hint for a self-referencing embed">
        p: SelectQueryError<"Could not find a relationship between 'lab' and 'lab' using the hint 'lab_parent_fkey': use a column name hint for a self-referencing embed">
      }
    >
  >(true)
  expectType<
    TypeEqual<
      Tb<'lab', 'id, lab(id)'>,
      {
        id: number
        lab: SelectQueryError<"Could not embed because more than one relationship was found for 'lab' and 'lab' you need to hint the column with lab!<columnName> ?">
      }
    >
  >(true)
}

// Relationship lookup: views, and hints by constraint name, column name or FK column embed
{
  expectType<
    TypeEqual<
      Vw<'recent_messages', 'id, channels(slug), users(username)'>,
      { id: number; channels: { slug: string | null }; users: { username: string } }
    >
  >(true)
  expectType<
    TypeEqual<
      Tb<'users', 'username, recent_messages(id)'>,
      { username: string; recent_messages: { id: number }[] }
    >
  >(true)
  expectType<
    TypeEqual<
      Tb<'messages', 'id, users!messages_username_fkey(username)'>,
      { id: number; users: { username: string } }
    >
  >(true)
  expectType<
    TypeEqual<
      Tb<'messages', 'id, users!username(username)'>,
      { id: number; users: { username: string } }
    >
  >(true)
  expectType<
    TypeEqual<
      Tb<'messages', 'id, channel_id(slug)'>,
      { id: number; channel_id: { slug: string | null } }
    >
  >(true)
  expectType<
    TypeEqual<
      Tb<'messages', 'id, users!nope(username)'>,
      {
        id: number
        users: SelectQueryError<'could not find the relation between messages and users'>
      }
    >
  >(true)
}

// rpc() without SetofOptions resolves the select against the returned row only
{
  type Row = { a: number; b: string | null }
  expectType<TypeEqual<Rpc<Row, 'a, b'>, { a: number; b: string | null }>>(true)
  expectType<TypeEqual<Rpc<Row, '*'>, Row>>(true)
  expectType<
    TypeEqual<
      Rpc<Row, 'a, x:b, c:b::text, n:a.sum()'>,
      { a: number; x: string | null; c: string | null; n: number | null }
    >
  >(true)
  expectType<
    TypeEqual<Rpc<Row, 'a, nope'>, { error: true } & "column 'nope' does not exist on 'f'.">
  >(true)
  // embeds need SetofOptions on this path; the error says so
  expectType<
    TypeEqual<
      Rpc<Row, 'a, c(d)'>,
      SelectQueryError<"'f' has no SetofOptions naming the relation it returns, so embeds cannot be resolved: regenerate the database types">
    >
  >(true)
}

// `*` and computed fields: `*` leaves them out, naming one selects it
{
  expectType<
    TypeEqual<
      Tb<'messages', '*'>,
      { id: number; username: string; data: unknown; channel_id: number; message: string | null }
    >
  >(true)
  expectType<
    TypeEqual<Tb<'messages', 'id, blurb_message'>, { id: number; blurb_message: string | null }>
  >(true)
  expectType<
    TypeEqual<
      Tb<'channels', '*, get_messages(id)'>,
      { id: number; data: unknown; slug: string | null; get_messages: { id: number }[] }
    >
  >(true)
  expectType<
    TypeEqual<
      Tb<'channels', 'slug, msgs:get_messages(id)'>,
      { slug: string | null; msgs: { id: number }[] }
    >
  >(true)
  expectType<
    TypeEqual<
      Tb<'users_audit', '*'>,
      { id: number; created_at: string | null; previous_value: number | null }
    >
  >(true)
  // `*` mixed with named columns keeps one copy of each
  expectType<
    TypeEqual<
      Tb<'messages', 'id, *'>,
      { id: number; username: string; data: unknown; channel_id: number; message: string | null }
    >
  >(true)
}

// Top-level aggregates
{
  expectType<TypeEqual<Tb<'messages', 'count()'>, { count: number }>>(true)
  expectType<TypeEqual<Tb<'messages', 'id, count()'>, { id: number; count: number }>>(true)
  expectType<TypeEqual<Tb<'messages', 'n:count(), id.max()'>, { n: number; max: number | null }>>(
    true
  )
  expectType<
    TypeEqual<
      Tb<'messages', 'channel_id, count(), id.sum()'>,
      { channel_id: number; count: number; sum: number | null }
    >
  >(true)
}

// Whitespace variants
{
  expectType<
    TypeEqual<Tb<'messages', '  id  ,  message  '>, { id: number; message: string | null }>
  >(true)
  expectType<
    TypeEqual<
      Tb<'messages', 'id,\n message,\tusers (\n username ,status )'>,
      {
        id: number
        message: string | null
        users: { username: string; status: 'ONLINE' | 'OFFLINE' | null }
      }
    >
  >(true)
  expectType<
    TypeEqual<
      Tb<'messages', ' text : message , users!inner(name: username) '>,
      { text: string | null; users: { name: string } }
    >
  >(true)
  expectType<
    TypeEqual<
      Tb<'messages', ' * '>,
      { id: number; username: string; data: unknown; channel_id: number; message: string | null }
    >
  >(true)
  // whitespace around `!` is allowed, as in PostgREST
  expectType<
    TypeEqual<
      Tb<'messages', 'id , users ! inner ( username )'>,
      Tb<'messages', 'id,users!inner(username)'>
    >
  >(true)
}

// In this fixture a column embed matching a foreign key on several tables takes the first declared
// one, also after an FK-name embed matched a later table (pinned). Table types shared with other
// schemas can change which table comes first (see relationship-order-contract.test-d.ts).
{
  type Spoke<Name extends string, Extra> = {
    Row: { id: number; hub_id: number } & Extra
    Insert: { id: number; hub_id: number }
    Update: { id?: number; hub_id?: number }
    Relationships: [
      {
        foreignKeyName: `${Name}_hub_fkey`
        columns: ['hub_id']
        isOneToOne: false
        referencedRelation: 'fan_hub'
        referencedColumns: ['id']
      },
    ]
  }
  type HubSchema = {
    Tables: {
      fan_hub: {
        Row: { id: number }
        Insert: { id: number }
        Update: { id?: number }
        Relationships: []
      }
      fan_spoke_a: Spoke<'fan_spoke_a', { a: string }>
      fan_spoke_b: Spoke<'fan_spoke_b', { b: number }>
      fan_spoke_c: Spoke<'fan_spoke_c', { c: boolean }>
    }
    Views: {}
    Functions: {}
  }
  type Hub<Q extends string> = UnstableGetResult<HubSchema, { id: number }, 'fan_hub', [], Q, {}>
  expectType<
    TypeEqual<
      Hub<'fan_spoke_c_hub_fkey(id), hub_id(a)'>,
      { fan_spoke_c_hub_fkey: { id: number }[]; hub_id: { a: string }[] }
    >
  >(true)
  expectType<TypeEqual<Hub<'hub_id(a)'>, { hub_id: { a: string }[] }>>(true)
}

// A widened copy of a foreign key (`columns: string[]`) next to the exact one: the column embed
// resolves to wide_b, not wide_a (pinned)
{
  type FK<N extends string> = {
    foreignKeyName: N
    columns: ['hub_id']
    referencedRelation: 'hub'
    referencedColumns: ['id']
    isOneToOne: false
  }
  type Table<R, F extends unknown[] = []> = { Row: R; Insert: {}; Update: {}; Relationships: F }
  type Wide = Omit<FK<'wide_a_fk'>, 'columns'> & { columns: string[] }
  type WideSchema = {
    Tables: {
      hub: Table<{ id: number }>
      wide_a: Table<{ id: string }, [FK<'wide_a_fk'>, Wide]>
      wide_b: Table<{ id: number }, [FK<'wide_b_fk'>]>
    }
    Views: {}
    Functions: {}
  }
  type T = UnstableGetResult<WideSchema, { id: number }, 'hub', [], 'hub_id(id)', {}>
  expectType<TypeEqual<T, { hub_id: { id: number }[] }>>(true)
}

// The same embed twice: the result intersects two separately built arrays (pinned)
{
  type PostsSchema = {
    Tables: {
      hub: { Row: { id: number }; Insert: {}; Update: {}; Relationships: [] }
      posts: {
        Row: { id: number }
        Insert: {}
        Update: {}
        Relationships: [
          {
            foreignKeyName: 'posts_fk'
            columns: ['hub_id']
            referencedRelation: 'hub'
            referencedColumns: ['id']
            isOneToOne: false
          },
        ]
      }
    }
    Views: {}
    Functions: {}
  }
  type Hub<Q extends string> = UnstableGetResult<PostsSchema, { id: number }, 'hub', [], Q, {}>
  expectType<TypeEqual<Hub<'id, posts(id), posts(id)'>, { id: number; posts: { id: number }[] }>>(
    true
  )

  // A union query with a failing arm returns the raw parse result; the alias node keeps its
  // Omit & intersection form (pinned)
  expectType<
    TypeEqual<
      Hub<'n:count()' | 'id::'>,
      | [
          Omit<{ type: 'field'; name: 'count'; aggregateFunction: 'count' }, 'alias'> & {
            alias: 'n'
          },
          '',
        ]
      | ParserError<'Invalid type for `::` operator at ``'>
    >
  >(true)
}
