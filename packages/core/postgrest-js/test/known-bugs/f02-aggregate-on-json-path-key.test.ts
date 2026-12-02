import { expectType, TypeEqual } from '../types'
import { postgrest, withCaseRow } from './client'

test('F2: an aggregate over a JSON path is named after the aggregate', async () => {
  await withCaseRow({ price: 1, required_payload: { a: 'x' } }, async (id) => {
    const res = await postgrest
      .from('inference_cases')
      .select('required_payload->>a.max()')
      .eq('id', id)
      .single()
    if (res.error) throw res.error
    expect(res.data).toEqual({ max: 'x' })
    expectType<TypeEqual<keyof typeof res.data, 'max'>>(true)
  })
})
