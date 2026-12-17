import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'
declare const flag: boolean

// An upsert is an INSERT that may update, so the SDK types it as both statements. Each statement answers with the row of
// what it is rewritten through (fixture/db.d.ts): a rule or PostgreSQL itself gives the row the view's writes prove (the
// `w|` entry), an INSTEAD OF trigger the row it returns (the `t|` entry). Where the two statements answer differently the
// response is either row, on every surface: the type of a property is the union of its types in the two.
// `mixed_things` takes the update by trigger, `mixed_things_rev` the insert.
type Written = { id: number; name: string | null }
type Returned = { id: number | null; name: string }
type Proven = { id: number; name: string }
type Either = (Written | Returned)[]

// ---- the statement alone answers with its own row
const insert = supabase.from('mixed_things').insert({ name: 'a' }).select('id, name')
type _58a = Expect<Equal<Data<typeof insert>, Written[]>>
const update = supabase.from('mixed_things').update({ name: 'b' }).eq('id', 1).select('id, name')
type _58b = Expect<Equal<Data<typeof update>, Returned[]>>
const insertRev = supabase.from('mixed_things_rev').insert({ name: 'a' }).select('id, name')
type _58c = Expect<Equal<Data<typeof insertRev>, Returned[]>>
const updateRev = supabase
  .from('mixed_things_rev')
  .update({ name: 'b' })
  .eq('id', 1)
  .select('id, name')
type _58d = Expect<Equal<Data<typeof updateRev>, Written[]>>

// ---- the upsert answers with either, whichever statement the trigger takes
const bare = supabase.from('mixed_things').upsert({ name: 'a' }).select()
type _58e = Expect<Equal<Data<typeof bare>, Either>>
const columns = supabase
  .from('mixed_things')
  .upsert({ name: 'a' })
  .select(['id', 'name'] as const)
type _58f = Expect<Equal<Data<typeof columns>, Either>>
const planned = supabase.from('mixed_things').upsert({ name: 'a' }).select('id, name')
type _58g = Expect<Equal<Data<typeof planned>, Either>>
const bareRev = supabase.from('mixed_things_rev').upsert({ name: 'a' }).select()
type _58h = Expect<Equal<Data<typeof bareRev>, Either>>
const columnsRev = supabase
  .from('mixed_things_rev')
  .upsert({ name: 'a' })
  .select(['id', 'name'] as const)
type _58i = Expect<Equal<Data<typeof columnsRev>, Either>>
const plannedRev = supabase.from('mixed_things_rev').upsert({ name: 'a' }).select('id, name')
type _58j = Expect<Equal<Data<typeof plannedRev>, Either>>
// a column reads as the union of its types in the two rows
type _58k = Expect<Equal<Data<typeof planned>[number]['id'], number | null>>
type _58l = Expect<Equal<Data<typeof planned>[number]['name'], string | null>>

// ---- the controls: both statements answered alike answer with that row
const both = supabase.from('trig_both_things').upsert({ name: 'a' }).select('id, name')
type _58m = Expect<Equal<Data<typeof both>, { id: number | null; name: string | null }[]>>
const plain = supabase.from('plain_things').upsert({ name: 'a' }).select('id, name')
type _58n = Expect<Equal<Data<typeof plain>, Proven[]>>
// a rule that takes a delete leaves the upsert alone
const ruled = supabase.from('ruled_delete_things').upsert({ name: 'a' }).select('id, name')
type _58o = Expect<Equal<Data<typeof ruled>, Proven[]>>

// ---- a relation union: each member answers as its own statements do
const union = supabase
  .from(flag ? 'mixed_things' : 'plain_things')
  .upsert({ name: 'a' })
  .select('id, name')
type _58p = Expect<Equal<Data<typeof union>, (Written | Returned | Proven)[]>>
const unionBare = supabase
  .from(flag ? 'mixed_things_rev' : 'plain_things')
  .upsert({ name: 'a' })
  .select()
type _58q = Expect<Equal<Data<typeof unionBare>, (Written | Returned | Proven)[]>>

// ---- a DELETE an INSTEAD rule takes answers with the row the rule returns, as a trigger's does; the other statements keep
// the view's
const deleted = supabase.from('ruled_delete_things').delete().eq('id', 1).select('id, name')
type _58r = Expect<Equal<Data<typeof deleted>, { id: number | null; name: string | null }[]>>
const deletedBare = supabase.from('ruled_delete_things').delete().eq('id', 1).select()
type _58s = Expect<Equal<Data<typeof deletedBare>, { id: number | null; name: string | null }[]>>
const insertRuled = supabase.from('ruled_delete_things').insert({ name: 'a' }).select('id, name')
type _58t = Expect<Equal<Data<typeof insertRuled>, Proven[]>>
const updateRuled = supabase
  .from('ruled_delete_things')
  .update({ name: 'b' })
  .eq('id', 1)
  .select('id, name')
type _58u = Expect<Equal<Data<typeof updateRuled>, Proven[]>>
// a relation union holds both rows
const deletedUnion = supabase
  .from(flag ? 'ruled_delete_things' : 'plain_things')
  .delete()
  .eq('id', 1)
  .select('id, name')
type _58v = Expect<
  Equal<Data<typeof deletedUnion>, ({ id: number | null; name: string | null } | Proven)[]>
>

export {}
