import { supabase } from '../client'
import type { PostgrestClient } from '../../../src/index'
import type { ColumnOf, ColumnsRow } from '../../../src/index'
import type { Count, Data, Equal, Expect, Status } from '../helpers'
import type { CaseConfig, ServiceSettings } from '../fixture/supabase.overrides'

// `.select([...])`: a list of the plain columns of the relation. A tuple selects exactly its columns, each with the
// type a select string gives it, so every expectation below is read next to the string select it replaces.
type DB = SupabaseDatabase

// ---- a tuple, `as const` or not (the parameter is a const type parameter), is what its columns read
const a1 = supabase.from('users').select(['username', 'status'] as const)
const a2 = supabase.from('users').select(['username', 'status'])
const s1 = supabase.from('users').select('username, status')
type _51a = Expect<Equal<Data<typeof a1>, { username: string; status: Status | null }[]>>
type _51b = Expect<Equal<Data<typeof a2>, Data<typeof a1>>>
type _51c = Expect<Equal<Data<typeof a1>, Data<typeof s1>>>
// the order of the list is the order of the string select, and one column reads as it does alone
const one = supabase.from('users').select(['status'])
const oneS = supabase.from('users').select('status')
type _51d = Expect<Equal<Data<typeof one>, Data<typeof oneS>>>
// a JSON column keeps its shape
const json = supabase.from('users').select(['username', 'data'])
const jsonS = supabase.from('users').select('username, data')
type _51e = Expect<Equal<Data<typeof json>, Data<typeof jsonS>>>

// ---- the list is not the select string: what it selects is the columns, whatever a string of the same name would
// mean to PostgREST (`a:b`, `a->b`, `a(b)` are one column's name)
// @ts-expect-error No overload matches this call.
supabase.from('users').select(['username', 'nope'])
// @ts-expect-error No overload matches this call.
supabase.from('users').select(['*'])
// @ts-expect-error No overload matches this call.
supabase.from('users').select(['username', 'messages(id)'])
// @ts-expect-error No overload matches this call.
supabase.from('users').select(['x:username'])
// @ts-expect-error No overload matches this call.
supabase.from('users').select(['data->theme'])
// @ts-expect-error No overload matches this call.
supabase.from('users').select(['slug'])

// ---- an empty list is rejected, so is a union that may be one
// @ts-expect-error No overload matches this call.
supabase.from('users').select([] as const)
declare const maybeEmpty: readonly [] | readonly ['username']
// @ts-expect-error No overload matches this call.
supabase.from('users').select(maybeEmpty)
declare const flag: boolean
// @ts-expect-error No overload matches this call.
supabase.from('users').select(flag ? (['username'] as const) : ([] as const))
// a string that is not a literal is not a column
declare const names: string[]
// @ts-expect-error No overload matches this call.
supabase.from('users').select(names)

// ---- a union of tuples reads one row per tuple
const u = supabase
  .from('users')
  .select(flag ? (['username'] as const) : (['status', 'data'] as const))
type _51f = Expect<
  Equal<
    Data<typeof u>[number],
    { username: string } | { status: Status | null; data: { theme: 'light' | 'dark' } | null }
  >
>

// ---- an array that is not a tuple may hold any of the columns, or none
declare const some: readonly ('username' | 'status')[]
const p = supabase.from('users').select(some)
type _51g = Expect<Equal<Data<typeof p>, { username?: string; status?: Status | null }[]>>
declare const mutable: ('username' | 'status')[]
const p2 = supabase.from('users').select(mutable)
type _51h = Expect<Equal<Data<typeof p2>, Data<typeof p>>>

// ---- a column a condition picks is one the row may not hold: the list `[flag ? 'username' : 'status']` selects one of
// them, so neither is promised, and a column the list names on its own stays required
const cond = supabase.from('users').select([flag ? 'username' : 'status'] as const)
type _51fa = Expect<Equal<Data<typeof cond>, { username?: string; status?: Status | null }[]>>
const condMixed = supabase.from('users').select(['data', flag ? 'username' : 'status'] as const)
type _51fb = Expect<
  Equal<
    Data<typeof condMixed>,
    {
      data: { theme: 'light' | 'dark' } | null
      username?: string
      status?: Status | null
    }[]
  >
>
// a column the list also names unconditionally is present whatever the condition picks
const condSame = supabase.from('users').select(['username', flag ? 'username' : 'status'] as const)
type _51fc = Expect<Equal<Data<typeof condSame>, { username: string; status?: Status | null }[]>>
// a union of tuples with such a position keeps one row per tuple
const condUnion = supabase
  .from('users')
  .select(flag ? ([flag ? 'username' : 'status'] as const) : (['data'] as const))
type _51fd = Expect<
  Equal<
    Data<typeof condUnion>[number],
    { username?: string; status?: Status | null } | { data: { theme: 'light' | 'dark' } | null }
  >
>
// the optional column is not a promise: reading it unchecked is an error
declare const condRow: Data<typeof cond>[number]
// @ts-expect-error 'condRow.username' is possibly 'undefined'
condRow.username.toUpperCase()
// the helper and a write read the same
type _51fe = Expect<
  Equal<
    ColumnsRow<DB, 'users', readonly ['data', 'username' | 'status']>,
    { data: { theme: 'light' | 'dark' } | null; username?: string; status?: Status | null }
  >
>
const condWrite = supabase
  .from('users')
  .insert({ username: 'x' })
  .select([flag ? 'username' : 'status'] as const)
type _51ff = Expect<Equal<Data<typeof condWrite>, { username?: string; status?: Status | null }[]>>

// ---- options and what follows a select read as they do after a select string
const c = supabase.from('users').select(['username'], { count: 'exact' })
type _51i = Expect<Equal<Count<typeof c>, number>>
const h = supabase.from('users').select(['username'], { head: true })
type _51j = Expect<Equal<Data<typeof h>, null>>
const m = supabase.from('users').select(['username', 'status']).eq('username', 'x').maybeSingle()
type _51k = Expect<Equal<Data<typeof m>, { username: string; status: Status | null } | null>>
const t = supabase.from('users').select(['username']).limit(1).throwOnError()
type _51l = Expect<Equal<Data<typeof t>, { username: string }[]>>
// a filter narrows the column a list selected, as it does the one a string selected
const f1 = supabase.from('users').select(['username', 'status']).eq('status', 'ONLINE')
const f2 = supabase.from('users').select('username, status').eq('status', 'ONLINE')
type _51m = Expect<Equal<Data<typeof f1>, { username: string; status: 'ONLINE' }[]>>
type _51n = Expect<Equal<Data<typeof f1>, Data<typeof f2>>>
const f3 = supabase.from('users').select(['username', 'status']).not('status', 'is', null)
type _51o = Expect<Equal<Data<typeof f3>, { username: string; status: Status }[]>>
// the filter of a column the list left out is still checked against the relation
const f4 = supabase.from('users').select(['username']).eq('status', 'ONLINE')
type _51oa = Expect<Equal<Data<typeof f4>, { username: string }[]>>

// ---- another relation
const v = supabase.from('channels').select(['id', 'slug'])
type _51p = Expect<Equal<Data<typeof v>, { id: number; slug: string | null }[]>>

// ---- the rows a write returns
const w1 = supabase.from('users').insert({ username: 'x' }).select(['username', 'status'])
const w2 = supabase.from('users').insert({ username: 'x' }).select('username, status')
type _51q = Expect<Equal<Data<typeof w1>, { username: string; status: Status | null }[]>>
type _51r = Expect<Equal<Data<typeof w1>, Data<typeof w2>>>
const w3 = supabase
  .from('users')
  .update({ status: 'ONLINE' })
  .eq('username', 'x')
  .select(['status'])
type _51s = Expect<Equal<Data<typeof w3>, { status: Status | null }[]>>
const w4 = supabase.from('users').upsert({ username: 'x' }).select(['username']).single()
type _51t = Expect<Equal<Data<typeof w4>, { username: string }>>
const w5 = supabase.from('users').delete().eq('username', 'x').select(['username', 'status'])
type _51u = Expect<Equal<Data<typeof w5>, { username: string; status: Status | null }[]>>
// a write without a select returns nothing, a list is a select
const w6 = supabase.from('users').insert({ username: 'x' })
type _51v = Expect<Equal<Data<typeof w6>, null>>
// a write is checked against the relation's own columns
// @ts-expect-error No overload matches this call.
supabase.from('users').insert({ username: 'x' }).select(['nope'])
const insertUser = supabase.from('users').insert({ username: 'x' })
// @ts-expect-error No overload matches this call.
insertUser.select([] as const)

// ---- the select string is unchanged
const unchanged = supabase.from('users').select('username')
type _51w = Expect<Equal<Data<typeof unchanged>, { username: string }[]>>
// an explicit type argument keeps the form it has: a select string and an option bag
const explicit = supabase.from('users').select<'username', { count: 'exact' }>('username', {
  count: 'exact',
})
type _51x = Expect<Equal<Data<typeof explicit>, { username: string }[]>>
// a v2 row type in its place is still not an option bag
// @ts-expect-error has no properties in common with type 'SelectOptions'
supabase.from('users').select<string, { username: string }>('username')
// and a rpc is selected with a string
// @ts-expect-error No overload matches this call.
supabase.rpc('get_online_users').select(['username'])

// ---- an untyped client reads any column and any row
declare const untyped: PostgrestClient<any>
const un = untyped.from('anything').select(['a', 'b'])
type _51y = Expect<Equal<Data<typeof un>, any[]>>

// ---- what a declaration says about a column is what a list reads, string for string (fixture/overrides.d.ts)
const ovr = supabase.schema('ovr')
// a narrowed text column, a shaped JSON column, a database enum left as it is
const o1 = ovr.from('cases').select(['id', 'kind', 'note', 'config'])
const o1S = ovr.from('cases').select('id, kind, note, config')
type _51z = Expect<Equal<Data<typeof o1>, Data<typeof o1S>>>
type _51za = Expect<
  Equal<
    Data<typeof o1>,
    {
      id: number
      kind: 'open' | 'closed' | null
      note: 'gift' | 'rush' | null
      config: CaseConfig | null
    }[]
  >
>
// a NOT NULL document with a required member
const o2 = ovr.from('cases').select(['settings', 'quantity'])
const o2S = ovr.from('cases').select('settings, quantity')
type _51zb = Expect<Equal<Data<typeof o2>, Data<typeof o2S>>>
type _51zc = Expect<Equal<Data<typeof o2>, { settings: ServiceSettings; quantity: number }[]>>
// a view column declared non-null
const o3 = ovr.from('cases_view').select(['label', 'label_raw'])
const o3S = ovr.from('cases_view').select('label, label_raw')
type _51zd = Expect<Equal<Data<typeof o3>, Data<typeof o3S>>>
type _51ze = Expect<Equal<Data<typeof o3>, { label: string; label_raw: string | null }[]>>
// the enum the declaration widens keeps the label the database does not list, and a filter on it narrows to it
const o4 = ovr.from('cases').select(['id', 'lane'])
const o4S = ovr.from('cases').select('id, lane')
type _51zf = Expect<Equal<Data<typeof o4>, Data<typeof o4S>>>
type _51zg = Expect<
  Equal<Data<typeof o4>, { id: number; lane: 'open' | 'closed' | 'fly' | null }[]>
>
const o5 = ovr.from('cases').select(['id', 'lane']).eq('lane', 'fly')
type _51zh = Expect<Equal<Data<typeof o5>, { id: number; lane: 'fly' }[]>>
// the rows a write returns carry the declaration too
const o6 = ovr.from('cases').insert({ quantity: 1 }).select(['lane', 'note'])
type _51zi = Expect<
  Equal<Data<typeof o6>, { lane: 'open' | 'closed' | 'fly' | null; note: 'gift' | 'rush' | null }[]>
>

// ---- a repository over a table, written the way a caller that picks the columns writes it: the list is a const
// tuple type parameter, the row it selects is named with the helper, and no cast is needed
type Col = ColumnOf<DB, 'users'>
type _51zj = Expect<Equal<Col, 'username' | 'status' | 'data' | 'age_range' | 'catchphrase'>>
async function getUser<const Cols extends readonly [Col, ...Col[]]>(
  username: string,
  columns: Cols
): Promise<ColumnsRow<DB, 'users', Cols> | null> {
  const { data } = await supabase
    .from('users')
    .select(columns)
    .eq('username', username)
    .maybeSingle()
  return data
}
// the same with no annotation (the row is inferred), through more of the chain: the caller's literal tuple still
// resolves to the exact Pick, and a list of rows keeps the alias through the modifiers
async function getUserInferred<const Cols extends readonly [Col, ...Col[]]>(
  username: string,
  columns: Cols
) {
  const { data } = await supabase.from('users').select(columns).eq('username', username).single()
  return data
}
async function listUsers<const Cols extends readonly [Col, ...Col[]]>(columns: Cols) {
  const { data } = await supabase.from('users').select(columns).order('username').limit(5)
  const rows: ColumnsRow<DB, 'users', Cols>[] | null = data
  return rows
}
const gi = getUserInferred('x', ['username', 'age_range'])
type _51zk0 = Expect<
  Equal<Awaited<typeof gi>, { username: string; age_range: string | null } | null>
>
const gl = listUsers(['status'])
type _51zk1 = Expect<Equal<Awaited<typeof gl>, { status: Status | null }[] | null>>
// a literal tuple at the call site resolves to exactly the Pick of the row
const g1 = getUser('x', ['username', 'status'])
type _51zk = Expect<Equal<Awaited<typeof g1>, { username: string; status: Status | null } | null>>
const g2 = getUser('x', ['status'])
type _51zl = Expect<Equal<Awaited<typeof g2>, { status: Status | null } | null>>
// @ts-expect-error Argument of type '[]' is not assignable to parameter of type
getUser('x', [])
// @ts-expect-error Type '"nope"' is not assignable to type
getUser('x', ['nope'])
// the row of a list is the row the call selects, whatever the helper is named by
type _51zm = Expect<
  Equal<ColumnsRow<DB, 'users', readonly ['username', 'status']>, Awaited<typeof g1> & {}>
>
// a union of tuples is a union of rows
type _51zn = Expect<
  Equal<
    ColumnsRow<DB, 'users', readonly ['username'] | readonly ['status']>,
    { username: string } | { status: Status | null }
  >
>

// a list that is not a tuple may leave columns out: the row it selects is partial, and a caller that returns the
// whole `Pick` of those columns is told so
async function getLoose<C extends Col>(
  username: string,
  columns: readonly C[]
): Promise<Partial<Pick<DB['public']['Tables']['users']['Row'], C>> | null> {
  const { data } = await supabase
    .from('users')
    .select(columns)
    .eq('username', username)
    .maybeSingle()
  return data
}
const g3 = getLoose('x', ['username'] as const)
type _51zo = Expect<Equal<Awaited<typeof g3>, { username?: string } | null>>
async function getLooseAsWhole<C extends Col>(
  username: string,
  columns: readonly C[]
): Promise<Pick<DB['public']['Tables']['users']['Row'], C> | null> {
  const { data } = await supabase
    .from('users')
    .select(columns)
    .eq('username', username)
    .maybeSingle()
  // @ts-expect-error is not assignable to type 'Pick<UserRow, C> | null'
  return data
}
export { getLooseAsWhole }
