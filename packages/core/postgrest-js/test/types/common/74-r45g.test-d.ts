import { supabase } from '../client'
import type { Count, Data, Equal, Expect } from '../helpers'

// A plan response carries no Content-Range (PostgREST answers explain with a DbPlanResult, REST/Response.hs), so the
// SDK leaves `count` null whatever count the request asked for: explain() resets the count state of the builder.

// a consumed GET explain after an exact count
const e1 = supabase.from('users').select('username', { count: 'exact' }).explain()
type _74a = Expect<Equal<Count<typeof e1>, null>>
const e2 = supabase.from('users').select('username', { count: 'exact' }).explain({ format: 'json' })
type _74b = Expect<Equal<Count<typeof e2>, null>>
// a consumed HEAD explain after an exact count
const e3 = supabase.from('users').select('username', { head: true, count: 'exact' }).explain()
type _74c = Expect<Equal<Count<typeof e3>, null>>
type _74d = Expect<Equal<Data<typeof e3>, null>>
// a mutation's count and a count requested before the explain are reset as well
const e4 = supabase
  .from('users')
  .insert({ username: 'x' }, { count: 'exact' })
  .select('status')
  .explain()
type _74e = Expect<Equal<Count<typeof e4>, null>>
// the throwing builder answers the same
const e5 = supabase
  .from('users')
  .select('username', { head: true, count: 'exact' })
  .explain()
  .throwOnError()
type _74f = Expect<Equal<Count<typeof e5>, null>>
// without explain, the count stays
const e6 = supabase.from('users').select('username', { count: 'exact' })
type _74g = Expect<Equal<Count<typeof e6>, number>>
