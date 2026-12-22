// @tstyche if { "target": [">=6.0"] }
import { expect, test } from 'tstyche'
import type { PostgrestClient } from '../../../src/index'
import { supabase } from '../client'
import type { Data, Equal, Expect, Status } from '../helpers'

// The Database a client is typed with is covariant: a client over a database whose `Functions` omit some entries is a
// client over the full one. The lookup of a statement an INSTEAD OF trigger may take must not put a type of the database
// on the `extends` side of a conditional, or TypeScript measures the database invariant and rejects the assignment. The
// planned builders of TypeScript 5 are invariant in it for another reason, so the assignment is asserted from TypeScript 6.
type Full = SupabaseDatabase
type Restricted = Omit<Full, 'public'> & {
  public: Omit<Full['public'], 'Functions'> & {
    Functions: Omit<Full['public']['Functions'], 'db_only_count' | 'db_only_body'>
  }
}
declare const restricted: PostgrestClient<Restricted>

test('a client over a database without some functions is a client over the full one', () => {
  expect<PostgrestClient<Restricted>>().type.toBeAssignableTo<PostgrestClient<Full>>()
})

// ---- the restricted client still answers the same, trigger included
const upd = restricted.from('trig_things').update({ name: 'b' }).eq('id', 1).select('id, name')
type _55a = Expect<Equal<Data<typeof upd>, { id: number | null; name: string | null }[]>>
const ins = restricted.from('trig_things').insert({ name: 'a' }).select('id, name')
type _55b = Expect<Equal<Data<typeof ins>, { id: number; name: string }[]>>
const table = restricted
  .from('users')
  .update({ status: null })
  .eq('username', 'a')
  .select('username, status')
type _55c = Expect<Equal<Data<typeof table>, { username: string; status: Status | null }[]>>

// ---- and so does the full client
const fullUpd = supabase.from('trig_things').update({ name: 'b' }).eq('id', 1).select('id, name')
type _55d = Expect<Equal<Data<typeof fullUpd>, { id: number | null; name: string | null }[]>>
