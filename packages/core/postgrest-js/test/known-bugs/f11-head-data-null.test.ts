import { expectType } from '../types'
import { postgrest } from './client'

test('F11: head: true returns data null', async () => {
  const res = await postgrest.from('users').select('username', { head: true, count: 'exact' })
  if (res.error) throw res.error
  expect(res.data).toBeNull()
  expectType<null extends typeof res.data ? true : false>(true)
})
