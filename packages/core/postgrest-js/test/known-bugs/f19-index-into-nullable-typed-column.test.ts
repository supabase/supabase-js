import { expectType, TypeEqual } from '../types'
import { withCaseRow } from './client'
import { typed } from './typed-payload'

test('F19: an indexed path into a nullable typed column keeps the null', async () => {
  await withCaseRow({ price: 1, required_payload: {}, optional_payload: null }, async (id) => {
    const res = await typed
      .from('inference_cases')
      .select('f0:optional_payload->f->>0')
      .eq('id', id)
      .single()
    if (res.error) throw res.error
    expect(res.data).toEqual({ f0: null })
    expectType<TypeEqual<typeof res.data.f0, string | null>>(true)
  })
})
