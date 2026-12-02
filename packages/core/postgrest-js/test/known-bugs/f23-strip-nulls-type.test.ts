import { expectType } from '../types'
import { postgrest } from './client'

test('F23: stripNulls() makes null-valued fields absent', async () => {
  const res = await postgrest
    .from('users')
    .select('username, data')
    .eq('username', 'kiwicopple')
    .single()
    .stripNulls()
  if (res.error) throw res.error
  expect(res.data).toEqual({ username: 'kiwicopple' })
  expectType<{ username: string } extends typeof res.data ? true : false>(true)
})
