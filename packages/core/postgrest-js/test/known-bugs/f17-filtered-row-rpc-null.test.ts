import { expectType } from '../types'
import { postgrest } from './client'

test('F17: a single-row rpc is null once a filter removes its row', async () => {
  const res = await postgrest
    .rpc('function_returning_row')
    .select('username')
    .eq('username', 'nobody')
  if (res.error) throw res.error
  expect(res.data).toBeNull()
  expectType<null extends typeof res.data ? true : false>(true)
})
