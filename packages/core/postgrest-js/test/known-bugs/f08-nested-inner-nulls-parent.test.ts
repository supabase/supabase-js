import { expectType } from '../types'
import { postgrest } from './client'

test('F8: a nested !inner makes its non-inner parent embed nullable', async () => {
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
