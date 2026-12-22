import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'
declare const full: boolean
declare const cols: string

// 1. planned | unplanned rejected in strict mode
// @ts-expect-error not indexed by @supabase/postgrest-mapper: the scanner couldn't connect this select to a relation in the same file. Call
supabase.from('users').select(full ? 'username' : 'username, nope2')
// an unindexed literal on its own
// @ts-expect-error not indexed by @supabase/postgrest-mapper: the scanner couldn't connect this select to a relation in the same file
supabase.from('users').select('username, catchphrase, age_range')
// ... on a mutation
// @ts-expect-error not indexed by @supabase/postgrest-mapper: the scanner couldn't connect this select to a relation in the same file. Call
supabase.from('users').update({ username: 'x' }).select('catchphrase')

// planned, '*' and dynamic still fine
supabase.from('users').select('username')
supabase.from('users').select('*')
supabase.from('users').select()
supabase.from('users').select(cols)

// 6. missing operand entry rejected
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no operand entry for this column in this select. Check the scanner resolved t
supabase.from('messages').select('id, channels(id)').eq('channels.slug', 'x')
// `.match` rejects the same unindexed operand on its key
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no operand entry for this column in this select. Check the scanner resolved t
supabase.from('messages').select('id, channels(id)').match({ 'channels.slug': 'x' })
// an order column is looked up as an order: an unindexed one is rejected, an indexed one is fine
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no operand entry for this column in this select. Check the scanner resolved t
supabase.from('messages').select('id, channels(id)').order('channels(slug)')
supabase.from('messages').select('id, channels(id)').order('channels(id)')
// plain columns, dynamic columns and indexed operands are fine
supabase.from('messages').select('id, channels(id)').eq('channel_id', 1).eq('channels.id', 1)
supabase.from('messages').select('id, channels(id)').eq('channels.id', 1).eq(cols, 1)
// a referencedTable filter column belongs to the embed, so it needs no root operand entry
supabase
  .from('messages')
  .select('id, channels(id)')
  .filter('slug', 'eq', 'x', { referencedTable: 'channels' })

// 8. wrong key set rejected on args
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no planned call matches this rpc name, argument key set and method
supabase.rpc('get_status', { nam: 'x' })
// no args at all: the rejection lands on the function name
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no planned call matches this rpc name, argument key set and method
supabase.rpc('get_status')

// the planner answered the unnamed json parameter with the overload that takes the whole POST body, which the mapper
// prints as the call of any key set (`keys: string`): an object with whatever keys, or none, is planned
declare const body: { a: number; b?: string }
const bd1 = supabase.rpc('polymorphic_function_with_unnamed_jsonb', {})
type _bd1 = Expect<Equal<Data<typeof bd1>, 'post'>>
const bd2 = supabase.rpc('polymorphic_function_with_unnamed_jsonb', { a: 1, c: [1, 2] })
type _bd2 = Expect<Equal<Data<typeof bd2>, 'post'>>
const bd3 = supabase.rpc('polymorphic_function_with_unnamed_jsonb', body)
type _bd3 = Expect<Equal<Data<typeof bd3>, 'post'>>
const bd4 = supabase.rpc('polymorphic_function_with_unnamed_jsonb')
type _bd4 = Expect<Equal<Data<typeof bd4>, 'post'>>
const bd5 = supabase.rpc('polymorphic_function_with_unnamed_jsonb', { '': { a: 1 } })
type _bd5 = Expect<Equal<Data<typeof bd5>, 'post'>>
// GET and HEAD name the parameter: the planner planned the key set '' only, so any other is still unplanned
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no planned call matches this rpc name, argument key set and method
supabase.rpc('polymorphic_function_with_unnamed_jsonb', { a: 1 }, { get: true })
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no planned call matches this rpc name, argument key set and method
supabase.rpc('polymorphic_function_with_unnamed_jsonb', {}, { head: true })
// a function with no body call in its entry is still held to the key sets that were planned
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no planned call matches this rpc name, argument key set and method
supabase.rpc('get_status', { nam: 'x' }, { get: false })

// 10. a rejected literal can't be rescued by cast; widening the argument can
// @ts-expect-error not indexed by @supabase/postgrest-mapper: the scanner couldn't connect this select to a relation in the same file. Call
supabase.from('users').select('id, nope').cast<{ id: number }>()
const esc = supabase
  .from('users')
  .select(cols as string)
  .cast<{ id: number }>()
type _10s = Expect<Equal<Data<typeof esc>, { id: number }[]>>
const esc1 = supabase
  .from('users')
  .select(cols as string)
  .cast<{ id: number }>()
  .single()
type _10s2 = Expect<Equal<Data<typeof esc1>, { id: number }>>

// an rpc re-select with no f|...|<q> entry is unplanned too
// @ts-expect-error not indexed by @supabase/postgrest-mapper: the scanner couldn't connect this select to a relation in the same file. Call
supabase.rpc('get_status', { name_param: 'x' }).select('id')

// 3. rpc: a key set or method with no planned call is TS2345 on args (or on the name with none)
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no planned call matches this rpc name, argument key set and method
supabase.rpc('find_partial', { cid: 1, search: 'x' })
declare const optionalSearch: { cid: number; search?: string }
// one possible key set of the union is unplanned
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no planned call matches this rpc name, argument key set and method
supabase.rpc('find_partial', optionalSearch)
supabase.rpc('find_partial', { cid: 1 })
// cid is required
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no planned call matches this rpc name, argument key set and method
supabase.rpc('find_messages', { search: 'x' })
// no HEAD / GET call planned
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no planned call matches this rpc name, argument key set and method
supabase.rpc('get_user_messages', { user_name: 'x' }, { head: true })
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no planned call matches this rpc name, argument key set and method
supabase.rpc('get_user_messages', { user_name: 'x' }, { get: true })
// a call planned only for POST is unplanned under GET: the method is exact
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no planned call matches this rpc name, argument key set and method
supabase.rpc('post_only', { n: 1 }, { get: true })
// head: boolean may send POST or HEAD: both must be planned
declare const maybeHead: boolean
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no planned call matches this rpc name, argument key set and method
supabase.rpc('get_user_messages', { user_name: 'x' }, { head: maybeHead })
supabase.rpc('ping', { n: 1 }, { head: maybeHead })
// planned methods are fine
supabase.rpc('ping', { n: 1 }, { head: true })
supabase.rpc('get_status', { name_param: 'x' }, { get: true })
supabase.rpc('get_online_users', {}, { get: true })

// 4. rpc operand with no call entry for the possible key set
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no operand entry for this column in this select. Check the scanner resolved t
supabase.rpc('find_partial', { cid: 1 }).eq('channels.slug', 'x')
supabase.rpc('find_partial', { cid: 1 }).eq('channels.id', 1)

// 7. a non-plain filter column with no operand entry is rejected (rpc: no entry at all)
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no operand entry for this column in this select. Check the scanner resolved t
supabase.from('messages').select('id, channels(id)').eq('channels.nope', 1)
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no operand entry for this column in this select. Check the scanner resolved t
supabase.from('messages').select('id, ...channels(channel_key:id)').eq('channel_key', 1)
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no operand entry for this column in this select. Check the scanner resolved t
supabase.rpc('find_messages', { cid: 1 }).eq('channels.nope', 1)

// 2. head does not rescue an unplanned select
// @ts-expect-error not indexed by @supabase/postgrest-mapper: the scanner couldn't connect this select to a relation in the same file
supabase.from('users').select('username, catchphrase, age_range', { head: true })
supabase.from('users').select('username', { head: true })

// NeverKeys: `{ name_param: undefined }` sends nothing, and the empty key set has no planned call
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no planned call matches this rpc name, argument key set and method
supabase.rpc('get_status', { name_param: undefined })
// a scalar rpc has `source: never`: no column a plain filter could name
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no operand entry for this column in this select. Check the scanner resolved t
supabase.rpc('get_status', { name_param: 'x' }).eq('username', 'x')

// 4. rpc by signature: an argument object whose requests can't all be dispatched is an error, never a silent `any`
// a key outside the signature that may be sent
declare const strayKey: { id: number; a?: number; stray?: number }
// @ts-expect-error not indexed by @supabase/postgrest-mapper: no planned call matches this rpc name, argument key set and method
supabase.rpc('sig_fn', strayKey)
// keys that can't be listed
declare const unlisted: { id: number; [key: string]: number | undefined }
// @ts-expect-error cannot tell which planned call this rpc takes
supabase.rpc('sig_fn', unlisted)
// a signature call needs no key set to be planned: a subset the project never calls is fine
const sg = supabase.rpc('sig_fn', { id: 1, g: 2, v: 'x' })
type _4s = Expect<Equal<Data<typeof sg>, 'post'>>
