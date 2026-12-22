import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'

// Round 38, a singular replacement after a listed descriptor, and the readonly embedded array of a default merge.

// ---- F11: `s115_nested` answers one document, `[[1]]`; `maybeSingle()` takes its element `[1]`, `single()` the whole
// document. A call that answers with one value answers `null` when the chain may remove it (a zero limit), whatever the
// replacement states (70-r32w.test-d.ts holds the plain counterpart)
const a0 = supabase
  .rpc('s115_nested')
  .maybeSingle()
  .cast<number[]>()
  .single()
  .cast<number[][]>()
  .limit(0)
type _73a = Expect<Equal<Data<typeof a0>, number[][] | null>>
const a1 = supabase.rpc('s115_nested').maybeSingle().cast<number[]>().single().cast<number[][]>()
type _73b = Expect<Equal<Data<typeof a1>, number[][]>>
// controls: the plain single value drops too, and the round-36 repeats keep their types
const a2 = supabase.rpc('s115_nested').single().cast<number[][]>().limit(0)
type _73c = Expect<Equal<Data<typeof a2>, number[][] | null>>
const a3 = supabase.rpc('s115_nested').maybeSingle().cast<number[]>().cast<number[]>()
type _73d = Expect<Equal<Data<typeof a3>, number[] | null>>
const a4 = supabase.rpc('s115_nested').maybeSingle().cast<number[]>().cast<number[]>().single()
type _73e = Expect<Equal<Data<typeof a4>, unknown>>

// ---- F14: a readonly embedded array merges with the embedded rows as a mutable one does
const b0 = supabase
  .from('users')
  .select('username, messages(id, channels(id))')
  .overrideTypes<{ messages: readonly { id: number }[] }[]>()
type _73f = Expect<
  Equal<
    Data<typeof b0>,
    { username: string; messages: { id: number; channels: { id: number } }[] }[]
  >
>
const b1 = supabase
  .from('users')
  .select('username, messages(id, channels(id))')
  .overrideTypes<{ messages: { id: number }[] }[]>()
type _73g = Expect<Equal<Data<typeof b1>, Data<typeof b0>>>
// the corrective message of a mismatch reads a readonly result as the array it is
const c0 = supabase
  .rpc('int_array_upto', { n: 2 })
  .returns<readonly number[]>()
  .overrideTypes<{ id: number }>()
type _73h = Expect<
  Equal<
    typeof c0,
    {
      Error: 'Type mismatch: Cannot cast array result to a single object. Use .overrideTypes<Array<YourType>> for array results or .single() to convert the result to a single object'
    }
  >
>
