import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'
declare const cols: string
declare const part: string
declare const full: boolean

// a dynamic select has no entry to look up and names no column: the rows are `unknown`, as the strict policy has them
// (see strict/2-dynamic)

const s = supabase.from('users').select(cols)
type _2a = Expect<Equal<Data<typeof s>, unknown[]>>

const p = supabase.from('users').select(`id,${part}`)
type _2b = Expect<Equal<Data<typeof p>, unknown[]>>

// pattern whose prefix would otherwise be a planned key: still dynamic
const p2 = supabase.from('users').select(`username, ${part}`)
type _2c = Expect<Equal<Data<typeof p2>, unknown[]>>

// union of a finite literal and a pattern -> dynamic
const u = supabase.from('users').select(full ? 'username' : `status,${part}`)
type _2d = Expect<Equal<Data<typeof u>, unknown[]>>

// dynamic selects are also accepted on mutations and keep a mutation's null/array shape
const m = supabase.from('users').update({ username: 'x' }).select(cols)
type _2f = Expect<Equal<Data<typeof m>, unknown[]>>

// a dynamic select after an rpc has no entry to look up either: the rows of the function's `Returns` are unknown
const r = supabase.rpc('get_user_messages', { user_name: 'x' }).select(cols)
type _2g = Expect<Equal<Data<typeof r>, unknown[]>>

// nothing is known of an `any` value: it is no NULL the types can refuse under GET and HEAD, which refuse the ones they
// can see (common/18)
declare const anything: any
supabase.rpc('probe', { v: anything }, { get: true })
