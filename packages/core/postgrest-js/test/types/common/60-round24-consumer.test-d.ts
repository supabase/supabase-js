import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'

// ---- F3: an order through a `referencedTable` keeps its presence across a select
// An order before the `.select()` of a mutation is not checked against any embed (the select is still to come), and an
// order checked against one select can name another embed under the next: neither is proof that the order removes no
// row, so the embed the later select names is widened.
const unchecked = supabase
  .from('messages')
  .update({ message: 'x' })
  .eq('id', 1)
  .order('srf', { referencedTable: 'channels' })
  .select('id, channels(id)')
type _60a = Expect<Equal<Data<typeof unchecked>, { id: number; channels: { id: number } | null }[]>>

// an order checked against a dynamic select is not checked either
declare const dynamic: string
const dynamicSelect = supabase
  .from('messages')
  .select(dynamic)
  .order('srf', { referencedTable: 'channels' })
  .select('id, channels(id)')
type _60b = Expect<
  Equal<Data<typeof dynamicSelect>, { id: number; channels: { id: number } | null }[]>
>

// an order that was checked (a column of the embed removes no row) is only that under the select it was checked
// against: the next select can bind `chan` to another relation
const verified = supabase
  .from('messages')
  .select('id, channels(id)')
  .order('slug', { referencedTable: 'channels' })
type _60c = Expect<Equal<Data<typeof verified>, { id: number; channels: { id: number } }[]>>
const reselected = supabase
  .from('messages')
  .select('id, channels(id)')
  .order('slug', { referencedTable: 'channels' })
  .select('id, chan:channels(id)')
type _60d = Expect<Equal<Data<typeof reselected>, { id: number; chan: { id: number } | null }[]>>

// ---- F4: a legacy target name that two embeds answer to
// `.not('channels.channel_details', 'is', null)` is resolved against the select alone (`a`), and the request can
// resolve it to `b` (the filter on `b.channel_details` moves `b` to the front): every embed it may name is widened, and
// none is proven present
const aliases = supabase
  .from('messages')
  .select('id, a:channels(id, channel_details(id)), b:channels(id, channel_details(id))')
  .not('channels.channel_details', 'is', null)
  .eq('b.channel_details.id', -1)
type Both = { id: number; channel_details: { id: number } | null } | null
type _60e = Expect<Equal<Data<typeof aliases>, { id: number; a: Both; b: Both }[]>>

// the same for a union of two selects that order the aliases both ways
declare const either:
  | 'id, a:channels(id, channel_details(id)), b:channels(id, channel_details(id))'
  | 'id, b:channels(id, channel_details(id)), a:channels(id, channel_details(id))'
const eitherSelect = supabase
  .from('messages')
  .select(either)
  .not('channels.channel_details', 'is', null)
// (the two members are the same row: one type per select string)
type Mutual<X, Y> = [X] extends [Y] ? ([Y] extends [X] ? true : false) : false
type _60f = Expect<Mutual<Data<typeof eitherSelect>, { id: number; a: Both; b: Both }[]>>

// an order that removes no row of the embed it was checked against may name the other under the same legacy name
const ambiguousOrder = supabase
  .from('messages')
  .select('id, a:channels(id), b:channels(id)')
  .order('slug', { referencedTable: 'channels' })
type _60g = Expect<
  Equal<
    Data<typeof ambiguousOrder>,
    { id: number; a: { id: number } | null; b: { id: number } | null }[]
  >
>

// ---- F5: an rpc that answers with one row answers `null` when a filter, a range or a limit removes it
const address = supabase.rpc('get_address', { id: 1 })
const addressEq = supabase.rpc('get_address', { id: 1 }).eq('city', 'x')
type _60h = Expect<Equal<Data<typeof addressEq>, Data<typeof address> | null>>
const addressSingle = supabase.rpc('get_address', { id: 1 }).eq('city', 'x').single()
type _60i = Expect<Equal<Data<typeof addressSingle>, Data<typeof address> | null>>
const addressSelect = supabase.rpc('get_address', { id: 1 }).eq('city', 'x').select()
type _60j = Expect<Equal<Data<typeof addressSelect>, Data<typeof address> | null>>
// a scalar the tracer proved never NULL still loses its row to a range
const count = supabase.rpc('proven_count')
const countRange = supabase.rpc('proven_count').range(1, 2)
type _60k = Expect<Equal<Data<typeof count>, number>>
type _60l = Expect<Equal<Data<typeof countRange>, number | null>>
const countLimit = supabase.rpc('proven_count').limit(0)
type _60m = Expect<Equal<Data<typeof countLimit>, number | null>>
// a call that returns rows answers with the rows left
const rows = supabase.rpc('get_user_messages', { user_name: 'x' }).eq('id', 1)
type _60n = Expect<Equal<null extends Data<typeof rows> ? true : false, false>>

// ---- F11: an embed named like a column of the row takes the null test of the column
const shadowed = supabase
  .from('messages')
  .select('id, actual:message, message:channels(id)')
  .not('message', 'is', null)
type _60o = Expect<
  Equal<Data<typeof shadowed>, { id: number; actual: string | null; message: { id: number } }[]>
>
const shadowedLater = supabase
  .from('messages')
  .select('id, actual:message')
  .not('message', 'is', null)
  .select('id, actual:message, message:channels(id)')
type _60p = Expect<
  Equal<
    Data<typeof shadowedLater>,
    { id: number; actual: string | null; message: { id: number } }[]
  >
>
// without an embed of that name the null test of the column still narrows it
const plain = supabase.from('messages').select('id, actual:message').not('message', 'is', null)
type _60q = Expect<Equal<Data<typeof plain>, { id: number; actual: string }[]>>

// ---- F13: an option bag that may be absent filters the root or the embed
declare const maybeUsers: { referencedTable: 'users' } | undefined
const filterOpts = supabase
  .from('messages')
  .select('id, channels(id), users(username, channels:messages(id))')
  .filter('channels.id', 'eq', -1, maybeUsers)
type _60r = Expect<
  Equal<
    Data<typeof filterOpts>,
    {
      id: number
      channels: { id: number } | null
      users: { username: string; channels: { id: number }[] }
    }[]
  >
>
const orOpts = supabase
  .from('messages')
  .select('id, channels(id), users(username, channels:messages(id))')
  .or([{ column: 'channels.id', operator: 'eq', value: -1 }], maybeUsers)
// (the bag names `users` too, and an `or` group on the embed removes its row)
type _60s = Expect<
  Equal<
    Data<typeof orOpts>,
    {
      id: number
      channels: { id: number } | null
      users: { username: string; channels: { id: number }[] } | null
    }[]
  >
>

// ---- F14: a referenced path PostgREST reads differently from the planner is widened
// the padding around the dash is dropped (`a - b` reaches `a-b`)
const padded = supabase
  .from('messages')
  .select('id, a-b:channels(id)')
  .limit(0, { referencedTable: 'a - b' })
type _60t = Expect<Equal<Data<typeof padded>, { id: number; 'a-b': { id: number } | null }[]>>
// a `not` segment is the negation of the group, the embed is the path without it
const negated = supabase
  .from('messages')
  .select('id, channels(id)')
  .or('id.eq.1', { referencedTable: 'channels.not' })
type _60u = Expect<Equal<Data<typeof negated>, { id: number; channels: { id: number } | null }[]>>
