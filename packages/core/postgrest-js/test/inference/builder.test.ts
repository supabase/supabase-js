import PostgrestError from '../../src/PostgrestError'
import { expectType, TypeEqual } from '../types'
import { postgrest, withCaseRow } from './client'

test('head: true returns data null', async () => {
  const res = await postgrest.from('users').select('username', { head: true, count: 'exact' })
  if (res.error) throw res.error
  expect(res.data).toBeNull()
  expectType<null extends typeof res.data ? true : false>(true)
})

// A string[] serializes as `a,b`, which is not an array literal: PostgREST fails with
// `malformed array literal`.
test('eq() on an array column accepts a Postgres array literal', async () => {
  const res = await postgrest.from('inference_cases').select('id').eq('tags', '{a}')
  expect(res.error).toBeNull()
  expect(res.status).toBe(200)
})

test('overrideTypes replaces a primitive array column', async () => {
  await withCaseRow({ price: 1, required_payload: {}, tags: ['a'] }, async (id) => {
    const res = await postgrest
      .from('inference_cases')
      .select('id, tags')
      .eq('id', id)
      .overrideTypes<Array<{ tags: ('a' | 'b')[] }>>()
    if (res.error) throw res.error
    expect(res.data).toEqual([{ id, tags: ['a'] }])
    expectType<TypeEqual<typeof res.data, { id: number; tags: ('a' | 'b')[] }[]>>(true)
  })
})

test('overrideTypes replaces a scalar rpc result', async () => {
  const res = await postgrest.rpc('get_status', { name_param: 'supabot' }).overrideTypes<'ONLINE'>()
  if (res.error) throw res.error
  expect(res.data).toBe('ONLINE')
  expectType<TypeEqual<typeof res.data, 'ONLINE'>>(true)
})

test('stripNulls() makes null-valued fields absent', async () => {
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

test('PostgrestError hint and details can be null', async () => {
  const res = await postgrest.from('users').select('username').eq('username', 'nobody').single()
  expect(res.error?.code).toBe('PGRST116')
  expect(res.error?.hint).toBeNull()
  expectType<null extends PostgrestError['hint'] ? true : false>(true)
  expectType<null extends PostgrestError['details'] ? true : false>(true)
})
