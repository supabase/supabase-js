import { expectType, TypeEqual } from '../types'
import { Database } from '../types.generated'
import { postgrest, withCaseRow } from './client'

type UserStatus = Database['public']['Enums']['user_status']

test('F5: max() of an enum column has the enum type', async () => {
  await withCaseRow({ price: 1, required_payload: {}, status: 'ONLINE' }, async (id) => {
    const res = await postgrest.from('inference_cases').select('status.max()').eq('id', id).single()
    if (res.error) throw res.error
    expect(res.data).toEqual({ max: 'ONLINE' })
    expectType<TypeEqual<typeof res.data, { max: UserStatus | null }>>(true)
  })
})

test('F5: min() of a text column is a string', async () => {
  await withCaseRow({ price: 1, required_payload: {}, note: 'x' }, async (id) => {
    const res = await postgrest.from('inference_cases').select('note.min()').eq('id', id).single()
    if (res.error) throw res.error
    expect(res.data).toEqual({ min: 'x' })
    expectType<TypeEqual<typeof res.data, { min: string | null }>>(true)
  })
})
