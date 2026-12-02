import { expectType, TypeEqual } from '../types'
import { Database } from '../types.generated'
import { postgrest } from './client'

type Functions = Database['public']['Functions']

test('F10: single() on an rpc returning one row is that row', async () => {
  const res = await postgrest.rpc('function_returning_row').single()
  if (res.error) throw res.error
  expect(res.data).toMatchObject({ username: expect.any(String) })
  expectType<TypeEqual<typeof res.data, Functions['function_returning_row']['Returns']>>(true)
})

test('F10: maybeSingle() on a scalar rpc is the scalar', async () => {
  const res = await postgrest.rpc('get_status', { name_param: 'supabot' }).maybeSingle()
  if (res.error) throw res.error
  expect(res.data).toBe('ONLINE')
  expectType<TypeEqual<typeof res.data, Functions['get_status']['Returns'] | null>>(true)
})
