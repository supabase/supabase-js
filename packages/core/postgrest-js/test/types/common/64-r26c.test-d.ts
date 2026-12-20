import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'

type Wide = { id: number; channels: { id: number } | null }[]
type WideSlug = { id: number; channels: { id: number; slug: string | null } | null }[]

// ---- F3: a filter column that is the root's or an embed's keeps the widening of the member that has it
declare const by: 'id' | 'channels.id'
const f3a = supabase
  .from('messages')
  .select('id, channels(id)')
  .eq(by, -1)
  .select('id, channels(id, slug)')
type _64a = Expect<Equal<Data<typeof f3a>, WideSlug>>
// controls: the root column alone proves nothing of the embed, the embed column alone widens it
const f3b = supabase
  .from('messages')
  .select('id, channels(id)')
  .eq('id', -1)
  .select('id, channels(id, slug)')
type _64b = Expect<
  Equal<Data<typeof f3b>, { id: number; channels: { id: number; slug: string | null } }[]>
>
const f3c = supabase
  .from('messages')
  .select('id, channels(id)')
  .eq('channels.id', -1)
  .select('id, channels(id, slug)')
type _64c = Expect<Equal<Data<typeof f3c>, WideSlug>>
// the same union without a reselection
const f3d = supabase.from('messages').select('id, channels(id)').eq(by, -1)
type _64d = Expect<Equal<Data<typeof f3d>, Wide>>
// a column of the embed that no identifier spells (`::text`) widens all, and so does a union with it
declare const byText: 'id' | 'channels.id::text'
const f3e = supabase.from('messages').select('id, channels(id)').eq(byText, 'x')
type _64e = Expect<Equal<Data<typeof f3e>, Wide>>
const f3f = supabase
  .from('messages')
  .select('id, channels(id)')
  .eq(byText, 'x')
  .select('id, channels(id, slug)')
type _64f = Expect<Equal<Data<typeof f3f>, WideSlug>>

// ---- F6: a cast keeps the cardinality of the call, and the type of its builder under a filter
let casted = supabase.rpc('rank_users', { n: 3 }).cast<{ username: string; msg_count: number }>()
casted = casted.limit(1)
casted = casted.eq('username', 'x')
type _64g = Expect<Equal<Data<typeof casted>, { username: string; msg_count: number }[]>>
let singled = supabase.rpc('rank_users', { n: 3 }).single<{ username: string; msg_count: number }>()
singled = singled.limit(1)
void singled
let maybe = supabase
  .rpc('rank_users', { n: 3 })
  .maybeSingle<{ username: string; msg_count: number }>()
maybe = maybe.limit(1)
void maybe
// a call that answers with one row still drops it under a filter after a cast
const castOne = supabase.rpc('get_address', { id: 1 }).cast<{ street: string }>().eq('street', 'x')
type _64h = Expect<Equal<Data<typeof castOne>, { street: string } | null>>

// ---- F9: a physical column named like an operand proves nothing for the embed it spells
const dotted = supabase
  .from('s105_dotted')
  .select('id, actual:"s105_ref.id", s105_ref(id)')
  .not('s105_ref.id', 'is', null)
type _64i = Expect<
  Equal<
    Data<typeof dotted>,
    { id: number; actual: number | null; s105_ref: { id: number } | null }[]
  >
>
const dottedEq = supabase
  .from('s105_dotted')
  .select('id, actual:"s105_ref.id", s105_ref(id)')
  .eq('s105_ref.id', -1)
type _64j = Expect<
  Equal<
    Data<typeof dottedEq>,
    { id: number; actual: number | null; s105_ref: { id: number } | null }[]
  >
>

// ---- F10: a character the numeric template accepts (a tab) is not an identifier character
const tab = supabase
  .from('messages')
  .select('id, channels(id)')
  .limit(0, { referencedTable: 'channels.channel_details\t' })
type _64k = Expect<Equal<Data<typeof tab>, Wide>>

// ---- F11: a union of match objects keeps the keys of each member
const m = supabase
  .from('messages')
  .select('id, channels(id)')
  .match<{ id: number } | { 'channels.id': number }>({ 'channels.id': -1 })
type _64l = Expect<Equal<Data<typeof m>, Wide>>

// ---- F6 (family): `overrideTypes` and `returns` keep the cardinality of the call too
let overridden = supabase.rpc('rank_users', { n: 3 }).overrideTypes<{ username: string }[]>()
overridden = overridden.limit(1)
overridden = overridden.eq('username', 'x')
// (the override merges into the planned row)
type _64m = Expect<Equal<Data<typeof overridden>, { username: string; msg_count: number }[]>>
let returned = supabase.rpc('rank_users', { n: 3 }).returns<{ username: string }[]>()
returned = returned.limit(1)
void returned
// a call that answers with one row still drops it under a filter after an override
const overriddenOne = supabase
  .rpc('get_address', { id: 1 })
  .overrideTypes<{ street: string }>()
  .eq('street', 'x')
type _64n = Expect<
  Equal<Data<typeof overriddenOne>, { street: string; city: string | null } | null>
>
