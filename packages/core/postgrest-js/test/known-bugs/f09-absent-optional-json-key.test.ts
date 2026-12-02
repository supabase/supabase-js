import { expectType, TypeEqual } from '../types'
import { withCaseRow } from './client'
import { Payload, payloadWithoutC, typed } from './typed-payload'

type C = NonNullable<Payload['c']>

test('F9: -> on an absent optional key is null', async () => {
  await withCaseRow({ price: 1, required_payload: payloadWithoutC }, async (id) => {
    const res = await typed
      .from('inference_cases')
      .select('required_payload->c')
      .eq('id', id)
      .single()
    if (res.error) throw res.error
    expect(res.data).toEqual({ c: null })
    expectType<TypeEqual<typeof res.data.c, C | null>>(true)
  })
})

test('F9: ->> on an absent optional key is null', async () => {
  await withCaseRow({ price: 1, required_payload: payloadWithoutC }, async (id) => {
    const res = await typed
      .from('inference_cases')
      .select('required_payload->>c')
      .eq('id', id)
      .single()
    if (res.error) throw res.error
    expect(res.data).toEqual({ c: null })
    expectType<TypeEqual<typeof res.data.c, string | null>>(true)
  })
})

test('F9: a path through an absent optional key is null', async () => {
  await withCaseRow({ price: 1, required_payload: payloadWithoutC }, async (id) => {
    const res = await typed
      .from('inference_cases')
      .select('required_payload->c->>street')
      .eq('id', id)
      .single()
    if (res.error) throw res.error
    expect(res.data).toEqual({ street: null })
    expectType<TypeEqual<typeof res.data.street, string | null>>(true)
  })
})
