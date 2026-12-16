import type { PostgrestClient } from '../../../src/index'
import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'
declare const cols: string

// The generated entries describe the Database the generated file declares (the one `SupabaseDatabase` carries the brand
// of). A client over any other Database, whose relations may share names with the planned ones, isn't looked up in
// them: it reads its own Database's types, and the strict policy doesn't apply to it. This file runs under both
// policies, so none of its chains may be rejected.
type ForeignRow = { username: number; other: string }
type Foreign = {
  public: {
    Tables: {
      // the planned database has `public.users` too, and `username` and `username, other` there are different
      users: {
        Row: ForeignRow
        Insert: { username: number; other?: string }
        Update: { username?: number; other?: string }
        Relationships: []
      }
    }
    Views: {}
    Functions: {
      // the planned database has `get_status` too, taking a string and answering a status
      get_status: { Args: { name_param: number }; Returns: number }
      get_online_users: { Args: Record<string, never>; Returns: ForeignRow[] }
    }
  }
}
declare const foreign: PostgrestClient<Foreign>

// A symbol key of another origin whose value is `true` is not the brand: only the generated database's own key is
declare const tenant: unique symbol
type Other = Foreign & { readonly [tenant]: true }
declare const other: PostgrestClient<Other>
const k1 = other.from('users').select('username')
type _k1 = Expect<Equal<Data<typeof k1>, { username: number }[]>>
const k2 = other.from('users').select('username, other')
type _k2 = Expect<Equal<Data<typeof k2>, ForeignRow[]>>
const k3 = other.rpc('get_status', { name_param: 1 })
type _k3 = Expect<Equal<Data<typeof k3>, number>>

// ---- a select the planned database has an entry for reads the foreign Row
const a1 = foreign.from('users').select('username')
type _a1 = Expect<Equal<Data<typeof a1>, { username: number }[]>>
const a2 = foreign.from('users').select()
type _a2 = Expect<Equal<Data<typeof a2>, ForeignRow[]>>
const a3 = foreign.from('users').select('*')
type _a3 = Expect<Equal<Data<typeof a3>, ForeignRow[]>>
const a4 = foreign.from('users').select('username, other')
type _a4 = Expect<Equal<Data<typeof a4>, ForeignRow[]>>
// ... one with an alias or an embed is its plain columns next to `any` keys
const a5 = foreign.from('users').select('username, mine:other, tags(id)')
type _a5 = Expect<Equal<Data<typeof a5>, ({ username: number } & { [k: string]: any })[]>>
const a6 = foreign.from('users').select('username').single()
type _a6 = Expect<Equal<Data<typeof a6>, { username: number }>>
// ... a select that isn't a literal is unknown
const a7 = foreign.from('users').select(cols)
type _a7 = Expect<Equal<Data<typeof a7>, unknown[]>>
// ... a select the planned database has no entry for is the same
const a8 = foreign.from('users').select('other')
type _a8 = Expect<Equal<Data<typeof a8>, { other: string }[]>>

// ---- mutations
const m1 = foreign.from('users').insert({ username: 1 }).select('username')
type _m1 = Expect<Equal<Data<typeof m1>, { username: number }[]>>
const m2 = foreign.from('users').update({ other: 'x' }).eq('username', 1).select('username')
type _m2 = Expect<Equal<Data<typeof m2>, { username: number }[]>>
const m3 = foreign.from('users').delete().eq('username', 1).select(cols)
type _m3 = Expect<Equal<Data<typeof m3>, unknown[]>>

// ---- filters and order read the foreign Row
foreign.from('users').select('username').eq('username', 1).gt('username', 2).order('username')
foreign.from('users').select('username, tags(id)').eq('tags.id', 1).order('tags(id)')
foreign.from('users').select('username').match({ username: 1 })

// ---- rpc
const r1 = foreign.rpc('get_status', { name_param: 1 })
type _r1 = Expect<Equal<Data<typeof r1>, number>>
const r2 = foreign.rpc('get_online_users')
type _r2 = Expect<Equal<Data<typeof r2>, ForeignRow[]>>
const r3 = foreign.rpc('get_online_users').select('username')
type _r3 = Expect<Equal<Data<typeof r3>, { username: number }[]>>
const r4 = foreign.rpc('get_online_users').select(cols)
type _r4 = Expect<Equal<Data<typeof r4>, unknown[]>>

// ---- the planned database is still planned, and the untyped client is untouched
const p1 = supabase.from('users').select('username')
type _p1 = Expect<Equal<Data<typeof p1>, { username: string }[]>>
const p2 = supabase.rpc('get_status', { name_param: 'x' })
type _p2 = Expect<Equal<Data<typeof p2>, 'ONLINE' | 'OFFLINE' | null>>
declare const untyped: PostgrestClient<any>
const u1 = untyped.from('users').select('username')
type _u1 = Expect<Equal<Data<typeof u1>, any[]>>

// ---- the brand is type-only: the declared tables are still reached through the Database
type _b1 = Expect<
  Equal<keyof SupabaseDatabase['public']['Tables'] extends never ? false : true, true>
>
type _b2 = Expect<Equal<SupabaseDatabase['public']['Tables']['users']['Row']['username'], string>>
