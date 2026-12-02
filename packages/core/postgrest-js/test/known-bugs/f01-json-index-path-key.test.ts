import { expectType, TypeEqual } from '../types'
import { postgrest, withCaseRow } from './client'

// At the top level PostgREST names a path that ends in an array index after the last key.
test('F1: a top-level path ending in an index is named after the last key', async () => {
  await withCaseRow({ price: 1, required_payload: {}, tags: ['t'] }, async (id) => {
    const res = await postgrest.from('inference_cases').select('tags->0').eq('id', id).single()
    if (res.error) throw res.error
    expect(res.data).toEqual({ tags: 't' })
    expectType<TypeEqual<keyof typeof res.data, 'tags'>>(true)
  })
})
