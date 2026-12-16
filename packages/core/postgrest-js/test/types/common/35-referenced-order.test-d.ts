import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'
declare const table: string
declare const tables: 'channels' | 'messages'
declare const maybe: { referencedTable?: 'channels' }
declare const maybeFoo: { referencedTable?: string; ascending?: boolean }
declare const absent: { referencedTable: 'channels' } | undefined
declare const none: undefined
declare const flag: boolean

// the column of an order through a single literal `referencedTable` is checked against that embed, as `.order(column)`
// is against the root: `slug` is a column of channels, not of messages, and `message` the other way around
const ok = supabase
  .from('messages')
  .select('id, channels(id)')
  .order('slug', { referencedTable: 'channels' })
type _35a = Expect<Equal<Data<typeof ok>, { id: number; channels: { id: number } }[]>>
supabase.from('messages').select('id, channels(id)').order('id', { referencedTable: 'channels' })
supabase
  .from('messages')
  .select('id, channels(id)')
  // @ts-expect-error unresolved order column `message`: no column or computed field message on public.channels
  .order('message', { referencedTable: 'channels' })
// `message` is a column of the root, which doesn't make it the embed's
supabase
  .from('messages')
  .select('id, channels(id)')
  // @ts-expect-error unresolved order column `message`: no column or computed field message on public.channels
  .order('message', { referencedTable: 'channels', ascending: false })

// the deprecated foreignTable names it when referencedTable is absent
supabase.from('messages').select('id, channels(id)').order('slug', { foreignTable: 'channels' })
// @ts-expect-error unresolved order column `message`: no column or computed field message on public.channels
supabase.from('messages').select('id, channels(id)').order('message', { foreignTable: 'channels' })
// ... and referencedTable wins over it
supabase
  .from('messages')
  .select('id, channels(id)')
  .order('slug', { referencedTable: 'channels', foreignTable: 'other' })

// a nested embed by its dotted path
supabase
  .from('users')
  .select('username, messages(id, channels(id))')
  .order('slug', { referencedTable: 'messages.channels' })
supabase
  .from('users')
  .select('username, messages(id, channels(id))')
  .order('message', { referencedTable: 'messages' })
supabase
  .from('users')
  .select('username, messages(id, channels(id))')
  // @ts-expect-error unresolved order column `slug`: no column or computed field slug on public.messages
  .order('slug', { referencedTable: 'messages' })
supabase
  .from('users')
  .select('username, messages(id, channels(id))')
  // @ts-expect-error unresolved order column `message`: no column or computed field message on public.channels
  .order('message', { referencedTable: 'messages.channels' })

// a table that is not an embed of the select fails as the server does (PGRST108)
// @ts-expect-error PGRST108: 'channels' is not an embedded resource in this request
supabase.from('messages').select('id').order('id', { referencedTable: 'channels' })

// the root's order check is unchanged
supabase.from('messages').select('id, channels(id)').order('id')
// @ts-expect-error PGRST108: 'channels' is not an embedded resource in this request
supabase.from('messages').select('id').order('channels(id)')

// what can't be pinned to one embed is not checked: a non-literal table, a union of literals, a key that may be
// absent, an option bag that may or may not carry it
supabase.from('messages').select('id, channels(id)').order('nope', { referencedTable: table })
supabase.from('messages').select('id, channels(id)').order('nope', { referencedTable: tables })
supabase.from('messages').select('id, channels(id)').order('nope', maybe)
supabase.from('messages').select('id, channels(id)').order('nope', maybeFoo)
supabase
  .from('messages')
  .select('id, channels(id)')
  .order('nope', Math.random() > 0.5 ? { referencedTable: 'channels' } : {})
// a dynamic select, and an empty table (the root's, like the runtime's truthiness check)
declare const cols: string
supabase.from('messages').select(cols).order('nope', { referencedTable: 'channels' })
// @ts-expect-error PGRST108: 'channels' is not an embedded resource in this request
supabase.from('messages').select('id').order('channels(id)', { referencedTable: '' })

// a column that is dynamic is not checked either
declare const column: string
supabase.from('messages').select('id, channels(id)').order(column, { referencedTable: 'channels' })

// an option bag that may be absent orders the root when it is: the union is read whole, so the column is not pinned to
// the embed (and `undefined` alone is the root's)
supabase.from('messages').select('id, channels(id)').order('nope', absent)
supabase.from('messages').select('id, channels(id)').order('id', absent)
// @ts-expect-error PGRST108: 'channels' is not an embedded resource in this request
supabase.from('messages').select('id').order('channels(id)', none)
// @ts-expect-error PGRST108: 'channels' is not an embedded resource in this request
supabase.from('messages').select('id').order('channels(id)', undefined)

// an rpc or a mutation carries `*` until its `.select()`: an order before it is not checked against a select that is
// still to come (the select decides which embeds exist), one after it is
supabase
  .rpc('get_user_messages', { user_name: 'x' })
  .order('nope', { referencedTable: 'channels' })
  .select('id')
supabase
  .rpc('get_user_messages', { user_name: 'x' })
  .select('id')
  // @ts-expect-error PGRST108: 'channels' is not an embedded resource in this request
  .order('nope', { referencedTable: 'channels' })
supabase
  .from('messages')
  .update({ message: 'x' })
  .order('nope', { referencedTable: 'channels' })
  .select('id, channels(id)')
supabase
  .from('messages')
  .update({ message: 'x' })
  .select('id, channels(id)')
  // @ts-expect-error unresolved order column `nope`: no column or computed field nope on public.channels
  .order('nope', { referencedTable: 'channels' })

// the `*` exception is per branch of a projection that is a union: the branch that is `*` is left to the later
// `.select()`, the other one is checked as ever
supabase
  .from('messages')
  .update({ message: 'x' })
  .select(flag ? '*' : 'id, channels(id)')
  .order('id', { referencedTable: 'channels' })
  .select('id, channels(id)')
supabase
  .from('messages')
  .update({ message: 'x' })
  .select(flag ? '*' : 'id, channels(id)')
  // @ts-expect-error unresolved order column `nope`: no column or computed field nope on public.channels
  .order('nope', { referencedTable: 'channels' })
supabase
  .rpc('get_user_messages', { user_name: 'x' })
  .select(flag ? '*' : 'id')
  // @ts-expect-error PGRST108: 'channels' is not an embedded resource in this request
  .order('nope', { referencedTable: 'channels' })
// a read builder has no later `.select()` to decide: its `*` holds no embed, as it says
supabase
  .from('messages')
  .select(flag ? '*' : 'id, channels(id)')
  // @ts-expect-error PGRST108: 'channels' is not an embedded resource in this request
  .order('id', { referencedTable: 'channels' })
