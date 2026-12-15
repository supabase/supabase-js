import { supabase } from '../client'
import type { Count, Equal, Expect } from '../helpers'

// A row type given by hand leaves the options uninferred, which used to drop a `count` they ask for from the type: the
// count is then `number | null` (any a call may send), as it was in v2; with the row inferred it is `number`.
type Row = { username: string }
type Upd = { status: 'ONLINE' }

const ins = supabase.from('users').insert({ username: 'a' }, { count: 'exact' })
type _38a = Expect<Equal<Count<typeof ins>, number>>
const insNone = supabase.from('users').insert({ username: 'a' })
type _38b = Expect<Equal<Count<typeof insNone>, null>>
const insRow = supabase.from('users').insert<Row>({ username: 'a' }, { count: 'exact' })
type _38c = Expect<Equal<Count<typeof insRow>, number | null>>
const insRowNone = supabase.from('users').insert<Row>({ username: 'a' })
type _38d = Expect<Equal<Count<typeof insRowNone>, null>>

const ups = supabase.from('users').upsert({ username: 'a' }, { count: 'exact' })
type _38e = Expect<Equal<Count<typeof ups>, number>>
const upsRow = supabase.from('users').upsert<Row>({ username: 'a' }, { count: 'exact' })
type _38f = Expect<Equal<Count<typeof upsRow>, number | null>>
const upsRowNone = supabase.from('users').upsert<Row>({ username: 'a' })
type _38g = Expect<Equal<Count<typeof upsRowNone>, null>>

const upd = supabase.from('users').update({ status: 'ONLINE' }, { count: 'exact' })
type _38h = Expect<Equal<Count<typeof upd>, number>>
const updRow = supabase.from('users').update<Upd>({ status: 'ONLINE' }, { count: 'exact' })
type _38i = Expect<Equal<Count<typeof updRow>, number | null>>
const updRowNone = supabase.from('users').update<Upd>({ status: 'ONLINE' })
type _38j = Expect<Equal<Count<typeof updRowNone>, null>>

// the options a call names stay the type's own: a count that is not one is rejected
// @ts-expect-error not assignable to type
supabase.from('users').insert<Row>({ username: 'a' }, { count: 'all' })
