import { expectType, TypeEqual } from '../types'
import { postgrest } from './client'

// public.get_personal_users() RETURNS SETOF personal.users.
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
