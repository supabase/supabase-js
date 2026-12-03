import { MergeDeep } from 'type-fest'
import { PostgrestClient } from '../../src/index'
import { Database } from '../types.generated'
import { expectType, TypeEqual } from '../types'
import { postgrest, REST_URL } from './client'

// public.get_personal_users() RETURNS SETOF personal.users.
// The typegen (supabase/sdk packages/postgrest-typegen, rpc.ts) emits SetofOptions.to as the bare
// relation name 'users', so rpc.ts resolves it against public.users. The cross-schema fallback from
// #1900 only triggers for names absent from the calling schema, such as 'public.users' in its test.
// Order of the fix: make the inference pass the schema-qualified test below first, and only then
// change the typegen to emit 'personal.users'. Emitting it today would still leak computed fields.
async function personalRows() {
  const res = await postgrest.schema('personal').from('users').select('*')
  if (res.error) throw res.error
  return res.data
}

test('F20: SetofOptions resolves the target in the function return schema', async () => {
  const expected = await personalRows()
  const res = await postgrest.rpc('get_personal_users').select('*')
  if (res.error) throw res.error
  expect(res.data).toEqual(expected)
  expectType<TypeEqual<typeof res.data, typeof expected>>(true)
})

test('F22: an rpc returning table rows drops computed fields without select()', async () => {
  const expected = await personalRows()
  const res = await postgrest.rpc('get_personal_users')
  if (res.error) throw res.error
  expect(res.data).toEqual(expected)
  expectType<TypeEqual<typeof res.data, typeof expected>>(true)
})

// The output supabase/sdk's typegen should emit once it qualifies cross-schema relations. This must
// pass in postgrest-js before that typegen change ships; the plain F20 test turns green only after both.
test('F20: a schema-qualified SetofOptions.to keeps computed fields out of *', async () => {
  type QualifiedDb = MergeDeep<
    Database,
    { public: { Functions: { get_personal_users: { SetofOptions: { to: 'personal.users' } } } } }
  >
  const expected = await personalRows()
  const res = await new PostgrestClient<QualifiedDb>(REST_URL).rpc('get_personal_users').select('*')
  if (res.error) throw res.error
  expect(res.data).toEqual(expected)
  expectType<TypeEqual<typeof res.data, typeof expected>>(true)
})
