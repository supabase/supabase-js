import { expectType, TypeEqual } from '../types'
import { postgrest, withCaseRow } from './client'

test('F21: overrideTypes replaces a primitive array column', async () => {
  await withCaseRow({ price: 1, required_payload: {}, tags: ['a'] }, async (id) => {
    const res = await postgrest
      .from('inference_cases')
      .select('id, tags')
      .eq('id', id)
      .overrideTypes<Array<{ tags: ('a' | 'b')[] }>>()
    if (res.error) throw res.error
    expect(res.data).toEqual([{ id, tags: ['a'] }])
    expectType<TypeEqual<typeof res.data, { id: number; tags: ('a' | 'b')[] }[]>>(true)
  })
})

test('F21: overrideTypes replaces a scalar rpc result', async () => {
  const res = await postgrest.rpc('get_status', { name_param: 'supabot' }).overrideTypes<'ONLINE'>()
  if (res.error) throw res.error
  expect(res.data).toBe('ONLINE')
  expectType<TypeEqual<typeof res.data, 'ONLINE'>>(true)
})
