import { supabase } from '../client'
import type { Data, Equal, Expect, Status } from '../helpers'

// An INSTEAD OF trigger takes the statements the Database lists in `InsteadOf` (fixture/db.d.ts: `trig_things` takes the
// update): those answer with the row the trigger returns (`TriggerRow`, the `t|` entries), and the statements PostgreSQL
// writes by itself keep what the view proves (the `w|` entries).
type Proven = { id: number; name: string }[]
type Returned = { id: number | null; name: string | null }[]

// ---- the statement the trigger takes
const upd = supabase.from('trig_things').update({ name: 'b' }).eq('id', 1).select('id, name')
type _54a = Expect<Equal<Data<typeof upd>, Returned>>
// the star of the same statement is the row of the trigger as well
const updStar = supabase.from('trig_things').update({ name: 'b' }).eq('id', 1).select()
type _54b = Expect<Equal<Data<typeof updStar>, Returned>>

// ---- the controls: the statements it does not take keep their proofs
const ins = supabase.from('trig_things').insert({ name: 'a' }).select('id, name')
type _54c = Expect<Equal<Data<typeof ins>, Proven>>
const del = supabase.from('trig_things').delete().eq('id', 1).select('id, name')
type _54d = Expect<Equal<Data<typeof del>, Proven>>
const insStar = supabase.from('trig_things').insert({ name: 'a' }).select()
type _54e = Expect<Equal<Data<typeof insStar>, Proven>>
// the read of the view is its query's
const read = supabase.from('trig_things').select('id, name')
type _54f = Expect<Equal<Data<typeof read>, Proven>>

// ---- an upsert is an insert that may update: the trigger takes the update and not the insert, so the response is either
// row (the two answers of a view that mixes them are in 58-mixed-upsert.test-d.ts)
const ups = supabase.from('trig_things').upsert({ name: 'a' }).select('id, name')
type _54g = Expect<Equal<Data<typeof ups>, (Returned[number] | Proven[number])[]>>

// ---- the filters of a write test the rows as they were read, whoever answers: an embed's column is planned once
const emb = supabase
  .from('trig_things')
  .update({ name: 'b' })
  .select('id, channels(id)')
  .eq('channels.id', 1)
type _54h = Expect<
  Equal<Data<typeof emb>, { id: number | null; channels: { id: number } | null }[]>
>
const embIns = supabase
  .from('trig_things')
  .insert({ name: 'a' })
  .select('id, channels(id)')
  .eq('channels.id', 1)
type _54i = Expect<Equal<Data<typeof embIns>, { id: number; channels: { id: number } | null }[]>>

// ---- a table has no trigger: nothing is widened
const table = supabase
  .from('users')
  .update({ status: null })
  .eq('username', 'a')
  .select('username, status')
type _54j = Expect<Equal<Data<typeof table>, { username: string; status: Status | null }[]>>

export {}
