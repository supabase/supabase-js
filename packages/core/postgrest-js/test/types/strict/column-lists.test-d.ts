import { supabase } from '../client'
import type { Data, Equal, Expect, Status } from '../helpers'

// A column list needs no planned select: it is read from the columns of the relation, so it is accepted where the
// same columns as a string, which the scanner never saw, are not
// @ts-expect-error not indexed by @supabase/postgrest-mapper: the scanner couldn't connect this select to a relation in the same file
supabase.from('users').select('username, catchphrase, age_range')
const l1 = supabase.from('users').select(['username', 'catchphrase', 'age_range'])
type _s1 = Expect<
  Equal<
    Data<typeof l1>,
    { username: string; catchphrase: string | null; age_range: string | null }[]
  >
>
// ... after a write too
const l2 = supabase.from('users').insert({ username: 'x' }).select(['username', 'catchphrase'])
type _s2 = Expect<Equal<Data<typeof l2>, { username: string; catchphrase: string | null }[]>>

// the policy still holds for what follows: the columns of the relation are filtered, nothing else is
supabase.from('users').select(['username', 'status']).eq('status', 'ONLINE')
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no operand entry for this column in this select
supabase.from('users').select(['username']).eq('nope', 1)
// a JSON path is planned with the select string it follows: a list has none
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no operand entry for this column in this select
supabase.from('users').select(['username', 'data']).eq('data->theme', 'light')

// a non-literal list is a list of the columns it may hold
declare const some: readonly ('username' | 'status')[]
const l3 = supabase.from('users').select(some)
type _s3 = Expect<Equal<Data<typeof l3>, { username?: string; status?: Status | null }[]>>
