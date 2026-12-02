import { expectType } from '../types'
import { postgrest } from './client'

test('F12: a void function returns data null', async () => {
  const res = await postgrest.rpc('void_func')
  if (res.error) throw res.error
  expect(res.data).toBeNull()
  expectType<null extends typeof res.data ? true : false>(true)
})
