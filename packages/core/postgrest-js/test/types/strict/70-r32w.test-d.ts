import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'
declare const cols: string

// ---- F8: a dynamic re-select of a set of scalars keeps what the generated entry says of the call
// The projection is unproven (`unknown`), but the call is still a set of scalars: its one row is not an element, so a cast
// of the element does not prove what `single()` answers (the wrapper `{ pgrst_scalar: value }` the projection may have
// renamed or replaced).
const a0 = supabase.rpc('r26w_ints').select(cols)
type _70a = Expect<Equal<Data<typeof a0>, unknown[]>>
const a1 = supabase.rpc('r26w_ints').select(cols).cast<number>()
type _70b = Expect<Equal<Data<typeof a1>, number[]>>
const a2 = supabase.rpc('r26w_ints').select(cols).cast<number>().single()
type _70c = Expect<Equal<Data<typeof a2>, unknown>>
const a3 = supabase.rpc('r26w_ints').select(cols).cast<number>().maybeSingle()
type _70d = Expect<Equal<Data<typeof a3>, number | null>>
const a4 = supabase.rpc('r26w_ints').select(cols).single()
type _70e = Expect<Equal<Data<typeof a4>, unknown>>
// controls: a set of rows is cast to its row as before, a scalar call is one value
const a5 = supabase.rpc('get_user_messages', { user_name: 'x' }).select(cols).cast<{ id: number }>()
type _70f = Expect<Equal<Data<typeof a5>, { id: number }[]>>
const a6 = supabase
  .rpc('get_user_messages', { user_name: 'x' })
  .select(cols)
  .cast<{ id: number }>()
  .single()
type _70g = Expect<Equal<Data<typeof a6>, { id: number }>>
