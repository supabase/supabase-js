import { MergeDeep } from 'type-fest'
import { PostgrestClient } from '../../src/index'
import { Database } from '../types.generated'
import { expectType, TypeEqual } from '../types'
import { REST_URL } from './client'

// supabase/supabase-js PR #2826 (remaining cases of #1639): embedding after .rpc() only works when
// SetofOptions.to is a bare name in the calling schema.
type Expected = { username: string; user_profiles: { id: number }[] }[]

test('#2826: embed after rpc whose SetofOptions.to is schema-qualified', async () => {
  type QualifiedDb = MergeDeep<
    Database,
    {
      public: {
        Functions: { function_returning_set_of_rows: { SetofOptions: { to: 'public.users' } } }
      }
    }
  >
  const client = new PostgrestClient<QualifiedDb>(REST_URL)
  const res = await client
    .rpc('function_returning_set_of_rows')
    .select('username, user_profiles(id)')
  if (res.error) throw res.error
  expect(res.data[0]).toEqual({ username: expect.any(String), user_profiles: expect.any(Array) })
  expectType<TypeEqual<typeof res.data, Expected>>(true)
})

test('#2826: embed after rpc without SetofOptions', async () => {
  type Fns = Database['public']['Functions']
  type NoSetofDb = Omit<Database, 'public'> & {
    public: Omit<Database['public'], 'Functions'> & {
      Functions: Omit<Fns, 'function_returning_set_of_rows'> & {
        function_returning_set_of_rows: Omit<Fns['function_returning_set_of_rows'], 'SetofOptions'>
      }
    }
  }
  const client = new PostgrestClient<NoSetofDb>(REST_URL)
  const res = await client
    .rpc('function_returning_set_of_rows')
    .select('username, user_profiles(id)')
  if (res.error) throw res.error
  expect(res.data[0]).toEqual({ username: expect.any(String), user_profiles: expect.any(Array) })
  expectType<TypeEqual<typeof res.data, Expected>>(true)
})
