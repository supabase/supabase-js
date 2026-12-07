import { expectType, TypeEqual } from '../types'
import { postgrest, withCaseRow } from './client'
import { Payload, payloadWithoutC, typed } from './typed-payload'

type C = NonNullable<Payload['c']>

test('-> on an absent optional key is null', async () => {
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

test('->> on an absent optional key is null', async () => {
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

test('a path through an absent optional key is null', async () => {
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

test('an indexed path into a nullable typed column keeps the null', async () => {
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

// The test schema types `Json` as `unknown`.
test('a JSON path on an unknown-typed column resolves', async () => {
  const res = await postgrest.from('users').select('data->foo').eq('username', 'supabot').single()
  if (res.error) throw res.error
  expect(res.data).toEqual({ foo: null })
  expectType<TypeEqual<keyof typeof res.data, 'foo'>>(true)
})

test('->> on a string key followed by ::int4 is typed as a number', async () => {
  await withCaseRow(
    { price: 1, required_payload: { a: '12', b: 7, d: 'x', e: true, f: [] } },
    async (id) => {
      const res = await typed
        .from('inference_cases')
        .select('n:required_payload->>a::int4')
        .eq('id', id)
        .single()
      if (res.error) throw res.error
      expect(res.data).toEqual({ n: 12 })
      expectType<TypeEqual<typeof res.data, { n: number }>>(true)
    }
  )
})
