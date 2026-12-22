import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'

// A scalar result the generator proved never NULL is printed without `| null`, in `Functions[fn]['Returns']` and in
// the row of the planned call, from one descriptor: the data of a call is the value itself, and a set of them has an
// element each. A result nothing proved keeps its null. (`Data` is the data of the successful response.)
type Fns = SupabaseDatabase['public']['Functions']

// ---- proven: no null in the value, in `Returns` and in the data of the call
const p1 = supabase.rpc('proven_count')
type _47a = Expect<Equal<Data<typeof p1>, number>>
type _47b = Expect<Equal<Fns['proven_count']['Returns'], number>>
const p2 = supabase.rpc('proven_ids')
type _47c = Expect<Equal<Data<typeof p2>, number[]>>
type _47d = Expect<Equal<Fns['proven_ids']['Returns'], number[]>>

// ---- not proven: the value, and each element of a set, can be NULL
const u1 = supabase.rpc('unproven_count')
type _47e = Expect<Equal<Data<typeof u1>, number | null>>
type _47f = Expect<Equal<Fns['unproven_count']['Returns'], number | null>>
const u2 = supabase.rpc('unproven_texts')
type _47g = Expect<Equal<Data<typeof u2>, (string | null)[]>>
type _47h = Expect<Equal<Fns['unproven_texts']['Returns'], (string | null)[]>>
