import { SelectQueryError } from '../../src/select-query-parser/utils'
import { expectType } from '../types'
import { postgrest } from './client'

test('a nested !inner makes its non-inner parent embed nullable', async () => {
  const res = await postgrest
    .from('messages')
    .select('id, channels(id, channel_details!inner(id))')
    .in('id', [2, 3])
    .order('id')
  if (res.error) throw res.error
  expect(res.data).toEqual([
    { id: 2, channels: { id: 2, channel_details: { id: 2 } } },
    { id: 3, channels: null },
  ])
  expectType<null extends (typeof res.data)[number]['channels'] ? true : false>(true)
})

// Views filter rows, so the base table's foreign key does not guarantee a match.
// non_updatable_view is `select username from users limit 1`: a message from another user has no row.
test('a to-one embed into a view is nullable', async () => {
  const inserted = await postgrest
    .from('messages')
    .insert({ message: 'view-embed', username: 'kiwicopple', channel_id: 1 })
    .select('id')
    .single()
  if (inserted.error) throw inserted.error
  try {
    const res = await postgrest
      .from('messages')
      .select('id, non_updatable_view(username)')
      .eq('id', inserted.data.id)
      .single()
    if (res.error) throw res.error
    expect(res.data.non_updatable_view).toBeNull()
    expectType<null extends typeof res.data.non_updatable_view ? true : false>(true)
  } finally {
    await postgrest.from('messages').delete().eq('id', inserted.data.id)
  }
})

// A function RETURNS <table> (not SETOF) yields an object whose fields are all null on no match.
test('!inner on a composite computed relationship keeps fields nullable', async () => {
  const res = await postgrest.from('users').select('username, get_user_profile!inner(id)')
  if (res.error) throw res.error
  expect(res.data.some((u) => u.get_user_profile.id === null)).toBe(true)
  expectType<null extends (typeof res.data)[number]['get_user_profile']['id'] ? true : false>(true)
})

// PostgREST rejects a constraint-name hint on a self-referencing FK with PGRST200.
test('a self-referencing constraint hint is flagged at the type level', async () => {
  const res = await postgrest.from('lab').select('id, kids:lab!lab_parent_fkey(id)')
  expect(res.error?.code).toBe('PGRST200')
  type Kids = NonNullable<typeof res.data>[number]['kids']
  expectType<Kids extends SelectQueryError<string> ? true : false>(true)
})
