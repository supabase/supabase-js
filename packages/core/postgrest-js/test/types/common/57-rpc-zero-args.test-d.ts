import type { PostgrestClient } from '../../../src/index'
import { supabase } from '../client'
import type { MaybeKeys, SureKeys } from '../../../src/types/planner/rpc'
import type { Data, Equal, Expect } from '../helpers'

// The mapper types the arguments of a function that has none as `Record<string, never>`. No value of that type holds a
// key, so the call is the static one of the function: it is not a bag of unknown keys, and no policy turns it into a
// dynamic request. An index signature whose values can be something still is (`56-rpc-index-signature-args`).
type Db = {
  public: {
    Tables: {}
    Views: {}
    Functions: {
      none: { Args: Record<string, never>; Returns: boolean }
    }
  }
}
declare const db: PostgrestClient<Db>
type NoArgs = Db['public']['Functions']['none']['Args']
declare const noArgs: NoArgs
declare const flag: boolean

// ---- the generated empty type calls the function it names
const bare = db.rpc('none')
const empty = db.rpc('none', {})
const typed = db.rpc('none', noArgs)
const get = db.rpc('none', noArgs, { get: true })
const head = db.rpc('none', noArgs, { head: true })
const either = db.rpc('none', noArgs, { get: flag })
type _57a = Expect<Equal<Data<typeof bare>, boolean>>
type _57b = Expect<Equal<Data<typeof empty>, boolean>>
type _57c = Expect<Equal<Data<typeof typed>, boolean>>
type _57d = Expect<Equal<Data<typeof get>, boolean>>
type _57e = Expect<Equal<Data<typeof head>, null>>
type _57f = Expect<Equal<Data<typeof either>, boolean>>

// ---- the key sets: no key can be sent
type _57g = Expect<Equal<MaybeKeys<NoArgs>, never>>
type _57h = Expect<Equal<SureKeys<NoArgs>, never>>

// ---- control: a bag of values that can be sent has keys nobody can list
type _57i = Expect<Equal<MaybeKeys<Record<string, string>>, string>>

// ---- the generated database: the entry the planner printed for a function without arguments allows no key, and a call of
// the generated `Args` type is looked up in it. The strict policy rejects a call the lookup misses; the loose one reads the
// Database's own types, which is why the unbranded `Db` above (never looked up in the entries) cannot tell
type ProvenArgs = SupabaseDatabase['public']['Functions']['proven_count']['Args']
declare const provenArgs: ProvenArgs
const planned = supabase.rpc('proven_count', provenArgs)
const plannedEmpty = supabase.rpc('proven_count', {})
const plannedRows = supabase.rpc('proven_ids', provenArgs)
const plannedNull = supabase.rpc('unproven_count', provenArgs)
type _57j = Expect<Equal<Data<typeof planned>, number>>
type _57k = Expect<Equal<Data<typeof plannedEmpty>, number>>
type _57l = Expect<Equal<Data<typeof plannedRows>, number[]>>
type _57m = Expect<Equal<Data<typeof plannedNull>, number | null>>
