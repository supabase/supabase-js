import { expectType } from '../types'
import { postgrest } from './client'

// Views filter rows, so the base table's foreign key does not guarantee a match.
test('F14: a to-one embed into a view is nullable', async () => {
  const res = await postgrest.from('messages').select('id, non_updatable_view(username)')
  if (res.error) throw res.error
  expect(res.data.some((m) => m.non_updatable_view === null)).toBe(true)
  expectType<null extends (typeof res.data)[number]['non_updatable_view'] ? true : false>(true)
})
