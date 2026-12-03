import { SelectQueryError } from '../../src/select-query-parser/utils'
import { expectType } from '../types'
import { postgrest } from './client'

// supabase/supabase-js#2517 (runtime half): PostgREST rejects a constraint-name hint on a
// self-referencing FK with PGRST200, while the types accept it as a valid to-many embed.
test('#2517: a self-referencing constraint hint is flagged at the type level', async () => {
  const res = await postgrest.from('lab').select('id, kids:lab!lab_parent_fkey(id)')
  expect(res.error?.code).toBe('PGRST200')
  type Kids = NonNullable<typeof res.data>[number]['kids']
  expectType<Kids extends SelectQueryError<string> ? true : false>(true)
})
