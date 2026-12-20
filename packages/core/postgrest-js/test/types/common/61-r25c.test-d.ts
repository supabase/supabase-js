import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'

// ---- F2: a select alone can remove the one row of a call that answers with one
// `get_address` answers with one row. A projection (an inner embed, an empty embed, or an accepted set-returning item
// at the root) can remove it, and the response is then a JSON `null`. The bare call and `*` cannot.
// Precision loss: whether a projection removes the row is not known, so every projection but `*` may.
const bare = supabase.rpc('get_address', { id: 1 })
type _61a = Expect<Equal<Data<typeof bare>, { street: string | null; city: string | null }>>
const star = supabase.rpc('get_address', { id: 1 }).select('*')
type _61b = Expect<Equal<Data<typeof star>, { street: string | null; city: string | null }>>
const none = supabase.rpc('get_address', { id: 1 }).select()
type _61c = Expect<Equal<Data<typeof none>, { street: string | null; city: string | null }>>
const projected = supabase.rpc('get_address', { id: 1 }).select('city')
type _61d = Expect<Equal<Data<typeof projected>, { city: string | null } | null>>
const singled = supabase.rpc('get_address', { id: 1 }).select('city').single()
type _61f = Expect<Equal<Data<typeof singled>, { city: string | null } | null>>
// a set-returning call has no one row to remove
const rows = supabase.rpc('get_user_messages', { user_name: 'x' }).select('id')
type _61g = Expect<Equal<Data<typeof rows>, { id: number }[]>>
// a table read never answers `null` for a select
const table = supabase.from('users').select('username')
type _61h = Expect<Equal<Data<typeof table>, { username: string }[]>>

// ---- F9: a filter keeps the cardinality of a definitely-many call, and its builder type
type RankedQuery = ReturnType<typeof rankedQuery>
declare function rankedQuery(): ReturnType<typeof supabase.rpc<'rank_users', { n: number }>>
async function rankedOf(b: RankedQuery) {
  const { data } = await b
  return data
}
rankedOf(supabase.rpc('rank_users', { n: 3 }).eq('username', 'x'))
rankedOf(supabase.rpc('rank_users', { n: 3 }).limit(1).order('username'))
const filteredRows = supabase.rpc('rank_users', { n: 3 }).eq('username', 'x')
type _61i = Expect<Equal<Data<typeof filteredRows>, { username: string; msg_count: number }[]>>
// a single-result call may answer `null` after a filter
const filtered = supabase.rpc('get_address', { id: 1 }).eq('street', 'x')
type _61j = Expect<
  Equal<Data<typeof filtered>, { street: string | null; city: string | null } | null>
>

// explain() and geojson() answer with the plan or the collection, which a filter cannot turn into `null`
const plan = supabase.rpc('get_address', { id: 1 }).eq('street', 'x').explain({ format: 'json' })
type _61k = Expect<Equal<null extends Data<typeof plan> ? true : false, false>>
const geo = supabase.rpc('get_address', { id: 1 }).eq('street', 'x').geojson()
type _61l = Expect<Equal<null extends Data<typeof geo> ? true : false, false>>

// mixed cardinality (a call that is a set, another that is one value): the filter may remove the one value
declare const pick: { a: string } | { b: number }
const mixed = supabase.rpc('poly_mixed', pick).limit(1)
type _61m = Expect<Equal<Data<typeof mixed>, { a_id: number }[] | string | null>>
