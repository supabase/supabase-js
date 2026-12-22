import type { FilterCondition, FilterTree } from '../../../src/index'
import { supabase } from '../client'
import type { Data, Equal, Expect } from '../helpers'
declare const col: string
declare const op: string
declare const raw: string
declare const more: FilterCondition[]

// An embed (`channels`, printed with `kind: 'embed'`) has no value to compare: the only filter it takes is a test for
// null. The columns inside it (`channels.id`) are ordinary columns.

// ---- accepted: null tests
const a1 = supabase.from('messages').select('id, channels(id)').is('channels', null)
type _a1 = Expect<Equal<Data<typeof a1>[number]['id'], number>>
supabase.from('messages').select('id, channels(id)').not('channels', 'is', null)
supabase.from('messages').select('id, channels(id)').filter('channels', 'is', null)
supabase.from('messages').select('id, channels(id)').filter('channels', 'not.is', null)
supabase.from('messages').select('id, channels(id)').filter('channels', 'is', 'null')
supabase
  .from('messages')
  .select('id, channels(id)')
  .or([{ column: 'channels', operator: 'is', value: null }])
supabase
  .from('messages')
  .select('id, channels(id)')
  .or([{ not: { column: 'channels', operator: 'is', value: null } }])
// an alias, a spread and a nested embed are embeds too
supabase.from('messages').select('id, chan:channels(id)').is('chan', null)
supabase.from('messages').select('id, ...channels(slug)').not('channels', 'is', null)
supabase
  .from('messages')
  .select('id, channels(id, channel_details(id))')
  .not('channels.channel_details', 'is', null)

// ---- accepted: what the embed's columns take
supabase.from('messages').select('id, channels(id)').eq('channels.id', 1)
supabase.from('messages').select('id, channels(id)').in('channels.id', [1, 2])
supabase.from('messages').select('id, channels(id)').not('channels.id', 'eq', 1)

// ---- accepted: the escape hatches
supabase.from('messages').select('id, channels(id)').eq(col, 1)
supabase.from('messages').select('id, channels(id)').filter(col, 'eq', 1)
supabase.from('messages').select('id, channels(id)').not(col, 'eq', 1)
supabase.from('messages').select('id, channels(id)').or('channels.not.is.null,id.eq.1')
supabase.from('messages').select('id, channels(id)').or(`channels.eq.${raw}`)
// a filter through `referencedTable` is on the embed's own column
supabase
  .from('messages')
  .select('id, channels(id)')
  .filter('id', 'eq', 1, { referencedTable: 'channels' })
// an operator that isn't a literal can't be told
supabase.from('messages').select('id, channels(id)').not('channels', op, null)

// ---- rejected: any other filter on the embed
// prettier-ignore
// @ts-expect-error an embedded resource can only be tested for null
supabase.from('messages').select('id, channels(id)').eq('channels', 1)
// prettier-ignore
// @ts-expect-error an embedded resource can only be tested for null
supabase.from('messages').select('id, channels(id)').neq('channels', 1)
// prettier-ignore
// @ts-expect-error an embedded resource can only be tested for null
supabase.from('messages').select('id, channels(id)').gt('channels', 1)
// prettier-ignore
// @ts-expect-error an embedded resource can only be tested for null
supabase.from('messages').select('id, channels(id)').in('channels', [1])
// prettier-ignore
// @ts-expect-error an embedded resource can only be tested for null
supabase.from('messages').select('id, channels(id)').like('channels', 'a%')
// prettier-ignore
// @ts-expect-error an embedded resource can only be tested for null
supabase.from('messages').select('id, channels(id)').contains('channels', { a: 1 })
// prettier-ignore
// @ts-expect-error an embedded resource can only be tested for null
supabase.from('messages').select('id, channels(id)').match({ channels: 1 })
// prettier-ignore
// @ts-expect-error an embedded resource can only be tested for null
supabase.from('messages').select('id, channels(id)').is('channels', true)
// prettier-ignore
// @ts-expect-error an embedded resource can only be tested for null
supabase.from('messages').select('id, channels(id)').is('channels', false)
// prettier-ignore
// @ts-expect-error an embedded resource can only be tested for null
supabase.from('messages').select('id, channels(id)').not('channels', 'eq', 1)
// prettier-ignore
// @ts-expect-error an embedded resource can only be tested for null
supabase.from('messages').select('id, channels(id)').not('channels', 'is', true)
// prettier-ignore
// @ts-expect-error an embedded resource can only be tested for null
supabase.from('messages').select('id, channels(id)').filter('channels', 'eq', 1)
// prettier-ignore
// @ts-expect-error an embedded resource can only be tested for null
supabase.from('messages').select('id, channels(id)').filter('channels', 'is', true)
// prettier-ignore
// @ts-expect-error an embedded resource can only be tested for null
supabase.from('messages').select('id, channels(id)').or([{ column: 'channels', operator: 'is', value: true }])
// prettier-ignore
// @ts-expect-error an embedded resource can only be tested for null
supabase.from('messages').select('id, channels(id)').or([{ column: 'channels', operator: 'eq', value: 1 }])
// prettier-ignore
// @ts-expect-error an embedded resource can only be tested for null
supabase.from('messages').select('id, channels(id)').or([{ not: { column: 'channels', operator: 'in', value: [1] } }])
// the message names the embed
// prettier-ignore
// @ts-expect-error PGRST100 at 'chan': an embedded resource can only be tested for null (is.null, not.is.null)
supabase.from('messages').select('id, chan:channels(id)').eq('chan', 1)
// a nested embed and a spread
// prettier-ignore
// @ts-expect-error an embedded resource can only be tested for null
supabase.from('messages').select('id, channels(id, channel_details(id))').eq('channels.channel_details', 1)
// prettier-ignore
// @ts-expect-error an embedded resource can only be tested for null
supabase.from('messages').select('id, ...channels(slug)').eq('channels', 1)

// ---- a condition list typed `FilterCondition[]` is not checked, but the literal conditions next to it are (a literal
// after a leading spread is inferred into the array's element type by TypeScript 5.1, which leaves nothing to check)
// prettier-ignore
// @ts-expect-error an embedded resource can only be tested for null
supabase.from('messages').select('id, channels(id)').or([{ column: 'channels', operator: 'eq', value: 1 }, ...more])
// prettier-ignore
// @ts-expect-error Type 'string' is not assignable to type 'number'
supabase.from('messages').select('id').or([{ column: 'id', operator: 'eq', value: 'wrong' }, ...more])
// prettier-ignore
// @ts-expect-error an embedded resource can only be tested for null
supabase.from('messages').select('id, channels(id)').or([{ and: [{ column: 'channels', operator: 'eq', value: 1 }, ...more] }])
supabase.from('messages').select('id, channels(id)').or(more)
supabase
  .from('messages')
  .select('id, channels(id)')
  .or([{ column: 'channels', operator: 'is', value: null }, ...more])
supabase
  .from('messages')
  .select('id')
  .or([{ column: 'id', operator: 'eq', value: 1 }, ...more])

// ---- a node that is a union of a general condition and a literal group: the group is checked, the condition is not
declare const leaf: FilterCondition
declare const tree: FilterTree
declare const flag: boolean
const wrongGroup = { and: [{ column: 'id', operator: 'eq', value: 'wrong' }] } as const
const rightGroup = { and: [{ column: 'id', operator: 'eq', value: 1 }] } as const
// prettier-ignore
// @ts-expect-error Type 'FilterCondition | { readonly and: readonly [{ readonly column: "id"; readonly operator: "eq"; readonly value: "wrong"; }]; }' is not assignable
supabase.from('messages').select('id').or([{ not: flag ? leaf : wrongGroup }])
// prettier-ignore
// @ts-expect-error Type 'FilterCondition | { readonly and: readonly [{ readonly column: "id"; readonly operator: "eq"; readonly value: "wrong"; }]; }' is not assignable
supabase.from('messages').select('id').or([flag ? leaf : wrongGroup])
// prettier-ignore
// @ts-expect-error Type 'FilterCondition | { readonly and: readonly [{ readonly column: "id"; readonly operator: "eq"; readonly value: "wrong"; }]; }' is not assignable
supabase.from('messages').select('id').or([{ or: [flag ? leaf : wrongGroup] }])
supabase
  .from('messages')
  .select('id')
  .or([{ not: flag ? leaf : rightGroup }])
supabase
  .from('messages')
  .select('id')
  .or([flag ? leaf : rightGroup])
// ... a node typed as the general `FilterTree` is still let through, with the group in the union
supabase
  .from('messages')
  .select('id')
  .or([flag ? tree : wrongGroup])
supabase
  .from('messages')
  .select('id')
  .or([{ not: flag ? leaf : rightGroup }, tree])
// prettier-ignore
// @ts-expect-error Type 'FilterCondition | { readonly and: readonly [{ readonly column: "id"; readonly operator: "eq"; readonly value: "wrong"; }]; }' is not assignable
supabase.from('messages').select('id').or([{ not: flag ? leaf : wrongGroup }, tree])
