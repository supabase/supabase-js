import { PostgrestClient } from '../src/index'
import { expectType, TypeEqual } from './types'

const postgrest = new PostgrestClient('http://localhost:54321/rest/v1')

// PostgREST finds the embed a `referencedTable` names as the first one of its level that answers to the name, by its
// alias or by the relation it embeds, in the order of the select. The write below changes nothing (the message already
// has that username): it only returns the row, so its embeds show which one the filter reached.
describe('a referencedTable filter on a write', () => {
  test('reaches the first embed of the relation, which an alias hides from the name', async () => {
    const res = await postgrest
      .from('messages')
      .update({ username: 'supabot' })
      .eq('id', 1)
      .select('id, chan:channels(id), channels(id)')
      .filter('id', 'eq', 2, { referencedTable: 'channels' })
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<
      TypeEqual<
        Result,
        { id: number; chan: { id: number } | null; channels: { id: number } | null }[]
      >
    >(true)
    expect(res.data).toEqual([{ id: 1, chan: null, channels: { id: 1 } }])
  })

  test('reaches a spread of the relation like an embed', async () => {
    const res = await postgrest
      .from('messages')
      .update({ username: 'supabot' })
      .eq('id', 1)
      .select('id, ...channels(copy:id), chan:channels(id)')
      .filter('id', 'eq', 2, { referencedTable: 'channels' })
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<
      TypeEqual<Result, { id: number; copy: number | null; chan: { id: number } | null }[]>
    >(true)
    expect(res.data).toEqual([{ id: 1, copy: null, chan: { id: 1 } }])
  })

  test('widens an embed named by its relation when it has an alias', async () => {
    const res = await postgrest
      .from('messages')
      .update({ username: 'supabot' })
      .eq('id', 1)
      .select('id, chan:channels(id)')
      .filter('id', 'eq', 2, { referencedTable: 'channels' })
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, { id: number; chan: { id: number } | null }[]>>(true)
    expect(res.data).toEqual([{ id: 1, chan: null }])
  })
})

// An embed without output (`users!inner()`) only filters: a filter on it can drop the row, but it leaves the other
// embeds alone.
describe('a filter on an embed that outputs nothing', () => {
  test('does not make another embed of the write nullable', async () => {
    const res = await postgrest
      .from('messages')
      .update({ username: 'supabot' })
      .eq('id', 1)
      .select('id, channels(id), users!inner()')
      .eq('users.username', 'supabot')
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, { id: number; channels: { id: number } }[]>>(true)
    expect(res.data).toEqual([{ id: 1, channels: { id: 1 } }])
  })
})
