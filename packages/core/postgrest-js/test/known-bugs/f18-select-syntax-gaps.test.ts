import { expectType, TypeEqual } from '../types'
import { postgrest } from './client'

// Select syntax PostgREST accepts but the type parser rejects.

test('F18: an empty select is typed like *', async () => {
  const empty = await postgrest.from('channels').select('').eq('id', 1)
  const star = await postgrest.from('channels').select('*').eq('id', 1)
  if (empty.error) throw empty.error
  if (star.error) throw star.error
  expect(empty.data).toEqual(star.data)
  expectType<TypeEqual<typeof empty.data, typeof star.data>>(true)
})

test('F18: a hyphenated JSON key', async () => {
  const res = await postgrest
    .from('users')
    .select('data->foo-bar')
    .eq('username', 'supabot')
    .single()
  if (res.error) throw res.error
  expect(res.data).toEqual({ 'foo-bar': null })
  expectType<TypeEqual<keyof typeof res.data, 'foo-bar'>>(true)
})

test('F18: a negative JSON array index', async () => {
  const res = await postgrest.from('users').select('data->-1').eq('username', 'supabot').single()
  if (res.error) throw res.error
  expect(res.data).toEqual({ data: null })
  expectType<TypeEqual<keyof typeof res.data, 'data'>>(true)
})

test('F18: whitespace around ->', async () => {
  const res = await postgrest.from('users').select('data -> foo').eq('username', 'supabot').single()
  if (res.error) throw res.error
  expect(res.data).toEqual({ foo: null })
  expectType<TypeEqual<keyof typeof res.data, 'foo'>>(true)
})

test('F18: whitespace around !', async () => {
  const spaced = await postgrest.from('users').select('username, messages ! inner(id)')
  const plain = await postgrest.from('users').select('username, messages!inner(id)')
  if (spaced.error) throw spaced.error
  if (plain.error) throw plain.error
  expect(spaced.data).toEqual(plain.data)
  expectType<TypeEqual<typeof spaced.data, typeof plain.data>>(true)
})

test('F18: whitespace inside count( )', async () => {
  const spaced = await postgrest.from('users').select('count( )').single()
  const plain = await postgrest.from('users').select('count()').single()
  if (spaced.error) throw spaced.error
  if (plain.error) throw plain.error
  expect(spaced.data).toEqual(plain.data)
  expectType<TypeEqual<typeof spaced.data, typeof plain.data>>(true)
})
