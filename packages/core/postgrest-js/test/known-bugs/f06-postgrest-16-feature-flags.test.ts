import { PostgrestClient } from '../../src/index'
import { expectType, TypeEqual } from '../types'
import { Database } from '../types.generated'
import { REST_URL } from './client'

// The local stack runs PostgREST 16.5; 15+ must keep the 13/14 features.
const postgrest = new PostgrestClient<Database, { PostgrestVersion: '16.5' }>(REST_URL)

test('F6: a to-many spread is allowed with PostgrestVersion 16.5', async () => {
  const res = await postgrest
    .from('users')
    .select('username,...messages(id)')
    .eq('username', 'supabot')
    .single()
  if (res.error) throw res.error
  expect(res.data).toEqual({ username: 'supabot', id: expect.any(Array) })
  expectType<TypeEqual<typeof res.data, { username: string; id: number[] }>>(true)
})
