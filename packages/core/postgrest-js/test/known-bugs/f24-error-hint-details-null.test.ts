import PostgrestError from '../../src/PostgrestError'
import { expectType } from '../types'
import { postgrest } from './client'

test('F24: PostgrestError hint and details can be null', async () => {
  const res = await postgrest.from('users').select('username').eq('username', 'nobody').single()
  expect(res.error?.code).toBe('PGRST116')
  expect(res.error?.hint).toBeNull()
  expectType<null extends PostgrestError['hint'] ? true : false>(true)
  expectType<null extends PostgrestError['details'] ? true : false>(true)
})
