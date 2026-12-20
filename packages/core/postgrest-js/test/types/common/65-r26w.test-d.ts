import { supabase } from '../client'
import type { Data, Equal, Expect, Status } from '../helpers'

// ---- F4: a set of scalars is not one scalar to the singular handler
// PostgREST unwraps the `pgrst_scalar` column of `Accept: application/vnd.pgrst.object+json` (what `single()` sends)
// for a function that returns ONE scalar. A set of them answers its one row as `{"pgrst_scalar":1}`; `maybeSingle()`
// fetches the list, whose handler unwraps the column, and takes the element.
const all = supabase.rpc('r26w_ints')
type _65a = Expect<Equal<Data<typeof all>, number[]>>
const one = supabase.rpc('r26w_ints').single()
type _65b = Expect<Equal<Data<typeof one>, { pgrst_scalar: number }>>
const maybe = supabase.rpc('r26w_ints').maybeSingle()
type _65c = Expect<Equal<Data<typeof maybe>, number | null>>
const lastOne = supabase.rpc('r26w_ints').maybeSingle().single()
type _65d = Expect<Equal<Data<typeof lastOne>, { pgrst_scalar: number }>>
const lastMaybe = supabase.rpc('r26w_ints').single().maybeSingle()
type _65e = Expect<Equal<Data<typeof lastMaybe>, number | null>>

// a set of scalar arrays too, and the element can be NULL
const arrays = supabase.rpc('r26w_arrays').single()
type _65f = Expect<Equal<Data<typeof arrays>, { pgrst_scalar: number[] | null }>>
const arraysMaybe = supabase.rpc('r26w_arrays').maybeSingle()
type _65g = Expect<Equal<Data<typeof arraysMaybe>, number[] | null>>

// `.stripNulls()` strips the object: a NULL value leaves no key
const stripped = supabase.rpc('r26w_arrays').single().stripNulls()
type _65h = Expect<Equal<Data<typeof stripped>, { pgrst_scalar?: number[] }>>

// one scalar is unwrapped by the singular handler
const scalar = supabase.rpc('get_status', { name_param: 'x' }).single()
type _65i = Expect<Equal<Data<typeof scalar>, Status | null>>

// ---- a projection of the scalar column can change its value (`->>missing` is NULL, the set answers `[null]`) and its
// name: nothing is proven of it, a set and the one row of it alike
const projected = supabase.rpc('r26w_ints').select('pgrst_scalar:pgrst_scalar->>missing')
type _65j = Expect<Equal<Data<typeof projected>, unknown[]>>
const projectedOne = supabase
  .rpc('r26w_ints')
  .select('pgrst_scalar:pgrst_scalar->>missing')
  .single()
type _65k = Expect<Equal<Data<typeof projectedOne>, unknown>>
