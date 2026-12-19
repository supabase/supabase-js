import type { PostgrestClient } from '../../../src/index'
import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'
declare const pick: { a: string } | { b: number }

// A response replaced after `maybeSingle()` states the element the call answers with: the wire value is not that
// element, and what the replacement leaves of the descriptor must neither prove what PostgreSQL can answer as NULL nor
// unwrap the element a second time (test/types/common/70-r32w.test-d.ts holds the first transitions).

// ---- F2: a set of scalar arrays whose element can be NULL
// `r26w_arrays` is a set of `int[]` that can hold one NULL element: `maybeSingle()` answers the element (`null`), and
// the singular handler answers its one row as `{ pgrst_scalar: null }` (planner-gaps-notes/r34t-runtime-witness.log,
// `s115_null_arrays`). The replacement states that the call may answer null, which the descriptor admits.
const a0 = supabase.rpc('r26w_arrays').maybeSingle().returns<number[] | null>().single()
type _71a = Expect<Equal<Data<typeof a0>, { pgrst_scalar: number[] | null }>>
const a1 = supabase
  .rpc('r26w_arrays')
  .maybeSingle()
  .overrideTypes<number[] | null, { merge: false }>()
  .single()
type _71b = Expect<Equal<Data<typeof a1>, { pgrst_scalar: number[] | null }>>
// the data shown is the element, as before
const a2 = supabase.rpc('r26w_arrays').maybeSingle().returns<number[] | null>()
type _71c = Expect<Equal<Data<typeof a2>, number[] | null>>
const a3 = supabase.rpc('r26w_arrays').maybeSingle().cast<number[] | null>().single()
type _71d = Expect<Equal<Data<typeof a3>, { pgrst_scalar: number[] | null }>>
// controls: an element that cannot be NULL keeps its proof, so does a replacement that states no NULL
const a4 = supabase.rpc('s115_arrays').maybeSingle().returns<number[] | null>().single()
type _71e = Expect<Equal<Data<typeof a4>, { pgrst_scalar: number[] }>>
const a5 = supabase.rpc('r26w_arrays').maybeSingle().returns<number[]>().single()
type _71f = Expect<Equal<Data<typeof a5>, { pgrst_scalar: number[] }>>
const a6 = supabase
  .rpc('s115_arrays')
  .maybeSingle()
  .overrideTypes<number[] | null, { merge: false }>()
  .single()
type _71g = Expect<Equal<Data<typeof a6>, { pgrst_scalar: number[] }>>

// ---- F11 (a): the projection of one scalar that is an array
// `pgrst_scalar` of `int_array_upto` is planned `unknown` (a select item may change the value), so the row says nothing
// of an array. The value is still the array `[1]` that the singular handler answers whole (r34t-runtime-witness.log),
// which no element states: a response replaced after `maybeSingle()` cannot rebuild it, it is `unknown`.
const b0 = supabase
  .rpc('int_array_upto', { n: 1 })
  .select('pgrst_scalar')
  .maybeSingle()
  .returns<number | null>()
  .single()
type _71h = Expect<Equal<Data<typeof b0>, unknown>>
const b1 = supabase
  .rpc('int_array_upto', { n: 1 })
  .select('pgrst_scalar')
  .maybeSingle()
  .overrideTypes<number | null, { merge: false }>()
  .single()
type _71i = Expect<Equal<Data<typeof b1>, unknown>>
const b2 = supabase
  .rpc('int_array_upto', { n: 1 })
  .select('pgrst_scalar')
  .maybeSingle()
  .cast<number | null>()
  .single()
type _71j = Expect<Equal<Data<typeof b2>, unknown>>
// the data shown is the element, as before
const b3 = supabase
  .rpc('int_array_upto', { n: 1 })
  .select('pgrst_scalar')
  .maybeSingle()
  .returns<number | null>()
type _71k = Expect<Equal<Data<typeof b3>, number | null>>
// the same where the Database, not a planned entry, says the function returns one value (a document, `unknown` here)
type One = { from: '*'; to: ''; isOneToOne: false; isSetofReturn: false; isScalar: true }
type Db = {
  public: {
    Tables: {}
    Views: {}
    Functions: {
      json_array: { Args: Record<string, never>; Returns: number[]; SetofOptions: One }
      unk: { Args: Record<string, never>; Returns: unknown }
    }
  }
}
declare const db: PostgrestClient<Db>
const b4 = db
  .rpc('json_array')
  .select('pgrst_scalar')
  .maybeSingle()
  .returns<number | null>()
  .single()
type _71l = Expect<Equal<Data<typeof b4>, unknown>>
// control: the call itself, whose `*` is the array
const b5 = db.rpc('json_array').maybeSingle().returns<number | null>().single()
type _71m = Expect<Equal<Data<typeof b5>, unknown>>

// ---- F11 (b): one document that is an array of arrays
// `s115_nested` answers the document `[[1]]` (declared `number[][]`): `maybeSingle()` fetches the list and takes its one
// element, `[1]`, which is the array the replacement states. The value is the list, not that element, and is not
// unwrapped again.
const c0 = supabase.rpc('s115_nested').maybeSingle()
type _71n = Expect<Equal<Data<typeof c0>, number[] | null>>
const c1 = supabase.rpc('s115_nested').maybeSingle().returns<number[] | null>()
type _71o = Expect<Equal<Data<typeof c1>, number[] | null>>
const c2 = supabase
  .rpc('s115_nested')
  .maybeSingle()
  .overrideTypes<number[] | null, { merge: false }>()
type _71p = Expect<Equal<Data<typeof c2>, number[] | null>>
const c3 = supabase.rpc('s115_nested').maybeSingle().cast<number[]>()
type _71q = Expect<Equal<Data<typeof c3>, number[] | null>>
// a later `single()` answers the document whole, which the element does not rebuild: `unknown`
const c4 = supabase.rpc('s115_nested').maybeSingle().returns<number[] | null>().single()
type _71r = Expect<Equal<Data<typeof c4>, unknown>>
// and a later `maybeSingle()` takes the element again, as the call does
const c5 = supabase
  .rpc('s115_nested')
  .maybeSingle()
  .returns<number[] | null>()
  .single()
  .maybeSingle()
type _71s = Expect<Equal<Data<typeof c5>, number[] | null>>
// controls: the call itself, a scalar element, and the rows of an object
const c6 = supabase.rpc('s115_nested').single()
type _71t = Expect<Equal<Data<typeof c6>, number[][]>>
const c7 = supabase.rpc('int_array_upto', { n: 1 }).maybeSingle().returns<number | null>()
type _71u = Expect<Equal<Data<typeof c7>, number | null>>

// ---- F11 (c): a dispatch between a set and one value that can be NULL
// `s115_mixed({ a })` is a set of integers, `s115_mixed({ b })` one integer that answers null
// (r34t-runtime-witness.log). The replacement states the NULL, and the member that is one value keeps it.
// Precision loss: both members take the one row type the replacement is, so the set's elements may be NULL too.
const d0 = supabase.rpc('s115_mixed', pick)
type _71v = Expect<Equal<Data<typeof d0>, number[] | number | null>>
const d1 = supabase.rpc('s115_mixed', pick).returns<number[] | number | null>()
type _71w = Expect<Equal<Data<typeof d1>, (number | null)[] | number | null>>
const d2 = supabase
  .rpc('s115_mixed', pick)
  .overrideTypes<number[] | number | null, { merge: false }>()
type _71x = Expect<Equal<Data<typeof d2>, (number | null)[] | number | null>>
// controls: a replacement that states no NULL, and one member alone
const d3 = supabase.rpc('s115_mixed', pick).returns<number[] | number>()
type _71y = Expect<Equal<Data<typeof d3>, number[] | number>>
const d4 = supabase.rpc('s115_mixed', { b: 1 }).returns<number | null>()
type _71z = Expect<Equal<Data<typeof d4>, number | null>>
const d5 = supabase.rpc('s115_mixed', { a: 'x' }).returns<number[]>()
type _71aa = Expect<Equal<Data<typeof d5>, number[]>>

// ---- a result that proves nothing is no contradiction
// `unk` returns `unknown`: no known type means nothing for a declaration to contradict, so it is taken as written,
// whatever its shape (an array, an object, with or without `null`). A result known to be an array or one value still
// refuses the other shape (test/types/common/9-overrides.test-d.ts).
const u0 = db.rpc('unk').returns<number[] | null>()
type _71ac = Expect<Equal<Data<typeof u0>, number[] | null>>
const u1 = db.rpc('unk').overrideTypes<number[]>()
type _71ad = Expect<Equal<Data<typeof u1>, number[]>>
const u2 = db.rpc('unk').maybeSingle().returns<number[] | null>()
type _71ae = Expect<Equal<Data<typeof u2>, number[] | null>>
const u3 = db.rpc('unk').single().returns<number[]>()
type _71af = Expect<Equal<Data<typeof u3>, number[]>>
const u4 = db.rpc('unk').maybeSingle().overrideTypes<number[] | null, { merge: false }>()
type _71ag = Expect<Equal<Data<typeof u4>, number[] | null>>
const u5 = db.rpc('unk').returns<{ a: number }>()
type _71ah = Expect<Equal<Data<typeof u5>, { a: number }>>
const u6 = db.rpc('unk').overrideTypes<{ a: number }>()
type _71ai = Expect<Equal<Data<typeof u6>, { a: number }>>
const u7 = db.rpc('unk').cast<number[]>()
type _71aj = Expect<Equal<Data<typeof u7>, number[]>>
// an untyped client takes the element as written too (the override of `maybeSingle()` was unwrapped a second time)
declare const untyped: PostgrestClient<any>
const u10 = untyped
  .from('t')
  .select()
  .maybeSingle()
  .overrideTypes<number[] | null, { merge: false }>()
type _71am = Expect<Equal<Data<typeof u10>, number[] | null>>
// an untyped rpc is a result that proves nothing too: the declaration after `maybeSingle()` is the value as written
// (no element taken out of it), and a later `single()` still says nothing (`any`, as for a call that is not replaced)
const n0 = untyped.rpc('f').maybeSingle()
type _71an = Expect<Equal<Data<typeof n0>, any>>
const n1 = untyped.rpc('f').maybeSingle().returns<number[] | null>()
type _71ao = Expect<Equal<Data<typeof n1>, number[] | null>>
const n2 = untyped.rpc('f').maybeSingle().overrideTypes<number[] | null, { merge: false }>()
type _71ap = Expect<Equal<Data<typeof n2>, number[] | null>>
const n3 = untyped.rpc('f').maybeSingle().returns<{ a: number } | null>()
type _71aq = Expect<Equal<Data<typeof n3>, { a: number } | null>>
const n4 = untyped.rpc('f').maybeSingle().cast<number[]>()
type _71ar = Expect<Equal<Data<typeof n4>, number[] | null>>
const n5 = untyped.rpc('f').maybeSingle().single()
type _71as = Expect<Equal<Data<typeof n5>, any>>
const n6 = untyped.rpc('f').maybeSingle().returns<number[] | null>().single()
type _71at = Expect<Equal<Data<typeof n6>, any>>
// controls: a result that is known still refuses the other shape
const u8 = supabase.rpc('int_array_upto', { n: 2 }).returns<{ id: number }>()
type _71ak = Expect<
  Equal<
    typeof u8,
    {
      Error: 'Type mismatch: Cannot cast array result to a single object. Use .overrideTypes<Array<YourType>> for array results or .single() to convert the result to a single object'
    }
  >
>
const u9 = supabase
  .from('users')
  .select('username, data')
  .single()
  .returns<{ username: string }[]>()
type _71al = Expect<
  Equal<
    typeof u9,
    {
      Error: 'Type mismatch: Cannot cast single object to array type. Remove Array wrapper from return type or make sure you are not using .single() up in the calling chain'
    }
  >
>
