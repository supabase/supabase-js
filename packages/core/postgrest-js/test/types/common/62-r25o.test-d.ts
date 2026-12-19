import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'

// ---- F4: the embed a legacy name resolves to is decided by the request, at every segment of the path
// `.not('channels.slug', 'is', null)` is resolved against the select alone (`a.slug`, an embed test), and the filter on
// `b.id` moves `b` first: `channels` is then `b`, whose `slug` is an ordinary column. The name of the child has one
// candidate, the name of its parent has two: nothing is proven present, and both parents are widened.
const parents = supabase
  .from('messages')
  .select('id, a:channels(id, slug:channel_details(id)), b:channels(id)')
  .not('channels.slug', 'is', null)
  .eq('b.id', 3)
type _62a = Expect<
  Equal<
    Data<typeof parents>,
    {
      id: number
      a: { id: number; slug: { id: number } | null } | null
      b: { id: number } | null
    }[]
  >
>

// the same test with no other filter: the request keeps the order of the select, but `.eq('b.id', 3)` may come later
const parentsAlone = supabase
  .from('messages')
  .select('id, a:channels(id, slug:channel_details(id)), b:channels(id)')
  .not('channels.slug', 'is', null)
type _62b = Expect<
  Equal<
    Data<typeof parentsAlone>,
    {
      id: number
      a: { id: number; slug: { id: number } | null } | null
      b: { id: number } | null
    }[]
  >
>

// an embed that outputs nothing (`channel_details()`) is a candidate too: it is in the metadata, with no outputs
const emptyChild = supabase
  .from('messages')
  .select('id, a:channels(id, channel_details(id)), b:channels(id, channel_details())')
  .not('channels.channel_details', 'is', null)
  .eq('b.id', 3)
type _62c = Expect<
  Equal<
    Data<typeof emptyChild>,
    {
      id: number
      a: { id: number; channel_details: { id: number } | null } | null
      b: { id: number } | null
    }[]
  >
>

// an order checked against an empty `a:channels()` can be bound to `channels:users(...)` by the request (the filter on
// the users' messages moves it first): the embed is not proven to keep its rows
const emptyOrder = supabase
  .from('messages')
  .select('id, a:channels(), channels:users(username, messages(id))')
  .order('slug', { referencedTable: 'channels' })
type _62d = Expect<
  Equal<
    Data<typeof emptyOrder>,
    { id: number; channels: { username: string; messages: { id: number }[] } | null }[]
  >
>

// ---- F5: an embed named like a column shadows it for a null test, whether or not the operand was planned
// (a builder that left the function that wrote its select has no entry for its operand)
const shadowed = supabase
  .from('channels')
  .select('id, actual:slug, slug:channel_details(id)')
  .not('slug', 'is', null)
type _62e = Expect<
  Equal<Data<typeof shadowed>, { id: number; actual: string | null; slug: { id: number } }[]>
>
const shadowedIs = supabase
  .from('channels')
  .select('id, actual:slug, slug:channel_details(id)')
  .is('slug', null)
type _62f = Expect<
  Equal<Data<typeof shadowedIs>, { id: number; actual: string | null; slug: { id: number } }[]>
>
// the empty embed is a shadow too
const shadowedEmpty = supabase
  .from('channels')
  .select('id, actual:slug, slug:channel_details()')
  .not('slug', 'is', null)
type _62g = Expect<Equal<Data<typeof shadowedEmpty>, { id: number; actual: string | null }[]>>

// a column nothing shadows keeps its proof
const plain = supabase.from('channels').select('id, actual:slug').not('slug', 'is', null)
type _62h = Expect<Equal<Data<typeof plain>, { id: number; actual: string }[]>>

// a column named like a request parameter is never filtered: PostgREST reads `limit=not.is.null` as a range (a
// null test, an equality, whatever the operator is)
const limited = supabase
  .from('reserved_names')
  .select('id, limit, offset, select')
  .not('limit', 'is', null)
  .not('select', 'is', null)
  .eq('offset', 'a')
type _62i = Expect<
  Equal<
    Data<typeof limited>,
    { id: number; limit: string | null; offset: 'a' | 'b' | null; select: string | null }[]
  >
>
const nulled = supabase.from('reserved_names').select('id, limit, offset, select').is('limit', null)
type _62j = Expect<
  Equal<
    Data<typeof nulled>,
    { id: number; limit: string | null; offset: 'a' | 'b' | null; select: string | null }[]
  >
>

// ---- F10: PostgREST reads the prefix of a path it can parse: a path with other syntax names an embed that is not the
// one the planner looks for
const bang = supabase
  .from('messages')
  .select('id, channels(id)')
  .limit(0, { referencedTable: 'channels.channel_details!inner' })
type _62k = Expect<Equal<Data<typeof bang>, { id: number; channels: { id: number } | null }[]>>
const cast = supabase
  .from('messages')
  .select('id, channels(id)')
  .filter('id::text.extra', 'eq', -1, { referencedTable: 'channels' })
type _62l = Expect<Equal<Data<typeof cast>, { id: number; channels: { id: number } | null }[]>>
