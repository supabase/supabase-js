import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'

type Wide = { id: number; channels: { id: number } | null }[]

// ---- F11: a character that has a case but is not a letter (a circled symbol) is not an identifier character: the
// request keeps the path it read before it, so the limit reaches `channels`
const circled = supabase
  .from('messages')
  .select('id, channels(id)')
  .limit(0, { referencedTable: 'channels.channel_detailsⒶ' })
type _66a = Expect<Equal<Data<typeof circled>, Wide>>
// a letter outside ASCII is one for PostgREST, but is not recognised: the name widens all
const accented = supabase
  .from('messages')
  .select('id, channels(id)')
  .limit(0, { referencedTable: 'channels.channel_detailsé' })
type _66b = Expect<Equal<Data<typeof accented>, Wide>>

// ---- F12: the filter on a name spelled like an embed's operand tests the embed, whose `id` is an integer, not the text
// column of that name
const embedEq = supabase.from('s109_dotted').select('id, s109_ref(id)').eq('s109_ref.id', -1)
type _66c = Expect<Equal<Data<typeof embedEq>, { id: number; s109_ref: { id: number } | null }[]>>
const embedMatch = supabase
  .from('s109_dotted')
  .select('id, s109_ref(id)')
  .match({ 's109_ref.id': -1 })
type _66d = Expect<
  Equal<Data<typeof embedMatch>, { id: number; s109_ref: { id: number } | null }[]>
>
// controls: a plain column still takes the value of its own type
supabase.from('s109_dotted').select('id, s109_ref(id)').eq('id', 1)
// @ts-expect-error Argument of type 'string' is not assignable to parameter of type 'number'.
supabase.from('s109_dotted').select('id, s109_ref(id)').eq('id', 'x')
