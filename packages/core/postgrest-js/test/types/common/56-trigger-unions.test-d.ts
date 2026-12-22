import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'
declare const flag: boolean

// A relation union is looked up member by member: the member an INSTEAD OF trigger takes the statement of answers with the
// row of the trigger (`t|` entry), the member PostgreSQL writes through by itself with what its view proves (`w|` entry).
// `trig_things` takes the update (fixture/db.d.ts), `plain_things` takes no trigger.
type Proven = { id: number; name: string }
type Returned = { id: number | null; name: string | null }
// two members that prove the same row are two distinct, identically shaped types: the rows are compared by assignability
type Same<X, Y> = [X] extends [Y] ? ([Y] extends [X] ? true : false) : false

// ---- the statement the trigger takes: each member answers with its own row
const upd = supabase
  .from(flag ? 'trig_things' : 'plain_things')
  .update({ name: 'b' })
  .eq('id', 1)
  .select('id, name')
type _56a = Expect<Equal<Data<typeof upd>, (Returned | Proven)[]>>
// the order of the union does not matter
const updReversed = supabase
  .from(flag ? 'plain_things' : 'trig_things')
  .update({ name: 'b' })
  .eq('id', 1)
  .select('id, name')
type _56b = Expect<Equal<Data<typeof updReversed>, (Returned | Proven)[]>>
// an upsert is an insert that may update: the trigger may take it
const ups = supabase
  .from(flag ? 'trig_things' : 'plain_things')
  .upsert({ name: 'a' })
  .select('id, name')
type _56c = Expect<Equal<Data<typeof ups>, (Returned | Proven)[]>>

// ---- the controls: a statement no member's trigger takes answers with what the views prove, and so does a read
const ins = supabase
  .from(flag ? 'trig_things' : 'plain_things')
  .insert({ name: 'a' })
  .select('id, name')
type _56d = Expect<Same<Data<typeof ins>[number], Proven>>
const del = supabase
  .from(flag ? 'trig_things' : 'plain_things')
  .delete()
  .eq('id', 1)
  .select('id, name')
type _56e = Expect<Same<Data<typeof del>[number], Proven>>
const read = supabase.from(flag ? 'trig_things' : 'plain_things').select('id, name')
type _56f = Expect<Same<Data<typeof read>[number], Proven>>

export {}
