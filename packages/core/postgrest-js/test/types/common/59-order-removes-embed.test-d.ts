import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'

// an order by a set-returning computed field of an embed (`srf`: the generated entry says `removes`) removes the row of
// the embed when its set is empty, so the embed can be null (the field is not a column of the fixture's tables, the
// entries stand for what the generator prints for one)
const removed = supabase
  .from('messages')
  .select('id, channels(id)')
  .order('srf', { referencedTable: 'channels' })
type _59a = Expect<Equal<Data<typeof removed>, { id: number; channels: { id: number } | null }[]>>

// the deprecated name takes the same path
const removedForeign = supabase
  .from('messages')
  .select('id, channels(id)')
  .order('srf', { foreignTable: 'channels' })
type _59b = Expect<
  Equal<Data<typeof removedForeign>, { id: number; channels: { id: number } | null }[]>
>

// a column of the embed removes nothing
const column = supabase
  .from('messages')
  .select('id, channels(id)')
  .order('slug', { referencedTable: 'channels' })
type _59c = Expect<Equal<Data<typeof column>, { id: number; channels: { id: number } }[]>>

// the order of the root removes no embed, whatever it orders by
const root = supabase.from('messages').select('id, channels(id)').order('srf')
type _59d = Expect<Equal<Data<typeof root>, { id: number; channels: { id: number } }[]>>
const rootColumn = supabase.from('messages').select('id, channels(id)').order('id')
type _59e = Expect<Equal<Data<typeof rootColumn>, { id: number; channels: { id: number } }[]>>

// the embed is found by its resolved path: the alias, or the relation it embeds
const aliased = supabase
  .from('messages')
  .select('id, c:channels(id, channel_details(id))')
  .order('srf', { referencedTable: 'c' })
type _59f = Expect<
  Equal<
    Data<typeof aliased>,
    { id: number; c: { id: number; channel_details: { id: number } } | null }[]
  >
>
const byRelation = supabase
  .from('messages')
  .select('id, c:channels(id, channel_details(id))')
  .order('srf', { referencedTable: 'channels' })
type _59g = Expect<
  Equal<
    Data<typeof byRelation>,
    { id: number; c: { id: number; channel_details: { id: number } } | null }[]
  >
>
// ... and a column of the same embed still removes nothing
const byRelationColumn = supabase
  .from('messages')
  .select('id, c:channels(id, channel_details(id))')
  .order('slug', { referencedTable: 'channels' })
type _59h = Expect<
  Equal<
    Data<typeof byRelationColumn>,
    { id: number; c: { id: number; channel_details: { id: number } } }[]
  >
>

// the walk goes up through an `!inner` join: removing the inner row removes its parent, the nearest left-joined embed
const inner = supabase
  .from('messages')
  .select('id, channels(id, channel_details!inner(id))')
  .order('srf', { referencedTable: 'channels.channel_details' })
type _59i = Expect<
  Equal<
    Data<typeof inner>,
    { id: number; channels: { id: number; channel_details: { id: number } } | null }[]
  >
>

// the fact survives the filters and the modifiers that come after the order
const later = supabase
  .from('messages')
  .select('id, channels(id)')
  .order('srf', { referencedTable: 'channels' })
  .eq('id', 1)
  .limit(1)
type _59j = Expect<Equal<Data<typeof later>, { id: number; channels: { id: number } | null }[]>>
