import { expectType } from '../types'
import { postgrest } from './client'

// A function RETURNS <table> (not SETOF) yields an object whose fields are all null on no match.
test('F16: !inner on a composite computed relationship keeps fields nullable', async () => {
  const res = await postgrest.from('users').select('username, get_user_profile!inner(id)')
  if (res.error) throw res.error
  expect(res.data.some((u) => u.get_user_profile.id === null)).toBe(true)
  expectType<null extends (typeof res.data)[number]['get_user_profile']['id'] ? true : false>(true)
})

test('F16: rpc() of a composite function with no match has null fields', async () => {
  const res = await postgrest.rpc('get_user_profile', {
    user_row: {
      username: 'nobody',
      data: null,
      age_range: null,
      catchphrase: null,
      status: 'ONLINE',
    },
  })
  if (res.error) throw res.error
  expect(res.data).toEqual({ id: null, username: null })
  expectType<null extends typeof res.data.id ? true : false>(true)
})
