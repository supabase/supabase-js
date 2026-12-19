import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'
declare const cols: string

// ---- F11 (a): a dynamic projection of one scalar that is an array
// `int_array_upto` answers one `int[]` as the singular handler's whole value (planner-gaps-notes/r34t-runtime-witness.log),
// and the projection (`cols`) is unproven (`unknown`), so the row says nothing of an array. A response replaced after
// `maybeSingle()` states the element, which cannot rebuild that value: a later `single()` is `unknown`.
const a0 = supabase
  .rpc('int_array_upto', { n: 1 })
  .select(cols)
  .maybeSingle()
  .returns<number | null>()
  .single()
type _71sa = Expect<Equal<Data<typeof a0>, unknown>>
const a1 = supabase
  .rpc('int_array_upto', { n: 1 })
  .select(cols)
  .maybeSingle()
  .overrideTypes<number | null, { merge: false }>()
  .single()
type _71sb = Expect<Equal<Data<typeof a1>, unknown>>
const a2 = supabase
  .rpc('int_array_upto', { n: 1 })
  .select(cols)
  .maybeSingle()
  .cast<number | null>()
  .single()
type _71sc = Expect<Equal<Data<typeof a2>, unknown>>
// the data shown is the element, as before
const a3 = supabase
  .rpc('int_array_upto', { n: 1 })
  .select(cols)
  .maybeSingle()
  .returns<number | null>()
type _71sd = Expect<Equal<Data<typeof a3>, number | null>>
// controls: the call without a projection, and a set of scalars projected dynamically
const a4 = supabase.rpc('int_array_upto', { n: 1 }).maybeSingle().returns<number | null>().single()
type _71se = Expect<Equal<Data<typeof a4>, unknown>>
const a5 = supabase.rpc('r26w_ints').select(cols).maybeSingle().returns<number | null>()
type _71sf = Expect<Equal<Data<typeof a5>, number | null>>

// ---- a dynamic projection proves nothing, so a declaration is no contradiction
// `cols` projects the document `s115_nested` answers (`[[1]]`): the result is `unknown`, and the element a
// `maybeSingle()` takes is declared as the array it is.
const u0 = supabase.rpc('s115_nested').select(cols).maybeSingle().returns<number[] | null>()
type _71sg = Expect<Equal<Data<typeof u0>, number[] | null>>
const u1 = supabase
  .rpc('s115_nested')
  .select(cols)
  .maybeSingle()
  .overrideTypes<number[] | null, { merge: false }>()
type _71sh = Expect<Equal<Data<typeof u1>, number[] | null>>
const u2 = supabase.rpc('s115_nested').select(cols).maybeSingle().cast<number[]>()
type _71si = Expect<Equal<Data<typeof u2>, number[] | null>>
// control: the rows of a table are a known array, and still refuse one object
const u3 = supabase.from('users').select(cols).returns<{ id: number }>()
type _71sj = Expect<
  Equal<
    typeof u3,
    {
      Error: 'Type mismatch: Cannot cast array result to a single object. Use .overrideTypes<Array<YourType>> for array results or .single() to convert the result to a single object'
    }
  >
>
