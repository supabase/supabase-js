import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'
import { Other, Presence } from '../fixture/enums'

// An enum declared outside the generated module: its members are unit types of their own, and `Presence.Online &
// 'ONLINE'` is `never`. A filter narrows by the value the member stands for.
const a = supabase.from('users').select('username, status').eq('status', Presence.Online)
type _44a = Expect<Equal<Data<typeof a>, { username: string; status: 'ONLINE' }[]>>

const b = supabase
  .from('users')
  .select('username, status')
  .in('status', [Presence.Online, Presence.Offline])
type _44b = Expect<Equal<Data<typeof b>, { username: string; status: 'ONLINE' | 'OFFLINE' }[]>>

declare const presence: Presence
const c = supabase.from('users').select('username, status').eq('status', presence)
type _44c = Expect<Equal<Data<typeof c>, { username: string; status: 'ONLINE' | 'OFFLINE' }[]>>

// a member of another enum is not a value of the column
// @ts-expect-error is not assignable to parameter of type
supabase.from('users').select('status').eq('status', Other.Away)

// predicates that contradict each other still leave `never`
const d = supabase
  .from('users')
  .select('username, status')
  .eq('status', 'ONLINE')
  .eq('status', 'OFFLINE')
type _44d = Expect<Equal<Data<typeof d>[number]['status'], never>>
export {}
