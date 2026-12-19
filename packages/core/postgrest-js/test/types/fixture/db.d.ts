// Hand-written stand-in for what the mapper would emit, modelled on the postgrest-js test schema.
import type { PgrstJson, PgrstJsonNull, PgrstJsonText } from '../../../src/index'

export type Json = string | number | boolean | null | { [k: string]: Json | undefined } | Json[]
// what `const` inference makes of a literal argument: readonly arrays and objects
export type JsonIn =
  | string
  | number
  | boolean
  | null
  | { readonly [k: string]: JsonIn | undefined }
  | readonly JsonIn[]
// what the mapper wraps a planned row (and the objects an embed nests) in: its members read back as written
type PgrstObject<R> = [R] extends [unknown]
  ? { [K in keyof R as K extends string ? `${K}` : K]: R[K] }
  : never
type Status = 'ONLINE' | 'OFFLINE'
// a composite type: `address` columns return an object even when every attribute is NULL
export type Address = { street: string | null; city: string | null }
// a column the mapper shapes (JSON Schema): the paths of the select entries below read it
type Settings = {
  theme: 'light' | 'dark'
  value: string | null
  size?: number
  list: { x: string }[]
  '0': { x: string } | null
}
type SettingsColumn = Settings | null
// what the CHECK of `users.data` says of the column, as the mapper prints it
type UserData = { theme: 'light' | 'dark' }
type Ident<K extends string> = { [P in K]: P }
// FactColumns: columns whose returned value is the stored value (no jsonb, no composite, no representation)
type UserFacts = 'username' | 'status' | 'age_range' | 'catchphrase'
type ChannelFacts = 'id' | 'slug'
type MessageFacts = 'id' | 'message' | 'username' | 'channel_id'

type UserRow = {
  username: string
  status: Status | null
  age_range: string | null
  catchphrase: string | null
  // the column's own nullability sits outside the wrapper: an override can't drop it
  data: UserData | null
}
type ChannelRow = {
  id: number
  slug: string | null
  data: Json | null
  address: Address | null
}
type MessageRow = {
  id: number
  message: string | null
  username: string
  channel_id: number
  data: Json | null
}

// the brand the generator gives the `SupabaseDatabase` it declares: only that database is looked up in the entries
declare const pgrstPlanned: unique symbol

declare global {
  interface SupabaseDatabase {
    readonly [pgrstPlanned]: true
    public: {
      Tables: {
        users: {
          Row: UserRow
          Insert: { username: string; status?: Status | null; data?: UserRow['data'] }
          Update: { username?: string; status?: Status | null; data?: UserRow['data'] }
          FactColumns: UserFacts
          Relationships: []
        }
        channels: {
          Row: ChannelRow
          Insert: { id?: number; slug?: string | null }
          Update: { id?: number; slug?: string | null }
          FactColumns: ChannelFacts
          Relationships: []
        }
        messages: {
          Row: MessageRow
          Insert: { id?: number; message?: string | null; username: string; channel_id: number }
          Update: { id?: number; message?: string | null; username?: string; channel_id?: number }
          FactColumns: MessageFacts
          Relationships: []
        }
        // self-referential: `parent_id` references `folders`
        folders: {
          Row: { id: number; parent_id: number | null }
          Insert: { id?: number; parent_id?: number | null }
          Update: { id?: number; parent_id?: number | null }
          Relationships: []
        }
        // round 25: columns named like the request parameters PostgREST reads before it reads a filter
        reserved_names: {
          Row: { id: number; limit: string | null; offset: 'a' | 'b' | null; select: string | null }
          Insert: { id?: number; limit?: string | null; offset?: 'a' | 'b' | null }
          Update: { id?: number; limit?: string | null; offset?: 'a' | 'b' | null }
          Relationships: []
        }
        // round 26: a column named like an embed's operand (`"s105_ref.id"`), and the embed of its foreign key
        s105_dotted: {
          Row: { id: number; 's105_ref.id': number | null; ref_id: number }
          Insert: { id: number; 's105_ref.id'?: number | null; ref_id: number }
          Update: { id?: number; 's105_ref.id'?: number | null; ref_id?: number }
          Relationships: []
        }
        // round 28 (consumer): a text column named like the operand of an embedded integer (`"s109_ref.id"`)
        s109_dotted: {
          Row: {
            id: number
            's109_ref.id': string | null
            's109_colⒶ': string | null
            ref_id: number
          }
          Insert: {
            id: number
            's109_ref.id'?: string | null
            's109_colⒶ'?: string | null
            ref_id: number
          }
          Update: {
            id?: number
            's109_ref.id'?: string | null
            's109_colⒶ'?: string | null
            ref_id?: number
          }
          Relationships: []
        }
        // Database-only: no generated entry for any select
        notes: {
          Row: { id: number; body: string | null; owner: string }
          Insert: { id?: number; body?: string | null; owner: string }
          Update: { id?: number; body?: string | null; owner?: string }
          Relationships: []
        }
      }
      Views: {
        // an INSTEAD OF trigger takes the update only: PostgreSQL inserts and deletes through the view by itself, so those
        // statements answer with the row of the view and the update with the row the trigger returns
        trig_things: {
          Row: { id: number; name: string }
          TriggerRow: { id: number | null; name: string | null }
          InsteadOf: 'update'
          Insert: { id?: number; name?: string }
          Update: { id?: number | null; name?: string | null }
          FactColumns: 'id' | 'name'
          Relationships: []
        }
        // the same shape with no trigger: PostgreSQL writes through it by itself, so a union with `trig_things` holds a member
        // of each kind
        plain_things: {
          Row: { id: number; name: string }
          Insert: { id?: number; name?: string }
          Update: { id?: number; name?: string }
          FactColumns: 'id' | 'name'
          Relationships: []
        }
        // an INSERT a rule rewrites a write to stores a name that the predicate of the view above would refuse, and an INSTEAD OF
        // trigger takes the update alone: the two statements of an upsert answer differently, each with a row the other's
        // does not cover. `mixed_things_rev` is the same the other way round
        mixed_things: {
          Row: { id: number; name: string }
          WriteRow: { id: number; name: string | null }
          TriggerRow: { id: number | null; name: string }
          InsteadOf: 'update'
          Insert: { id?: number; name?: string | null }
          Update: { id?: number | null; name?: string | null }
          FactColumns: 'id' | 'name'
          Relationships: []
        }
        mixed_things_rev: {
          Row: { id: number; name: string }
          WriteRow: { id: number; name: string | null }
          TriggerRow: { id: number | null; name: string }
          InsteadOf: 'insert'
          Insert: { id?: number | null; name?: string | null }
          Update: { id?: number; name?: string | null }
          FactColumns: 'id' | 'name'
          Relationships: []
        }
        // a trigger for both statements of an upsert answers both
        trig_both_things: {
          Row: { id: number; name: string }
          TriggerRow: { id: number | null; name: string | null }
          InsteadOf: 'insert' | 'update'
          Insert: { id?: number | null; name?: string | null }
          Update: { id?: number | null; name?: string | null }
          FactColumns: 'id' | 'name'
          Relationships: []
        }
        // an INSTEAD rule takes the delete: it answers with the row it returns, and the other statements keep the view's row
        ruled_delete_things: {
          Row: { id: number; name: string }
          TriggerRow: { id: number | null; name: string | null }
          InsteadOf: 'delete'
          Insert: { id?: number; name?: string }
          Update: { id?: number; name?: string }
          FactColumns: 'id' | 'name'
          Relationships: []
        }
      }
      Functions: {
        // Database-only: no generated entry, so a chain on them reads the Database types
        db_only_count: { Args: { n: number }; Returns: number }
        db_only_body: { Args: { '': JsonIn }; Returns: string }
        db_only_rows: { Args: { owner: string }; Returns: { id: number; title: string | null }[] }
        db_only_nothing: { Args: Record<string, never>; Returns: undefined }
        db_only_poly:
          | { Args: { a: string }; Returns: { a_id: number }[] }
          | { Args: { b: number }; Returns: string }
        // scalar functions the tracer proves never return NULL, and one it does not: `Returns` and the planned row agree
        proven_count: { Args: Record<string, never>; Returns: number }
        proven_ids: { Args: Record<string, never>; Returns: number[] }
        unproven_count: { Args: Record<string, never>; Returns: number | null }
        unproven_texts: { Args: Record<string, never>; Returns: (string | null)[] }
        // zero-arg functions are generated as `Args: Record<string, never>`
        get_online_users: { Args: Record<string, never>; Returns: UserRow[] }
        // a union of argument objects: each member is dispatched on its own
        poly:
          | { Args: { a: string }; Returns: { a_id: number }[] }
          | { Args: { b: number }; Returns: { b_name: string }[] }
          | { Args: Record<string, never>; Returns: number }
        poly_mixed:
          | { Args: { a: string }; Returns: { a_id: number }[] }
          | { Args: { b: number }; Returns: string }
        poly_err:
          | { Args: { a: string }; Returns: { a_id: number }[] }
          | { Args: { b: number }; Returns: { b_name: string }[] }
        // two overloads, told apart by the key set: the call a key set takes depends on which of them it fits
        find_messages:
          | { Args: { cid: number }; Returns: MessageRow[] }
          | { Args: { cid: number; search: string }; Returns: MessageRow[] }
        // the arguments take NULL: `p: T | null` is required, `p?: T | null` optional, and a NULL a call sends is a key it
        // sends (omitting the argument selects the default)
        null_search:
          | { Args: { cid: number | null }; Returns: MessageRow[] }
          | { Args: { cid: number | null; search: string | null }; Returns: MessageRow[] }
        null_sig: { Args: { a: number | null; b?: string | null; c: string }; Returns: string }
        // one overload with an optional argument: the runtime drops it when undefined, so both key sets are possible

        find_partial: { Args: { cid: number; search?: string }; Returns: MessageRow[] }
        // seven optional arguments: 128 key sets, one signature call
        many_optional: {
          Args: {
            a?: number
            b?: number
            c?: number
            d?: number
            e?: number
            f?: number
            g?: number
          }
          Returns: MessageRow[]
        }
        // one overload with a required key and eight optional ones of different types: its signature is checked, not the subsets
        sig_fn: {
          Args: {
            id: number
            a?: number
            b?: string
            c?: boolean
            d?: number
            e?: number
            f?: number
            g?: number
            v?: JsonIn
          }
          Returns: string
        }
        ping: { Args: { n: number }; Returns: undefined }
        get_status: { Args: { name_param: string }; Returns: Status | null }
        // a scalar whose type is an array (test/scalar-array-rpc.test.ts, migration 00000000000090)
        int_array_upto: { Args: { n: number }; Returns: number[] | null }
        get_user_messages: { Args: { user_name: string }; Returns: MessageRow[] }
        // a composite return (single) and RETURNS TABLE (setof)
        get_address: { Args: { id: number }; Returns: Address }
        rank_users: { Args: { n: number }; Returns: { username: string; msg_count: number }[] }
        // argument unions whose calls return different relations
        poly_src:
          | { Args: { a: string }; Returns: { shared: number; only_a: string }[] }
          | { Args: { b: number }; Returns: { shared: string }[] }
        // GET / HEAD refuse operator-looking strings and reserved keys (JSON values, reserved keys)
        probe: { Args: { v: JsonIn }; Returns: string }
        probe_opt:
          | { Args: { a: number }; Returns: string }
          | { Args: { a: number; v: JsonIn }; Returns: string }
        polymorphic_function_with_unnamed_jsonb: { Args: { '': JsonIn }; Returns: string }
        paged: { Args: { limit: number }; Returns: string }
        dotted: { Args: { 'x.order': number }; Returns: string }
        selector: { Args: { select: number }; Returns: string }
        sorted: { Args: { sort_order: number }; Returns: string }
        colors: { Args: { color: number; ordered: number }; Returns: string }
        post_only: { Args: { n: number }; Returns: string }
        // overloads told apart by their argument names: PostgREST picks one by the key set, never by the values
        by_names:
          | { Args: { a: string }; Returns: string }
          | { Args: { a: number; b: number }; Returns: string }
        // optional parameters: required <= keys <= all
        by_optional:
          | { Args: { c: number; d?: number }; Returns: string }
          | { Args: { e: string }; Returns: string }
        postgrest_unresolvable_function:
          | { Args: { a: string }; Returns: undefined }
          | { Args: { a: number }; Returns: undefined }
        // sets of scalars (test/types/common/65-r26w.test-d.ts)
        r26w_ints: { Args: Record<string, never>; Returns: number[] }
        r26w_arrays: { Args: Record<string, never>; Returns: (number[] | null)[] }
        // a set of scalars whose one element is NULL (test/types/common/70-r32w.test-d.ts)
        r32w_null_ints: { Args: Record<string, never>; Returns: (number | null)[] }
        // round 34 (types, test/types/common/71-r34t.test-d.ts): a set of arrays that holds no NULL, one jsonb document
        // that is an array of arrays, and two overloads of different cardinality
        s115_arrays: { Args: Record<string, never>; Returns: number[][] }
        s115_nested: { Args: Record<string, never>; Returns: number[][] }
        s115_mixed:
          | { Args: { a: string }; Returns: number[] }
          | { Args: { b: number }; Returns: number | null }
      }
      Enums: { user_status: Status }
    }
  }

  interface SupabaseSelects {
    // ---- users, plain projections (every field has a source)
    'r|public|users|username': {
      row: PgrstObject<{ username: string }>
      base: 'inherit'
      sources: { username: 'username' }
      embeds: {}
    }
    'r|public|users|username, status': {
      row: PgrstObject<{ username: string; status: Status | null }>
      base: 'inherit'
      sources: { username: 'username'; status: 'status' }
      embeds: {}
    }
    'r|public|users|status': {
      row: PgrstObject<{ status: Status | null }>
      base: 'inherit'
      sources: { status: 'status' }
      embeds: {}
    }
    // the one entry in the older form: no `base`, a plain object row (covers `DescOf` reading an entry without `base`)
    'r|public|users|username, age_range': {
      row: { username: string; age_range: string | null }
      sources: { username: 'username'; age_range: 'age_range' }
      embeds: {}
    }
    'r|public|users|username, catchphrase': {
      row: PgrstObject<{ username: string; catchphrase: string | null }>
      base: 'inherit'
      sources: { username: 'username'; catchphrase: 'catchphrase' }
      embeds: {}
    }
    // alias: the field is `s`, its source is `status`
    'r|public|users|s:status': {
      row: PgrstObject<{ s: Status | null }>
      base: 'inherit'
      sources: { s: 'status' }
      embeds: {}
    }
    // aggregate: no source
    'r|public|users|username, status.max()': {
      row: PgrstObject<{ username: string; max: Status | null }>
      base: 'inherit'
      sources: { username: 'username' }
      embeds: {}
    }
    // JSON paths: the expression each reads is its `sources` entry (it starts with a NUL), a key is not an index
    'r|public|users|username, a:data->theme, t:data->>theme, v:data->value, w:data->>value, l:data->list->0->>x, k:data->"0"->>x': {
      row: PgrstObject<{
        username: string
        a: PgrstJson<SettingsColumn, [{ op: '->'; key: 'theme' }]>
        t: PgrstJsonText<SettingsColumn, [{ op: '->>'; key: 'theme' }]>
        v: PgrstJson<SettingsColumn, [{ op: '->'; key: 'value' }]>
        w: PgrstJsonText<SettingsColumn, [{ op: '->>'; key: 'value' }]>
        l: PgrstJsonText<
          SettingsColumn,
          [{ op: '->'; key: 'list' }, { op: '->'; index: 0 }, { op: '->>'; key: 'x' }]
        >
        k: PgrstJsonText<SettingsColumn, [{ op: '->'; key: '0' }, { op: '->>'; key: 'x' }]>
      }>
      base: 'inherit'
      sources: {
        username: 'username'
        a: "\u0000data->'theme'"
        t: "\u0000data->>'theme'"
        v: "\u0000data->'value'"
        w: "\u0000data->>'value'"
        l: "\u0000data->'list'->0->>'x'"
        k: "\u0000data->'0'->>'x'"
      }
      embeds: {}
    }
    // planner rejected
    'r|public|users|username, nope(id)': {
      error: "PGRST200 at `nope`: Could not find a relationship between 'users' and 'nope' in the schema cache. Hint: Perhaps you meant 'messages' instead of 'nope'."
    }
    // overrides (§5.3 ordering)
    'r|public|users|username, data': {
      row: PgrstObject<{
        username: string
        data: UserData | null
      }>
      base: 'inherit'
      sources: { username: 'username' }
      embeds: {}
    }
    'r|public|users|username, data::text': {
      row: PgrstObject<{ username: string; data: string | null }>
      base: 'inherit'
      sources: { username: 'username' }
      embeds: {}
    }
    // spread through a left join: the null is outside the wrapper
    'r|public|messages|id, ...users(data)': {
      row: PgrstObject<{ id: number; data: UserData | null }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {}
    }

    // ---- the same select string on two relations (union of relations)
    'r|public|messages|username, data': {
      row: PgrstObject<{
        username: string
        data: Json | null
      }>
      base: 'inherit'
      sources: { username: 'username' }
      embeds: {}
    }
    'r|public|messages|username': {
      row: PgrstObject<{ username: string }>
      base: 'inherit'
      sources: { username: 'username' }
      embeds: {}
    }
    // users has no channels
    'r|public|users|id, channels(id)': {
      error: "PGRST200 at `channels`: Could not find a relationship between 'users' and 'channels' in the schema cache."
    }

    // ---- spreads: the embed's nullability lands on the flattened fields (`outputs`)
    'r|public|messages|id, ...channels(channel_key:id)': {
      row: PgrstObject<{ id: number; channel_key: number }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        channels: {
          path: ['channels']
          outputs: [['channel_key']]
          join: 'left'
          cardinality: 'one'
        }
      }
    }
    // a spread field that is nullable on its own
    'r|public|messages|id, ...channels(slug)': {
      row: PgrstObject<{ id: number; slug: string | null }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        channels: { path: ['channels']; outputs: [['slug']]; join: 'left'; cardinality: 'one' }
      }
    }

    // a spread field named like the embed it comes from: the embed key and the output path are the same string, and
    // the output is the spread's field, not the embed (`spread` says so)
    'r|public|messages|id, ...channels(k:id, channels:slug)': {
      row: PgrstObject<{ id: number; k: number; channels: string | null }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        channels: {
          path: ['channels']
          outputs: [['k'], ['channels']]
          spread: true
          join: 'left'
          cardinality: 'one'
        }
      }
    }

    // ---- messages with embeds
    'r|public|messages|id': {
      row: PgrstObject<{ id: number }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {}
    }
    'r|public|messages|id, channels(id)': {
      row: PgrstObject<{ id: number; channels: PgrstObject<{ id: number }> }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        channels: { path: ['channels']; outputs: [['channels']]; join: 'left'; cardinality: 'one' }
      }
    }
    'r|public|messages|id, channels!inner(id)': {
      row: PgrstObject<{ id: number; channels: PgrstObject<{ id: number }> }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        channels: { path: ['channels']; outputs: [['channels']]; join: 'inner'; cardinality: 'one' }
      }
    }
    'r|public|messages|id, users(username)': {
      // nullable FK would be `| null` already; here a to-many embed for the cardinality check
      row: PgrstObject<{ id: number; users: PgrstObject<{ username: string }>[] }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        users: { path: ['users']; outputs: [['users']]; join: 'left'; cardinality: 'many' }
      }
    }
    // alias on an embed: the result key (and the operand's embed path) is the alias
    'r|public|messages|id, chan:channels(id)': {
      row: PgrstObject<{ id: number; chan: PgrstObject<{ id: number }> }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        chan: {
          path: ['chan']
          rels: ['channels']
          outputs: [['chan']]
          join: 'left'
          cardinality: 'one'
        }
      }
    }
    // nested: to-many messages, each with a to-one channel; embeds keyed by the joined path
    'r|public|users|username, messages(id, channels(id))': {
      row: PgrstObject<{
        username: string
        messages: PgrstObject<{ id: number; channels: PgrstObject<{ id: number }> }>[]
      }>
      base: 'inherit'
      sources: { username: 'username' }
      embeds: {
        messages: { path: ['messages']; outputs: [['messages']]; join: 'left'; cardinality: 'many' }
        'messages.channels': {
          path: ['messages', 'channels']
          outputs: [['messages', 'channels']]
          join: 'left'
          cardinality: 'one'
        }
      }
    }
    // the same relation under two aliases, by two selects: a filter written before the second names the first's embed
    'r|public|messages|id, a:channels(id)': {
      row: PgrstObject<{ id: number; a: PgrstObject<{ id: number }> }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        a: {
          path: ['a']
          rels: ['channels']
          outputs: [['a']]
          join: 'left'
          cardinality: 'one'
        }
      }
    }
    'r|public|messages|id, b:channels(id)': {
      row: PgrstObject<{ id: number; b: PgrstObject<{ id: number }> }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        b: {
          path: ['b']
          rels: ['channels']
          outputs: [['b']]
          join: 'left'
          cardinality: 'one'
        }
      }
    }
    // nested under aliases: the result keys are the aliases
    'r|public|users|username, msgs:messages(id, chan:channels(id))': {
      row: PgrstObject<{
        username: string
        msgs: PgrstObject<{ id: number; chan: PgrstObject<{ id: number }> }>[]
      }>
      base: 'inherit'
      sources: { username: 'username' }
      embeds: {
        msgs: {
          path: ['msgs']
          rels: ['messages']
          outputs: [['msgs']]
          join: 'left'
          cardinality: 'many'
        }
        'msgs.chan': {
          path: ['msgs', 'chan']
          rels: ['messages', 'channels']
          outputs: [['msgs', 'chan']]
          join: 'left'
          cardinality: 'one'
        }
      }
    }
    // a spread to-many: its children are lifted to the root as arrays, both embeds claim the output `channels`
    'r|public|users|username, ...messages(channels(id))': {
      row: PgrstObject<{ username: string; channels: PgrstObject<{ id: number }>[] }>
      base: 'inherit'
      sources: { username: 'username' }
      embeds: {
        messages: { path: ['messages']; outputs: [['channels']]; join: 'left'; cardinality: 'many' }
        'messages.channels': {
          path: ['messages', 'channels']
          outputs: [['channels']]
          join: 'left'
          cardinality: 'one'
        }
      }
    }
    // an embed nested below the embed a spread to-many flattens: the walk has already entered the spread's array
    'r|public|users|username, ...messages(channels(channel_details(channels(id))))': {
      row: PgrstObject<{
        username: string
        channels: PgrstObject<{
          channel_details: PgrstObject<{ channels: PgrstObject<{ id: number }> }> | null
        }>[]
      }>
      base: 'inherit'
      sources: { username: 'username' }
      embeds: {
        messages: { path: ['messages']; outputs: [['channels']]; join: 'left'; cardinality: 'many' }
        'messages.channels': {
          path: ['messages', 'channels']
          outputs: [['channels']]
          join: 'left'
          cardinality: 'one'
        }
        'messages.channels.channel_details': {
          path: ['messages', 'channels', 'channel_details']
          outputs: [['channels', 'channel_details']]
          join: 'left'
          cardinality: 'one'
        }
        'messages.channels.channel_details.channels': {
          path: ['messages', 'channels', 'channel_details', 'channels']
          outputs: [['channels', 'channel_details', 'channels']]
          join: 'left'
          cardinality: 'one'
        }
      }
    }
    // the same relationship as an ordinary and as a spread occurrence: the embeds merge, each with two outputs
    'r|public|users|username, messages(channels(id)), ...messages(channels(id))': {
      row: PgrstObject<{
        username: string
        messages: PgrstObject<{ channels: PgrstObject<{ id: number }> }>[]
        channels: PgrstObject<{ id: number }>[]
      }>
      base: 'inherit'
      sources: { username: 'username' }
      embeds: {
        messages: {
          path: ['messages']
          outputs: [['messages'], ['channels']]
          join: 'left'
          cardinality: 'many'
        }
        'messages.channels': {
          path: ['messages', 'channels']
          outputs: [['messages', 'channels'], ['channels']]
          join: 'left'
          cardinality: 'one'
        }
      }
    }
    'r|public|channels|id, messages(id)': {
      row: PgrstObject<{ id: number; messages: PgrstObject<{ id: number }>[] }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        messages: { path: ['messages']; outputs: [['messages']]; join: 'left'; cardinality: 'many' }
      }
    }

    // ---- three levels: the nullability walk goes through inner joins and stops at a to-many
    'r|public|messages|id, channels(id, channel_details(id))': {
      row: PgrstObject<{
        id: number
        channels: PgrstObject<{ id: number; channel_details: PgrstObject<{ id: number }> }>
      }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        channels: { path: ['channels']; outputs: [['channels']]; join: 'left'; cardinality: 'one' }
        'channels.channel_details': {
          path: ['channels', 'channel_details']
          outputs: [['channels', 'channel_details']]
          join: 'left'
          cardinality: 'one'
        }
      }
    }
    // the same walk under an alias: the filter names the embed by its relation (`channels.channel_details`), the result
    // key is the alias
    'r|public|messages|id, c:channels(id, channel_details(id))': {
      row: PgrstObject<{
        id: number
        c: PgrstObject<{ id: number; channel_details: PgrstObject<{ id: number }> }>
      }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        c: {
          path: ['c']
          rels: ['channels']
          outputs: [['c']]
          join: 'left'
          cardinality: 'one'
        }
        'c.channel_details': {
          path: ['c', 'channel_details']
          rels: ['channels', 'channel_details']
          outputs: [['c', 'channel_details']]
          join: 'left'
          cardinality: 'one'
        }
      }
    }
    'r|public|messages|id, channels(id, channel_details!inner(id))': {
      row: PgrstObject<{
        id: number
        channels: PgrstObject<{ id: number; channel_details: PgrstObject<{ id: number }> }>
      }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        channels: { path: ['channels']; outputs: [['channels']]; join: 'left'; cardinality: 'one' }
        'channels.channel_details': {
          path: ['channels', 'channel_details']
          outputs: [['channels', 'channel_details']]
          join: 'inner'
          cardinality: 'one'
        }
      }
    }
    'r|public|users|username, messages(id, channels!inner(id))': {
      row: PgrstObject<{
        username: string
        messages: PgrstObject<{ id: number; channels: PgrstObject<{ id: number }> }>[]
      }>
      base: 'inherit'
      sources: { username: 'username' }
      embeds: {
        messages: { path: ['messages']; outputs: [['messages']]; join: 'left'; cardinality: 'many' }
        'messages.channels': {
          path: ['messages', 'channels']
          outputs: [['messages', 'channels']]
          join: 'inner'
          cardinality: 'one'
        }
      }
    }

    // ---- mutation representations (`w` keys)
    // a view an INSTEAD OF trigger takes the update of: `w` is the statements PostgreSQL writes by itself, `t` the update
    'r|public|trig_things|id, name': {
      row: PgrstObject<{ id: number; name: string }>
      base: 'inherit'
      sources: { id: 'id'; name: 'name' }
      embeds: {}
    }
    'w|public|trig_things|id, name': {
      row: PgrstObject<{ id: number; name: string }>
      base: 'inherit'
      sources: { id: 'id'; name: 'name' }
      embeds: {}
    }
    't|public|trig_things|id, name': {
      row: PgrstObject<{ id: number | null; name: string | null }>
      base: 'inherit'
      sources: { id: 'id'; name: 'name' }
      embeds: {}
    }
    'r|public|plain_things|id, name': {
      row: PgrstObject<{ id: number; name: string }>
      base: 'inherit'
      sources: { id: 'id'; name: 'name' }
      embeds: {}
    }
    'w|public|plain_things|id, name': {
      row: PgrstObject<{ id: number; name: string }>
      base: 'inherit'
      sources: { id: 'id'; name: 'name' }
      embeds: {}
    }
    // the views of the upserts that mix the answers of the statements, and of the rule that takes a delete
    'r|public|mixed_things|id, name': {
      row: PgrstObject<{ id: number; name: string }>
      base: 'inherit'
      sources: { id: 'id'; name: 'name' }
      embeds: {}
    }
    'w|public|mixed_things|id, name': {
      row: PgrstObject<{ id: number; name: string | null }>
      base: 'inherit'
      sources: { id: 'id'; name: 'name' }
      embeds: {}
    }
    't|public|mixed_things|id, name': {
      row: PgrstObject<{ id: number | null; name: string }>
      base: 'inherit'
      sources: { id: 'id'; name: 'name' }
      embeds: {}
    }
    'r|public|mixed_things_rev|id, name': {
      row: PgrstObject<{ id: number; name: string }>
      base: 'inherit'
      sources: { id: 'id'; name: 'name' }
      embeds: {}
    }
    'w|public|mixed_things_rev|id, name': {
      row: PgrstObject<{ id: number; name: string | null }>
      base: 'inherit'
      sources: { id: 'id'; name: 'name' }
      embeds: {}
    }
    't|public|mixed_things_rev|id, name': {
      row: PgrstObject<{ id: number | null; name: string }>
      base: 'inherit'
      sources: { id: 'id'; name: 'name' }
      embeds: {}
    }
    'r|public|trig_both_things|id, name': {
      row: PgrstObject<{ id: number; name: string }>
      base: 'inherit'
      sources: { id: 'id'; name: 'name' }
      embeds: {}
    }
    'w|public|trig_both_things|id, name': {
      row: PgrstObject<{ id: number; name: string }>
      base: 'inherit'
      sources: { id: 'id'; name: 'name' }
      embeds: {}
    }
    't|public|trig_both_things|id, name': {
      row: PgrstObject<{ id: number | null; name: string | null }>
      base: 'inherit'
      sources: { id: 'id'; name: 'name' }
      embeds: {}
    }
    'r|public|ruled_delete_things|id, name': {
      row: PgrstObject<{ id: number; name: string }>
      base: 'inherit'
      sources: { id: 'id'; name: 'name' }
      embeds: {}
    }
    'w|public|ruled_delete_things|id, name': {
      row: PgrstObject<{ id: number; name: string }>
      base: 'inherit'
      sources: { id: 'id'; name: 'name' }
      embeds: {}
    }
    't|public|ruled_delete_things|id, name': {
      row: PgrstObject<{ id: number | null; name: string | null }>
      base: 'inherit'
      sources: { id: 'id'; name: 'name' }
      embeds: {}
    }
    'w|public|trig_things|id, channels(id)': {
      row: PgrstObject<{ id: number; channels: PgrstObject<{ id: number }> }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        channels: { path: ['channels']; outputs: [['channels']]; join: 'left'; cardinality: 'one' }
      }
    }
    't|public|trig_things|id, channels(id)': {
      row: PgrstObject<{ id: number | null; channels: PgrstObject<{ id: number }> }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        channels: { path: ['channels']; outputs: [['channels']]; join: 'left'; cardinality: 'one' }
      }
    }

    'w|public|users|status': {
      row: PgrstObject<{ status: Status | null }>
      base: 'inherit'
      sources: { status: 'status' }
      embeds: {}
    }
    'w|public|users|username, status': {
      row: PgrstObject<{ username: string; status: Status | null }>
      base: 'inherit'
      sources: { username: 'username'; status: 'status' }
      embeds: {}
    }
    'w|public|messages|id, channels(id)': {
      row: PgrstObject<{ id: number; channels: PgrstObject<{ id: number }> }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        channels: { path: ['channels']; outputs: [['channels']]; join: 'left'; cardinality: 'one' }
      }
    }
    'w|public|messages|id, chan:channels(id)': {
      row: PgrstObject<{ id: number; chan: PgrstObject<{ id: number }> }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        chan: {
          path: ['chan']
          rels: ['channels']
          outputs: [['chan']]
          join: 'left'
          cardinality: 'one'
        }
      }
    }
    // two embeds of one relation under different aliases
    'w|public|messages|id, a:channels(id), b:channels(id)': {
      row: PgrstObject<{
        id: number
        a: PgrstObject<{ id: number }>
        b: PgrstObject<{ id: number }>
      }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        a: { path: ['a']; outputs: [['a']]; join: 'left'; cardinality: 'one' }
        b: { path: ['b']; outputs: [['b']]; join: 'left'; cardinality: 'one' }
      }
    }
    // the embed of the written relation itself: the statement cannot see its own rows (planner reason `write`)
    'w|public|folders|id, parent:folders(id)': {
      row: PgrstObject<{ id: number; parent: PgrstObject<{ id: number }> | null }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        parent: { path: ['parent']; outputs: [['parent']]; join: 'left'; cardinality: 'one' }
      }
    }
    'w|public|users|username, nope(id)': {
      error: "PGRST200 at `nope`: Could not find a relationship between 'users' and 'nope' in the schema cache."
    }

    // round 24: two aliases of one relation, each with a nested embed (the legacy name `channels` answers to both)
    'r|public|messages|id, a:channels(id, channel_details(id)), b:channels(id, channel_details(id))': {
      row: PgrstObject<{
        id: number
        a: PgrstObject<{ id: number; channel_details: PgrstObject<{ id: number }> }>
        b: PgrstObject<{ id: number; channel_details: PgrstObject<{ id: number }> }>
      }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        a: { path: ['a']; rels: ['channels']; outputs: [['a']]; join: 'left'; cardinality: 'one' }
        'a.channel_details': {
          path: ['a', 'channel_details']
          rels: ['channels', 'channel_details']
          outputs: [['a', 'channel_details']]
          join: 'left'
          cardinality: 'one'
        }
        b: { path: ['b']; rels: ['channels']; outputs: [['b']]; join: 'left'; cardinality: 'one' }
        'b.channel_details': {
          path: ['b', 'channel_details']
          rels: ['channels', 'channel_details']
          outputs: [['b', 'channel_details']]
          join: 'left'
          cardinality: 'one'
        }
      }
    }
    // the same select with the aliases the other way round: a union of the two strings is one request or the other
    'r|public|messages|id, b:channels(id, channel_details(id)), a:channels(id, channel_details(id))': {
      row: PgrstObject<{
        id: number
        a: PgrstObject<{ id: number; channel_details: PgrstObject<{ id: number }> }>
        b: PgrstObject<{ id: number; channel_details: PgrstObject<{ id: number }> }>
      }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        a: { path: ['a']; rels: ['channels']; outputs: [['a']]; join: 'left'; cardinality: 'one' }
        'a.channel_details': {
          path: ['a', 'channel_details']
          rels: ['channels', 'channel_details']
          outputs: [['a', 'channel_details']]
          join: 'left'
          cardinality: 'one'
        }
        b: { path: ['b']; rels: ['channels']; outputs: [['b']]; join: 'left'; cardinality: 'one' }
        'b.channel_details': {
          path: ['b', 'channel_details']
          rels: ['channels', 'channel_details']
          outputs: [['b', 'channel_details']]
          join: 'left'
          cardinality: 'one'
        }
      }
    }
    'r|public|messages|id, a:channels(id), b:channels(id)': {
      row: PgrstObject<{
        id: number
        a: PgrstObject<{ id: number }>
        b: PgrstObject<{ id: number }>
      }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        a: { path: ['a']; rels: ['channels']; outputs: [['a']]; join: 'left'; cardinality: 'one' }
        b: { path: ['b']; rels: ['channels']; outputs: [['b']]; join: 'left'; cardinality: 'one' }
      }
    }
    // round 25: a legacy name (`channels`) that an embed whose own entry is not in the metadata answers to too. The
    // embeds a select prints are the ones that output something, and one that outputs nothing (`channel_details()`) is
    // printed without outputs: it is still a candidate for the name, or a request that moves it first binds the name to it
    'r|public|messages|id, a:channels(id, slug:channel_details(id)), b:channels(id)': {
      row: PgrstObject<{
        id: number
        a: PgrstObject<{ id: number; slug: PgrstObject<{ id: number }> }>
        b: PgrstObject<{ id: number }>
      }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        a: { path: ['a']; rels: ['channels']; outputs: [['a']]; join: 'left'; cardinality: 'one' }
        'a.slug': {
          path: ['a', 'slug']
          rels: ['channels', 'channel_details']
          outputs: [['a', 'slug']]
          join: 'left'
          cardinality: 'one'
        }
        b: { path: ['b']; rels: ['channels']; outputs: [['b']]; join: 'left'; cardinality: 'one' }
      }
    }
    'r|public|messages|id, a:channels(id, channel_details(id)), b:channels(id, channel_details())': {
      row: PgrstObject<{
        id: number
        a: PgrstObject<{ id: number; channel_details: PgrstObject<{ id: number }> }>
        b: PgrstObject<{ id: number }>
      }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        a: { path: ['a']; rels: ['channels']; outputs: [['a']]; join: 'left'; cardinality: 'one' }
        'a.channel_details': {
          path: ['a', 'channel_details']
          rels: ['channels', 'channel_details']
          outputs: [['a', 'channel_details']]
          join: 'left'
          cardinality: 'one'
        }
        b: { path: ['b']; rels: ['channels']; outputs: [['b']]; join: 'left'; cardinality: 'one' }
        'b.channel_details': {
          path: ['b', 'channel_details']
          rels: ['channels', 'channel_details']
          outputs: []
          join: 'left'
          cardinality: 'one'
        }
      }
    }
    // an empty `a:channels()` is a candidate for `channels` too
    'r|public|messages|id, a:channels(), channels:users(username, messages(id))': {
      row: PgrstObject<{
        id: number
        channels: PgrstObject<{ username: string; messages: PgrstObject<{ id: number }>[] }>
      }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        a: { path: ['a']; rels: ['channels']; outputs: []; join: 'left'; cardinality: 'one' }
        channels: {
          path: ['channels']
          rels: ['users']
          outputs: [['channels']]
          join: 'left'
          cardinality: 'one'
        }
        'channels.messages': {
          path: ['channels', 'messages']
          rels: ['users', 'messages']
          outputs: [['channels', 'messages']]
          join: 'left'
          cardinality: 'many'
        }
      }
    }
    // an embed named like the column it is selected next to, in a select the operand of a null test is not planned for
    // (a builder that left the function that wrote its select)
    'r|public|channels|id, actual:slug, slug:channel_details(id)': {
      row: PgrstObject<{
        id: number
        actual: string | null
        slug: PgrstObject<{ id: number }>
      }>
      base: 'inherit'
      sources: { id: 'id'; actual: 'slug' }
      embeds: {
        slug: {
          path: ['slug']
          rels: ['channel_details']
          outputs: [['slug']]
          join: 'left'
          cardinality: 'one'
        }
      }
    }
    // an embed that outputs nothing (`slug:channel_details()`) answers to the name too
    'r|public|channels|id, actual:slug, slug:channel_details()': {
      row: PgrstObject<{ id: number; actual: string | null }>
      base: 'inherit'
      sources: { id: 'id'; actual: 'slug' }
      embeds: {
        slug: {
          path: ['slug']
          rels: ['channel_details']
          outputs: []
          join: 'left'
          cardinality: 'one'
        }
      }
    }
    'r|public|channels|id, actual:slug': {
      row: PgrstObject<{ id: number; actual: string | null }>
      base: 'inherit'
      sources: { id: 'id'; actual: 'slug' }
      embeds: {}
    }
    'r|public|reserved_names|id, limit, offset, select': {
      row: PgrstObject<{
        id: number
        limit: string | null
        offset: 'a' | 'b' | null
        select: string | null
      }>
      base: 'inherit'
      sources: { id: 'id'; limit: 'limit'; offset: 'offset'; select: 'select' }
      embeds: {}
    }
    // an embed named like a column of the row (`message`): a null test of `message` is the embed's
    'r|public|messages|id, actual:message, message:channels(id)': {
      row: PgrstObject<{
        id: number
        actual: string | null
        message: PgrstObject<{ id: number }>
      }>
      base: 'inherit'
      sources: { id: 'id'; actual: 'message' }
      embeds: {
        message: {
          path: ['message']
          rels: ['channels']
          outputs: [['message']]
          join: 'left'
          cardinality: 'one'
        }
      }
    }
    'r|public|messages|id, actual:message': {
      row: PgrstObject<{ id: number; actual: string | null }>
      base: 'inherit'
      sources: { id: 'id'; actual: 'message' }
      embeds: {}
    }
    // the root's `channels` and the nested `users.channels` (a to-many of messages): one name, two embeds
    'r|public|messages|id, channels(id), users(username, channels:messages(id))': {
      row: PgrstObject<{
        id: number
        channels: PgrstObject<{ id: number }>
        users: PgrstObject<{ username: string; channels: PgrstObject<{ id: number }>[] }>
      }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        channels: { path: ['channels']; outputs: [['channels']]; join: 'left'; cardinality: 'one' }
        users: { path: ['users']; outputs: [['users']]; join: 'left'; cardinality: 'one' }
        'users.channels': {
          path: ['users', 'channels']
          rels: ['users', 'messages']
          outputs: [['users', 'channels']]
          join: 'left'
          cardinality: 'many'
        }
      }
    }
    // an alias with a dash: PostgREST trims the identifiers around it (`a - b` reaches `a-b`)
    'r|public|messages|id, a-b:channels(id)': {
      row: PgrstObject<{ id: number; 'a-b': PgrstObject<{ id: number }> }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        'a-b': {
          path: ['a-b']
          rels: ['channels']
          outputs: [['a-b']]
          join: 'left'
          cardinality: 'one'
        }
      }
    }

    // ---- rpc
    'f|public|get_status|*': {
      calls: [
        {
          keys: 'name_param'
          method: 'POST'
          form: 'single-scalar'
          row: Status | null
          source: never
        },
        // fixture-only: a distinguishable GET call, to prove `{ get: true }` selects it
        { keys: 'name_param'; method: 'GET'; form: 'single-scalar'; row: Status; source: never },
      ]
    }
    // a scalar result the tracer proved never NULL: the row has no null, nor has an element of a set of them
    'f|public|proven_count|*': {
      calls: [
        {
          allowed: never
          method: 'POST'
          form: 'single-scalar'
          row: number
          source: never
        },
      ]
    }
    'f|public|proven_ids|*': {
      calls: [{ allowed: never; method: 'POST'; form: 'rows'; row: number; source: never }]
    }
    'f|public|unproven_count|*': {
      calls: [
        {
          allowed: never
          method: 'POST'
          form: 'single-scalar'
          row: number | null
          source: never
        },
      ]
    }
    'f|public|unproven_texts|*': {
      calls: [{ allowed: never; method: 'POST'; form: 'rows'; row: string | null; source: never }]
    }
    // a scalar whose type is an array: the wire value is the array itself, maybeSingle() unwraps it
    'f|public|int_array_upto|*': {
      calls: [
        {
          keys: 'n'
          method: 'POST'
          form: 'single-scalar'
          row: number[] | null
          source: never
        },
      ]
    }
    'f|public|get_user_messages|*': {
      calls: [
        {
          keys: 'user_name'
          method: 'POST'
          form: 'rows'
          row: PgrstObject<MessageRow>
          source: { row: PgrstObject<MessageRow>; sources: Ident<MessageFacts> }
        },
      ]
    }
    'f|public|get_user_messages|id': {
      calls: [
        {
          keys: 'user_name'
          method: 'POST'
          form: 'rows'
          row: PgrstObject<{ id: number }>
          source: { row: PgrstObject<MessageRow>; sources: Ident<MessageFacts> }
        },
      ]
    }
    'f|public|get_online_users|*': {
      calls: [
        {
          keys: never
          method: 'POST'
          form: 'rows'
          row: PgrstObject<UserRow>
          source: { row: PgrstObject<UserRow>; sources: Ident<UserFacts> }
        },
        // fixture-only: facts apply on every method
        {
          keys: never
          method: 'GET'
          form: 'rows'
          row: PgrstObject<UserRow>
          source: { row: PgrstObject<UserRow>; sources: Ident<UserFacts> }
        },
      ]
    }
    'f|public|poly|*': {
      calls: [
        {
          keys: 'a'
          method: 'POST'
          form: 'rows'
          row: PgrstObject<{ a_id: number }>
          source: never
        },
        {
          keys: 'b'
          method: 'POST'
          form: 'rows'
          row: PgrstObject<{ b_name: string }>
          source: never
        },
        { keys: never; method: 'POST'; form: 'single-scalar'; row: number; source: never },
      ]
    }
    'f|public|poly_mixed|*': {
      calls: [
        {
          keys: 'a'
          method: 'POST'
          form: 'rows'
          row: PgrstObject<{ a_id: number }>
          source: never
        },
        { keys: 'b'; method: 'POST'; form: 'single-scalar'; row: string; source: never },
      ]
    }
    'f|public|poly_err|*': {
      calls: [
        {
          keys: 'a'
          method: 'POST'
          form: 'rows'
          row: PgrstObject<{ a_id: number }>
          source: never
        },
        {
          keys: 'b'
          method: 'POST'
          error: 'PGRST202 Could not find the function public.poly_err(b) in the schema cache'
        },
      ]
    }
    // `search` is optional: a call per possible key set
    'f|public|find_messages|*': {
      calls: [
        {
          keys: 'cid'
          method: 'POST'
          form: 'rows'
          row: PgrstObject<{ id: number }>
          source: { row: PgrstObject<MessageRow>; sources: Ident<MessageFacts> }
        },
        {
          keys: 'cid' | 'search'
          method: 'POST'
          form: 'rows'
          row: PgrstObject<{ id: number; rank: number }>
          source: { row: PgrstObject<MessageRow>; sources: Ident<MessageFacts> }
        },
      ]
    }
    // GET and POST both planned for each key set: a NULL travels in the body, never in the query string
    'f|public|null_search|*': {
      calls: [
        {
          keys: 'cid'
          method: 'GET'
          form: 'rows'
          row: PgrstObject<{ id: number }>
          source: { row: PgrstObject<MessageRow>; sources: Ident<MessageFacts> }
        },
        {
          keys: 'cid'
          method: 'POST'
          form: 'rows'
          row: PgrstObject<{ id: number }>
          source: { row: PgrstObject<MessageRow>; sources: Ident<MessageFacts> }
        },
        {
          keys: 'cid' | 'search'
          method: 'GET'
          form: 'rows'
          row: PgrstObject<{ id: number; rank: number }>
          source: { row: PgrstObject<MessageRow>; sources: Ident<MessageFacts> }
        },
        {
          keys: 'cid' | 'search'
          method: 'POST'
          form: 'rows'
          row: PgrstObject<{ id: number; rank: number }>
          source: { row: PgrstObject<MessageRow>; sources: Ident<MessageFacts> }
        },
      ]
    }
    'f|public|null_sig|*': {
      calls: [
        {
          allowed: 'a' | 'b' | 'c'
          method: 'GET'
          form: 'single-scalar'
          row: 'get'
          source: never
        },
        {
          allowed: 'a' | 'b' | 'c'
          method: 'POST'
          form: 'single-scalar'
          row: 'post'
          source: never
        },
      ]
    }
    // the `cid | search` key set was never planned
    'f|public|find_partial|*': {
      calls: [
        {
          keys: 'cid'
          method: 'POST'
          form: 'rows'
          row: PgrstObject<{ id: number }>
          source: { row: PgrstObject<MessageRow>; sources: Ident<MessageFacts> }
        },
      ]
    }
    // HEAD and POST both planned: `{ head: boolean }` sends either
    'f|public|ping|*': {
      calls: [
        { keys: 'n'; method: 'HEAD'; form: 'single-scalar'; row: null; source: never },
        { keys: 'n'; method: 'POST'; form: 'single-scalar'; row: null; source: never },
      ]
    }
    // a composite return: one row, its attributes are fact columns
    'f|public|get_address|*': {
      calls: [
        {
          keys: 'id'
          method: 'POST'
          form: 'single-row'
          row: PgrstObject<Address>
          source: { row: PgrstObject<Address>; sources: Ident<'street' | 'city'> }
        },
      ]
    }
    'f|public|get_address|city': {
      calls: [
        {
          keys: 'id'
          method: 'POST'
          form: 'single-row'
          row: PgrstObject<{ city: string | null }>
          source: { row: PgrstObject<Address>; sources: Ident<'street' | 'city'> }
        },
      ]
    }
    // RETURNS TABLE: rows
    'f|public|rank_users|*': {
      calls: [
        {
          keys: 'n'
          method: 'POST'
          form: 'rows'
          row: PgrstObject<{ username: string; msg_count: number }>
          source: {
            row: PgrstObject<{ username: string; msg_count: number }>
            sources: Ident<'username' | 'msg_count'>
          }
        },
      ]
    }
    // each call has its own source
    'f|public|poly_src|*': {
      calls: [
        {
          keys: 'a'
          method: 'POST'
          form: 'rows'
          row: PgrstObject<{ shared: number; only_a: string }>
          source: {
            row: PgrstObject<{ shared: number; only_a: string }>
            sources: Ident<'shared' | 'only_a'>
          }
        },
        {
          keys: 'b'
          method: 'POST'
          form: 'rows'
          row: PgrstObject<{ shared: string }>
          source: { row: PgrstObject<{ shared: string }>; sources: Ident<'shared'> }
        },
      ]
    }
    // distinguishable rows per method; HEAD is a planner error, so a call that can send HEAD is rejected
    'f|public|probe|*': {
      calls: [
        { keys: 'v'; method: 'GET'; form: 'single-scalar'; row: 'get'; source: never },
        { keys: 'v'; method: 'POST'; form: 'single-scalar'; row: 'post'; source: never },
        {
          keys: 'v'
          method: 'HEAD'
          error: 'PGRST202 Could not find the function public.probe(v) in the schema cache (HEAD)'
        },
      ]
    }
    // an optional argument: a call per key set and method
    'f|public|probe_opt|*': {
      calls: [
        { keys: 'a'; method: 'GET'; form: 'single-scalar'; row: 'get-a'; source: never },
        { keys: 'a'; method: 'POST'; form: 'single-scalar'; row: 'post-a'; source: never },
        { keys: 'a' | 'v'; method: 'GET'; form: 'single-scalar'; row: 'get-av'; source: never },
        { keys: 'a' | 'v'; method: 'POST'; form: 'single-scalar'; row: 'post-av'; source: never },
      ]
    }
    // the unnamed jsonb parameter: every method planned, so only the argument check can refuse an operator-looking string under HEAD.
    // The only overload takes the whole POST body, so the mapper prints that call as a signature that allows any key
    'f|public|polymorphic_function_with_unnamed_jsonb|*': {
      calls: [
        { keys: ''; method: 'GET'; form: 'single-scalar'; row: 'get'; source: never },
        { keys: ''; method: 'HEAD'; form: 'single-scalar'; row: 'head'; source: never },
        {
          allowed: string
          method: 'POST'
          form: 'single-scalar'
          row: 'post'
          source: never
        },
      ]
    }
    // seven optional keys: the one call of the signature stands for every subset of them
    'f|public|many_optional|*': {
      calls: [
        {
          allowed: 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g'
          method: 'POST'
          form: 'rows'
          row: PgrstObject<{ id: number }>
          source: { row: PgrstObject<MessageRow>; sources: Ident<MessageFacts> }
        },
      ]
    }
    // one call per method stands for every subset of the optional keys of the signature
    'f|public|sig_fn|*': {
      calls: [
        {
          allowed: 'id' | 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'v'
          method: 'GET'
          form: 'single-scalar'
          row: 'get'
          source: never
        },
        {
          allowed: 'id' | 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'v'
          method: 'HEAD'
          form: 'single-scalar'
          row: 'head'
          source: never
        },
        {
          allowed: 'id' | 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'v'
          method: 'POST'
          form: 'single-scalar'
          row: 'post'
          source: never
        },
      ]
    }
    // reserved keys: planned for every method, the argument check refuses them under GET and HEAD
    'f|public|paged|*': {
      calls: [
        { keys: 'limit'; method: 'GET'; form: 'single-scalar'; row: 'get'; source: never },
        { keys: 'limit'; method: 'POST'; form: 'single-scalar'; row: 'post'; source: never },
      ]
    }
    'f|public|dotted|*': {
      calls: [
        { keys: 'x.order'; method: 'GET'; form: 'single-scalar'; row: 'get'; source: never },
        { keys: 'x.order'; method: 'POST'; form: 'single-scalar'; row: 'post'; source: never },
      ]
    }
    'f|public|selector|*': {
      calls: [
        { keys: 'select'; method: 'GET'; form: 'single-scalar'; row: 'get'; source: never },
        { keys: 'select'; method: 'POST'; form: 'single-scalar'; row: 'post'; source: never },
      ]
    }
    // not reserved: only the last `.`-separated segment counts, and it must be exact
    'f|public|sorted|*': {
      calls: [
        { keys: 'sort_order'; method: 'GET'; form: 'single-scalar'; row: 'get'; source: never },
        { keys: 'sort_order'; method: 'POST'; form: 'single-scalar'; row: 'post'; source: never },
      ]
    }
    'f|public|colors|*': {
      calls: [
        {
          keys: 'color' | 'ordered'
          method: 'GET'
          form: 'single-scalar'
          row: 'get'
          source: never
        },
        {
          keys: 'color' | 'ordered'
          method: 'POST'
          form: 'single-scalar'
          row: 'post'
          source: never
        },
      ]
    }
    'f|public|by_names|*': {
      calls: [
        { keys: 'a'; method: 'POST'; form: 'single-scalar'; row: 'one'; source: never },
        { keys: 'a' | 'b'; method: 'POST'; form: 'single-scalar'; row: 'two'; source: never },
      ]
    }
    'f|public|by_optional|*': {
      calls: [
        { keys: 'c'; method: 'POST'; form: 'single-scalar'; row: 'c'; source: never },
        { keys: 'c' | 'd'; method: 'POST'; form: 'single-scalar'; row: 'cd'; source: never },
        { keys: 'e'; method: 'POST'; form: 'single-scalar'; row: 'e'; source: never },
      ]
    }
    // planned for POST only: the exact method decides, so `{ get: true }` is unplanned
    'f|public|post_only|*': {
      calls: [{ keys: 'n'; method: 'POST'; form: 'single-scalar'; row: 'post'; source: never }]
    }
    // overloads with the same argument names: PostgREST can't choose
    'f|public|postgrest_unresolvable_function|*': {
      calls: [
        {
          keys: 'a'
          method: 'POST'
          error: 'PGRST203 Could not choose the best candidate function between: public.postgrest_unresolvable_function(a => integer), public.postgrest_unresolvable_function(a => text). Hint: Try renaming the parameters or the function itself in the database so function overloading can be resolved'
        },
      ]
    }
    // round 26 (consumer): a union of facts across a reselection, a physical column named like an operand
    'r|public|messages|id, channels(id, slug)': {
      row: PgrstObject<{
        id: number
        channels: PgrstObject<{ id: number; slug: string | null }>
      }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        channels: { path: ['channels']; outputs: [['channels']]; join: 'left'; cardinality: 'one' }
      }
    }
    'r|public|s105_dotted|id, actual:"s105_ref.id", s105_ref(id)': {
      row: PgrstObject<{ id: number; actual: number | null; s105_ref: PgrstObject<{ id: number }> }>
      base: 'inherit'
      sources: { id: 'id'; actual: 's105_ref.id' }
      embeds: {
        s105_ref: {
          path: ['s105_ref']
          outputs: [['s105_ref']]
          join: 'left'
          cardinality: 'one'
        }
      }
    }
    // sets of scalars: `single()` answers the one row, `{ pgrst_scalar: value }`; a projection is unproven
    'f|public|r26w_ints|*': {
      calls: [
        { allowed: never; method: 'POST'; form: 'rows'; row: number; scalar: true; source: never },
      ]
    }
    'f|public|r26w_ints|pgrst_scalar:pgrst_scalar->>missing': {
      calls: [{ allowed: never; method: 'POST'; form: 'rows'; row: unknown; source: never }]
    }
    'f|public|r26w_arrays|*': {
      calls: [
        {
          allowed: never
          method: 'POST'
          form: 'rows'
          row: number[] | null
          scalar: true
          source: never
        },
      ]
    }
    // round 28 (consumer): the embed of a text column named like its operand
    'r|public|s109_dotted|id, s109_ref(id)': {
      row: PgrstObject<{ id: number; s109_ref: PgrstObject<{ id: number }> }>
      base: 'inherit'
      sources: { id: 'id' }
      embeds: {
        s109_ref: {
          path: ['s109_ref']
          outputs: [['s109_ref']]
          join: 'left'
          cardinality: 'one'
        }
      }
    }
    // round 30 (rpc wire): a projection of a set of scalars is unproven, element and one row alike, which a cast of
    // the element does not change (`one` is what `single()` answers)
    'f|public|r26w_ints|pgrst_scalar': {
      calls: [
        {
          allowed: never
          method: 'POST'
          form: 'rows'
          row: unknown
          scalar: true
          one: unknown
          source: never
        },
      ]
    }
    // round 32 (rpc wire): a set of scalars whose element can be NULL
    'f|public|r32w_null_ints|*': {
      calls: [
        {
          allowed: never
          method: 'POST'
          form: 'rows'
          row: number | null
          scalar: true
          source: never
        },
      ]
    }
    // round 34 (types): sets of arrays that hold no NULL, one document that is an array of arrays, the projection of a
    // scalar that is an array (unproven: `unknown`), and a dispatch between a set of integers and one that can be NULL
    'f|public|s115_arrays|*': {
      calls: [
        {
          allowed: never
          method: 'POST'
          form: 'rows'
          row: number[]
          scalar: true
          source: never
        },
      ]
    }
    'f|public|s115_nested|*': {
      calls: [
        { allowed: never; method: 'POST'; form: 'single-scalar'; row: number[][]; source: never },
      ]
    }
    'f|public|int_array_upto|pgrst_scalar': {
      calls: [{ keys: 'n'; method: 'POST'; form: 'single-scalar'; row: unknown; source: never }]
    }
    'f|public|s115_mixed|*': {
      calls: [
        { keys: 'a'; method: 'POST'; form: 'rows'; row: number; scalar: true; source: never },
        { keys: 'b'; method: 'POST'; form: 'single-scalar'; row: number | null; source: never },
      ]
    }
  }

  interface SupabaseOperands {
    // spreads: the operand's embed path is the embed's identity path, not the flattened field
    'r|public|messages|id, ...channels(channel_key:id)|channels.id': {
      type: number
      embed: ['channels']
    }
    'r|public|messages|id, ...channels(channel_key:id)|channels': {
      type: unknown
      embed: ['channels']
      kind: 'embed'
    }
    'r|public|messages|id, ...channels(slug)|channels.id': { type: number; embed: ['channels'] }
    'r|public|messages|id, ...channels(slug)|channels': {
      type: unknown
      embed: ['channels']
      kind: 'embed'
    }
    'r|public|messages|id, ...channels(k:id, channels:slug)|channels': {
      type: unknown
      embed: ['channels']
      kind: 'embed'
    }
    // rpc operands: matched by the same dispatch as the call, value type = union over the possible calls
    'f|public|find_messages|*|channels.id': {
      calls: [
        { keys: 'cid'; method: 'POST'; type: number; embed: ['channels'] },
        { keys: 'cid' | 'search'; method: 'POST'; type: string; embed: ['channels'] },
      ]
    }
    'f|public|find_messages|*|channels.slug': {
      calls: [
        { keys: 'cid'; method: 'POST'; type: string; embed: ['channels'] },
        {
          keys: 'cid' | 'search'
          method: 'POST'
          error: "PGRST108 at `channels`: 'channels' is not an embedded resource in this request."
        },
      ]
    }
    'f|public|find_partial|*|channels.id': {
      calls: [{ keys: 'cid'; method: 'POST'; type: number; embed: ['channels'] }]
    }
    'r|public|messages|id, channels(id)|channels.id': {
      type: number
      embed: ['channels']
    }
    'w|public|messages|id, channels(id)|channels.id': { type: number; embed: ['channels'] }
    // the operands of a write are planned as `w` whichever statement it is
    'w|public|trig_things|id, channels(id)|channels.id': { type: number; embed: ['channels'] }
    'w|public|messages|id, a:channels(id), b:channels(id)|a.id': { type: number; embed: ['a'] }
    'w|public|messages|id, a:channels(id), b:channels(id)|b.id': { type: number; embed: ['b'] }
    'r|public|messages|id, chan:channels(id)|chan': {
      type: unknown
      embed: ['chan']
      kind: 'embed'
    }
    'r|public|messages|id, chan:channels(id)|chan.id': { type: number; embed: ['chan'] }
    'r|public|messages|id, a:channels(id)|channels.id': { type: number; embed: ['a'] }
    'r|public|messages|id, b:channels(id)|channels.id': { type: number; embed: ['b'] }
    'r|public|users|username, messages(id, channels(id))|messages.channels.id': {
      type: number
      embed: ['messages', 'channels']
    }
    'r|public|users|username, messages(id, channels(id))|messages.id': {
      type: number
      embed: ['messages']
    }
    'r|public|users|username, ...messages(channels(id))|messages.channels.id': {
      type: number
      embed: ['messages', 'channels']
    }
    'r|public|users|username, ...messages(channels(channel_details(channels(id))))|messages.channels.channel_details.channels.id': {
      type: number
      embed: ['messages', 'channels', 'channel_details', 'channels']
    }
    'r|public|users|username, messages(channels(id)), ...messages(channels(id))|messages.channels.id': {
      type: number
      embed: ['messages', 'channels']
    }
    'r|public|users|username, ...messages(channels(id))|messages.channels': {
      type: unknown
      embed: ['messages', 'channels']
      kind: 'embed'
    }
    'r|public|messages|id, channels(id, channel_details(id))|channels.channel_details.id': {
      type: number
      embed: ['channels', 'channel_details']
    }
    // an embed filter: the mapper names the tested embed itself
    'r|public|messages|id, channels(id, channel_details(id))|channels.channel_details': {
      type: unknown
      embed: ['channels', 'channel_details']
      kind: 'embed'
    }
    // the embed filter under an alias: the operand names the resolved embed, not the string the filter wrote
    'r|public|messages|id, c:channels(id, channel_details(id))|channels.channel_details': {
      type: unknown
      embed: ['c', 'channel_details']
      kind: 'embed'
    }
    'r|public|messages|id, channels(id, channel_details!inner(id))|channels.channel_details.id': {
      type: number
      embed: ['channels', 'channel_details']
    }
    'r|public|users|username, messages(id, channels!inner(id))|messages.channels.id': {
      type: number
      embed: ['messages', 'channels']
    }
    // the embed itself (`.not('channels', 'is', null)`)
    'r|public|messages|id, channels(id)|channels': {
      type: unknown
      embed: ['channels']
      kind: 'embed'
    }
    'r|public|messages|id, channels!inner(id)|channels.id': {
      type: number
      embed: ['channels']
    }
    // the embed isn't in the select
    'r|public|messages|id|channels.id': {
      error: "PGRST108 at `channels`: 'channels' is not an embedded resource in this request. Hint: add channels(...) to the select."
    }
    // round 24: the legacy name `channels` answers to both aliases; the operand resolves it in its own select
    'r|public|messages|id, a:channels(id, channel_details(id)), b:channels(id, channel_details(id))|channels.channel_details': {
      type: unknown
      embed: ['a', 'channel_details']
      kind: 'embed'
    }
    'r|public|messages|id, a:channels(id, channel_details(id)), b:channels(id, channel_details(id))|b.channel_details.id': {
      type: number
      embed: ['b', 'channel_details']
    }
    'r|public|messages|id, b:channels(id, channel_details(id)), a:channels(id, channel_details(id))|channels.channel_details': {
      type: unknown
      embed: ['b', 'channel_details']
      kind: 'embed'
    }
    // the embed `message` shadows the column `message` of the row: the null test is the embed's
    'r|public|messages|id, actual:message, message:channels(id)|message': {
      type: unknown
      embed: ['message']
      kind: 'embed'
    }
    'r|public|messages|id, channels(id), users(username, channels:messages(id))|channels.id': {
      type: number
      embed: ['channels']
    }
    // round 25: the legacy name `channels`, and the child that one of its parents has as an embed and the other as a column
    'r|public|messages|id, a:channels(id, slug:channel_details(id)), b:channels(id)|channels.slug': {
      type: unknown
      embed: ['a', 'slug']
      kind: 'embed'
    }
    'r|public|messages|id, a:channels(id, slug:channel_details(id)), b:channels(id)|b.id': {
      type: number
      embed: ['b']
    }
    'r|public|messages|id, a:channels(id, channel_details(id)), b:channels(id, channel_details())|channels.channel_details': {
      type: unknown
      embed: ['a', 'channel_details']
      kind: 'embed'
    }
    'r|public|messages|id, a:channels(id, channel_details(id)), b:channels(id, channel_details())|b.id': {
      type: number
      embed: ['b']
    }
    'r|public|messages|id, a:channels(), channels:users(username, messages(id))|channels.messages.id': {
      type: number
      embed: ['channels', 'messages']
    }
    'order@channels|r|public|messages|id, a:channels(), channels:users(username, messages(id))|slug': {
      ok: true
    }
    'r|public|channels|id, actual:slug, slug:channel_details()|slug': {
      type: unknown
      embed: ['slug']
      kind: 'embed'
    }
    'order@channels|r|public|messages|id, a:channels(id), b:channels(id)|slug': { ok: true }
    // `.order()` columns are planned as orders, apart from filter operands
    'order|r|public|messages|id, channels(id)|channels(id)': { ok: true }
    'order|r|public|messages|id, channels(id)|channels.id': {
      error: 'PGRST100: "failed to parse order (channels.id.asc)" (line 1, column 10)'
    }
    'order|r|public|messages|id|channels(id)': {
      error: "PGRST108: 'channels' is not an embedded resource in this request Hint: Verify that 'channels' is included in the 'select' query parameter."
    }
    'order|r|public|messages|id|channels.id': {
      error: 'PGRST100: "failed to parse order (channels.id.asc)" (line 1, column 10)'
    }
    'order|r|public|users|username, messages(id, channels(id))|messages(id)': {
      error: "PGRST118: A related order on 'messages' is not possible. Hint: 'users' and 'messages' do not form a many-to-one or one-to-one relationship."
    }
    // the column of an order through a single literal `referencedTable` is the embed's: `order@${table}|`, so it
    // can't meet a root order column of the same name
    'order@channels|r|public|messages|id, channels(id)|id': { ok: true }
    'order@channels|r|public|messages|id, channels(id)|slug': { ok: true }
    'order@channels|r|public|messages|id, channels(id)|message': {
      error: 'unresolved order column `message`: no column or computed field message on public.channels'
    }
    'order@channels|r|public|messages|id|id': {
      error: "PGRST108: 'channels' is not an embedded resource in this request Hint: Verify that 'channels' is included in the 'select' query parameter."
    }
    'order@messages|r|public|users|username, messages(id, channels(id))|message': { ok: true }
    'order@messages|r|public|users|username, messages(id, channels(id))|slug': {
      error: 'unresolved order column `slug`: no column or computed field slug on public.messages'
    }
    'order@messages.channels|r|public|users|username, messages(id, channels(id))|slug': { ok: true }
    'order@messages.channels|r|public|users|username, messages(id, channels(id))|message': {
      error: 'unresolved order column `message`: no column or computed field message on public.channels'
    }
    // a set-returning computed field (`srf`) ordering an embed removes the embed's row when its set is empty
    // (`removes`); the same field orders the root without removing anything
    'order|r|public|messages|id, channels(id)|id': { ok: true }
    'order|r|public|messages|id, channels(id)|srf': { ok: true }
    'order@channels|r|public|messages|id, channels(id)|srf': { ok: true; removes: true }
    'order@channels|r|public|messages|id, c:channels(id, channel_details(id))|srf': {
      ok: true
      removes: true
    }
    'order@c|r|public|messages|id, c:channels(id, channel_details(id))|srf': {
      ok: true
      removes: true
    }
    'order@channels|r|public|messages|id, c:channels(id, channel_details(id))|slug': { ok: true }
    'order@channels.channel_details|r|public|messages|id, channels(id, channel_details!inner(id))|srf': {
      ok: true
      removes: true
    }
    // an order through a `referencedTable` on an rpc or a mutation builder: `*` is the select it carries before its
    // `.select()`, which the mapper doesn't plan (the entries at `*` are here to show that the type doesn't read them)
    'order@channels|f|public|get_user_messages|*|nope': {
      calls: [{ keys: 'user_name'; method: 'POST'; error: 'read before the select is set' }]
    }
    'order@channels|f|public|get_user_messages|id|nope': {
      calls: [
        {
          keys: 'user_name'
          method: 'POST'
          error: "PGRST108: 'channels' is not an embedded resource in this request"
        },
      ]
    }
    'order@channels|r|public|messages|*|id': {
      error: "PGRST108: 'channels' is not an embedded resource in this request"
    }
    'order@channels|w|public|messages|*|nope': { error: 'read before the select is set' }
    'order@channels|w|public|messages|id, channels(id)|id': { ok: true }
    'order@channels|w|public|messages|id, channels(id)|nope': {
      error: 'unresolved order column `nope`: no column or computed field nope on public.channels'
    }
    // the operands of the JSON paths above: `expr` is the expression a fact is about, `jnull` whether a `->` path can hold
    // a JSON null (a `->>` path has none)
    'r|public|users|username, a:data->theme, t:data->>theme, v:data->value, w:data->>value, l:data->list->0->>x, k:data->"0"->>x|data->theme': {
      type: PgrstJson<SettingsColumn, [{ op: '->'; key: 'theme' }]>
      expr: "\u0000data->'theme'"
      jnull: PgrstJsonNull<SettingsColumn, [{ op: '->'; key: 'theme' }]>
    }
    'r|public|users|username, a:data->theme, t:data->>theme, v:data->value, w:data->>value, l:data->list->0->>x, k:data->"0"->>x|data->>theme': {
      type: PgrstJsonText<SettingsColumn, [{ op: '->>'; key: 'theme' }]>
      expr: "\u0000data->>'theme'"
    }
    'r|public|users|username, a:data->theme, t:data->>theme, v:data->value, w:data->>value, l:data->list->0->>x, k:data->"0"->>x|data->value': {
      type: PgrstJson<SettingsColumn, [{ op: '->'; key: 'value' }]>
      expr: "\u0000data->'value'"
      jnull: PgrstJsonNull<SettingsColumn, [{ op: '->'; key: 'value' }]>
    }
    'r|public|users|username, a:data->theme, t:data->>theme, v:data->value, w:data->>value, l:data->list->0->>x, k:data->"0"->>x|data->>value': {
      type: PgrstJsonText<SettingsColumn, [{ op: '->>'; key: 'value' }]>
      expr: "\u0000data->>'value'"
    }
    'r|public|users|username, a:data->theme, t:data->>theme, v:data->value, w:data->>value, l:data->list->0->>x, k:data->"0"->>x|data->list->0->>x': {
      type: PgrstJsonText<
        SettingsColumn,
        [{ op: '->'; key: 'list' }, { op: '->'; index: 0 }, { op: '->>'; key: 'x' }]
      >
      expr: "\u0000data->'list'->0->>'x'"
    }
    'r|public|users|username, a:data->theme, t:data->>theme, v:data->value, w:data->>value, l:data->list->0->>x, k:data->"0"->>x|data->"0"->>x': {
      type: PgrstJsonText<SettingsColumn, [{ op: '->'; key: '0' }, { op: '->>'; key: 'x' }]>
      expr: "\u0000data->'0'->>'x'"
    }
    // same JSON path operand on a root column
    'r|public|users|username, data|data->theme': { type: string }
    // round 26 (consumer): a cast of an embed's column
    'r|public|messages|id, channels(id)|channels.id::text': { type: string; embed: ['channels'] }
  }
}

export {}
