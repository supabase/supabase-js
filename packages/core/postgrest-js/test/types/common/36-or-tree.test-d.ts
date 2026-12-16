import { supabase } from '../client'
import type { FilterCondition, FilterTree } from '../../../src/index'
import type { GenericDatabase, PostgrestClient } from '../../../src/index'
import type { Data, Equal, Expect, Status } from '../helpers'
declare const input: string
declare const terms: string[]
declare const col: string
declare const raw: string
declare const tree: FilterTree[]
declare const generic: PostgrestClient<GenericDatabase>
declare const anyValue: unknown
declare const flag: boolean
declare const maybeRef: { referencedTable?: string }

// `.or([...])` checks each condition like the filter method of its operator: the column like `.eq()`'s, the value like
// the value of `.eq()`, `.in()`, `.is()`, `.contains()`, ...
supabase
  .from('users')
  .select('username')
  .or([
    { column: 'username', operator: 'eq', value: input },
    { column: 'status', operator: 'neq', value: 'ONLINE' },
    { column: 'status', operator: 'in', value: ['ONLINE', 'OFFLINE'] },
    { column: 'username', operator: 'is', value: null },
    { column: 'username', operator: 'isdistinct', value: 'x' },
    { column: 'username', operator: 'like', value: 'a%' },
    { column: 'username', operator: 'imatch', value: '^a' },
    { column: 'data', operator: 'cs', value: { theme: 'dark' } },
    { column: 'age_range', operator: 'ov', value: ['a'] },
    { column: 'age_range', operator: 'adj', value: '[1,2)' },
    { column: 'catchphrase', operator: 'wfts', value: 'fat rat', config: 'english' },
    { column: 'catchphrase', operator: 'fts', value: 'fat' },
  ])
// groups nest, and `not` takes a condition or a group
supabase
  .from('users')
  .select('username')
  .or([
    {
      and: [
        { column: 'username', operator: 'eq', value: 'a' },
        { not: { column: 'status', operator: 'is', value: null } },
      ],
    },
    {
      not: {
        or: [
          { column: 'username', operator: 'eq', value: 'b' },
          { and: [{ column: 'status', operator: 'eq', value: 'ONLINE' }] },
        ],
      },
    },
  ])
// a column with a JSON path is a column of the root
supabase
  .from('users')
  .select('username, data')
  .or([{ column: 'data->theme', operator: 'eq', value: 'dark' }])

// ---- a value of the wrong type is reported on the condition, whichever the operator
// prettier-ignore
// @ts-expect-error Type '"AWAY"' is not assignable to type
supabase.from('users').select('username').or([{ column: 'status', operator: 'eq', value: 'AWAY' }])
// prettier-ignore
// @ts-expect-error Type 'number' is not assignable to type
supabase.from('users').select('username').or([{ column: 'username', operator: 'gt', value: 1 }])
// prettier-ignore
// @ts-expect-error Type 'null' is not assignable to type
supabase.from('users').select('username').or([{ column: 'username', operator: 'eq', value: null }])
// prettier-ignore
// @ts-expect-error Type 'string' is not assignable to type 'readonly
supabase.from('users').select('username').or([{ column: 'username', operator: 'in', value: 'a' }])
// prettier-ignore
// @ts-expect-error Type '"AWAY"' is not assignable to type
supabase.from('users').select('username').or([{ column: 'status', operator: 'in', value: ['AWAY'] }])
// prettier-ignore
// @ts-expect-error Type 'string' is not assignable to type 'boolean | null
supabase.from('users').select('username').or([{ column: 'username', operator: 'is', value: 'x' }])
// prettier-ignore
// @ts-expect-error Type 'number' is not assignable to type 'string'.
supabase.from('users').select('username').or([{ column: 'username', operator: 'like', value: 1 }])
// prettier-ignore
// @ts-expect-error Type 'number' is not assignable to type
supabase.from('users').select('username').or([{ column: 'data', operator: 'cs', value: 1 }])
// prettier-ignore
// @ts-expect-error Object literal may only specify known properties, and 'a' does not exist in type 'readonly unknown[]'.
supabase.from('users').select('username').or([{ column: 'age_range', operator: 'ov', value: { a: 1 } }])
// prettier-ignore
// @ts-expect-error Type 'number' is not assignable to type 'string'.
supabase.from('users').select('username').or([{ column: 'age_range', operator: 'sl', value: 1 }])
// prettier-ignore
// @ts-expect-error Type 'number' is not assignable to type 'string'.
supabase.from('users').select('username').or([{ column: 'catchphrase', operator: 'wfts', value: 1 }])
// ... in a nested group too
// prettier-ignore
// @ts-expect-error Type '"AWAY"' is not assignable to type
supabase.from('users').select('username').or([{ not: { and: [{ column: 'status', operator: 'eq', value: 'AWAY' }] } }])

// ---- `config` belongs to the text search operators
// prettier-ignore
// @ts-expect-error Type 'string' is not assignable to type 'undefined'.
supabase.from('users').select('username').or([{ column: 'username', operator: 'eq', value: 'a', config: 'english' }])
// prettier-ignore
// @ts-expect-error Type 'string' is not assignable to type 'undefined'.
supabase.from('users').select('username').or([{ column: 'username', operator: 'like', value: 'a', config: 'english' }])

// ---- the column is checked like `.eq()`'s
// prettier-ignore
// @ts-expect-error an or() tree can't filter on an embed path
supabase.from('messages').select('id').or([{ column: 'channels.id', operator: 'eq', value: 1 }])
// ... even for an embed of the select
// prettier-ignore
// @ts-expect-error an or() tree can't filter on an embed path
supabase.from('messages').select('id, channels(id)').or([{ column: 'channels.id', operator: 'eq', value: 1 }])
// prettier-ignore
// @ts-expect-error an or() tree can't filter on an embed path
supabase.from('messages').select('id, channels(id)').or([{ and: [{ column: 'channels.id', operator: 'eq', value: 1 }] }])
// `not` doesn't nest in `not`, and an operator is one of the filter operators
// prettier-ignore
// @ts-expect-error 'not' does not exist
supabase.from('users').select('username').or([{ not: { not: { column: 'username', operator: 'eq', value: 'a' } } }])
// prettier-ignore
// @ts-expect-error Type '"equals"' is not assignable to type '"match" | "eq"
supabase.from('users').select('username').or([{ column: 'username', operator: 'equals', value: 'a' }])

// ---- an array built at run time compiles
supabase
  .from('users')
  .select('username')
  .or(
    terms.map((t) => ({ column: 'username' as const, operator: 'ilike' as const, value: `%${t}%` }))
  )
// ... even with a column the type doesn't know, whose value is then unchecked
supabase
  .from('users')
  .select('username')
  .or(terms.map((t) => ({ column: col, operator: 'eq' as const, value: t })))
supabase
  .from('users')
  .select('username')
  .or([{ column: col, operator: 'eq', value: 1 }])
// a tree typed as `FilterTree[]` is accepted as it is
supabase.from('users').select('username').or(tree)
// a condition has to say which operator it is (`as const`): a widened `string` is none
const widened = { column: 'username', operator: 'eq', value: 'a' }
// @ts-expect-error Type 'string' is not assignable to type '"match" | "eq"
supabase.from('users').select('username').or([widened])

// ---- with a referencedTable the columns belong to the embed: not checked against the root, nor narrowed by it
supabase
  .from('messages')
  .select('id, channels(id)')
  .or([{ column: 'slug', operator: 'eq', value: 'x' }], { referencedTable: 'channels' })
supabase
  .from('messages')
  .select('id, channels(id)')
  .or([{ column: 'id', operator: 'eq', value: 'not a number' }], { referencedTable: 'channels' })
// prettier-ignore
// @ts-expect-error Type 'null' is not assignable to type
supabase.from('messages').select('id, channels(id)').or([{ column: 'slug', operator: 'eq', value: null }], { referencedTable: 'channels' })
// ... and a possibly-present one may
supabase
  .from('messages')
  .select('id, channels(id)')
  .or([{ column: 'slug', operator: 'eq', value: 'x' }], maybeRef)

// ---- the string form is unchanged
supabase.from('users').select('username').or('username.eq.a,status.eq.ONLINE')
supabase.from('users').select('username').or(raw, { referencedTable: 'messages' })
supabase.from('users').select('username').or(raw)
// @ts-expect-error Argument of type 'number' is not assignable to parameter of type
supabase.from('users').select('username').or(1)

// ---- an or never narrows: the result is what the builder had
const base = supabase.from('users').select('username, status')
type Plain = { username: string; status: Status | null }[]
type _36a = Expect<Equal<Data<typeof base>, Plain>>
const a = base.or([
  { column: 'status', operator: 'eq', value: 'ONLINE' },
  { column: 'status', operator: 'is', value: null },
])
type _36b = Expect<Equal<Data<typeof a>, Plain>>
// no `not null` fact either, whatever the nesting
const n = base.or([{ not: { column: 'status', operator: 'is', value: null } }])
type _36c = Expect<Equal<Data<typeof n>, Plain>>
const g = base.or([{ and: [{ column: 'status', operator: 'in', value: ['ONLINE'] }] }])
type _36d = Expect<Equal<Data<typeof g>, Plain>>
// the facts of the other filters stay
const kept = base.eq('status', 'ONLINE').or([{ column: 'username', operator: 'eq', value: 'a' }])
type _36e = Expect<Equal<Data<typeof kept>, { username: string; status: 'ONLINE' }[]>>
// a tree on root columns leaves the embeds alone
type Embeds = { id: number; channels: { id: number } }[]
const root = supabase
  .from('messages')
  .select('id, channels(id)')
  .or([{ column: 'message', operator: 'eq', value: 'x' }])
type _36f = Expect<Equal<Data<typeof root>, Embeds>>
// a referencedTable one turns that embed null, like `.filter()` with the option
const ref = supabase
  .from('messages')
  .select('id, channels(id)')
  .or([{ column: 'slug', operator: 'eq', value: 'x' }], { referencedTable: 'channels' })
type _36g = Expect<Equal<Data<typeof ref>, { id: number; channels: { id: number } | null }[]>>
// ... and a column the planner can't place widens them all
const dyn = supabase
  .from('messages')
  .select('id, channels(id)')
  .or([{ column: col, operator: 'eq', value: 'x' }])
type _36h = Expect<Equal<Data<typeof dyn>, { id: number; channels: { id: number } | null }[]>>

// ---- `in` takes an array and `is` a boolean or null, in the planned and the fallback path alike, and in the types
// that describe a tree
// prettier-ignore
// @ts-expect-error Type 'string' is not assignable to type 'readonly
generic.from('t').select('a').or([{ column: 'a', operator: 'in', value: 'x' }])
// prettier-ignore
// @ts-expect-error Type 'number' is not assignable to type 'readonly
generic.from('t').select('a').or([{ column: 'a', operator: 'in', value: 1 }])
// prettier-ignore
// @ts-expect-error Type 'string' is not assignable to type 'boolean | null
generic.from('t').select('a').or([{ column: 'a', operator: 'is', value: 'x' }])
// prettier-ignore
// @ts-expect-error Type 'number' is not assignable to type 'boolean | null
generic.from('t').select('a').or([{ not: { column: 'a', operator: 'is', value: 1 } }])
generic
  .from('t')
  .select('a')
  .or([
    { column: 'a', operator: 'in', value: [1, 'x'] },
    { column: 'a', operator: 'is', value: true },
    { column: 'a', operator: 'is', value: null },
  ])
const inOk: FilterCondition = { column: 'a', operator: 'in', value: [1, 2] }
const isOk: FilterCondition = { column: 'a', operator: 'is', value: flag }
const isNull: FilterCondition = { column: 'a', operator: 'is', value: null }
// @ts-expect-error Type 'string' is not assignable to type 'readonly unknown[]'.
const inBad: FilterCondition = { column: 'a', operator: 'in', value: 'x' }
// @ts-expect-error Type 'string' is not assignable to type 'boolean | null
const isBad: FilterCondition = { column: 'a', operator: 'is', value: 'unknown' }
// @ts-expect-error Type 'undefined' is not assignable to type 'readonly unknown[]'.
const inUndefined: FilterCondition = { column: 'a', operator: 'in', value: undefined }
// any other operator takes any value
const eqAny: FilterCondition = { column: 'a', operator: 'eq', value: anyValue }
// a tree typed `FilterTree[]` holds them too
// @ts-expect-error Type 'string' is not assignable to type 'readonly unknown[]'.
const badTree: FilterTree[] = [{ and: [{ column: 'a', operator: 'in', value: 'x' }] }]
const okTree: FilterTree[] = [{ not: { column: 'a', operator: 'is', value: false } }]
supabase.from('users').select('username').or(okTree)
// ... and a list of `FilterCondition`s
declare const conditions: FilterCondition[]
supabase.from('users').select('username').or(conditions)
