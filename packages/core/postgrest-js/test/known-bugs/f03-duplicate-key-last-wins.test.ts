import { expectType, TypeEqual } from '../types'
import { postgrest, withCaseRow } from './client'

// PostgREST emits both keys; JSON.parse keeps the last one.
test('F3: a key selected twice has the type of its last occurrence', async () => {
  const res = await postgrest.from('channels').select('id::text,id').eq('id', 1).single()
  if (res.error) throw res.error
  expect(res.data).toEqual({ id: 1 })
  expectType<TypeEqual<typeof res.data, { id: number }>>(true)
})

test('F3: a cast column after * replaces the star column', async () => {
  await withCaseRow({ price: 1, required_payload: {} }, async (id) => {
    const res = await postgrest
      .from('inference_cases')
      .select('*,price::text')
      .eq('id', id)
      .single()
    if (res.error) throw res.error
    expect(res.data.price).toBe('1')
    expectType<TypeEqual<typeof res.data.price, string>>(true)
  })
})
