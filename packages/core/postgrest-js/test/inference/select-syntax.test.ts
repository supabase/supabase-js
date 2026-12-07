import { expectType, TypeEqual } from '../types'
import { Database } from '../types.generated'
import { postgrest, withCaseRow } from './client'

type UserStatus = Database['public']['Enums']['user_status']

// At the top level PostgREST names a path that ends in an array index after the last key.
test('a top-level path ending in an index is named after the last key', async () => {
  await withCaseRow({ price: 1, required_payload: {}, tags: ['t'] }, async (id) => {
    const res = await postgrest.from('inference_cases').select('tags->0').eq('id', id).single()
    if (res.error) throw res.error
    expect(res.data).toEqual({ tags: 't' })
    expectType<TypeEqual<keyof typeof res.data, 'tags'>>(true)
  })
})

test('an aggregate over a JSON path is named after the aggregate', async () => {
  await withCaseRow({ price: 1, required_payload: { a: 'x' } }, async (id) => {
    const res = await postgrest
      .from('inference_cases')
      .select('required_payload->>a.max()')
      .eq('id', id)
      .single()
    if (res.error) throw res.error
    expect(res.data).toEqual({ max: 'x' })
    expectType<TypeEqual<keyof typeof res.data, 'max'>>(true)
  })
})

// PostgREST emits both keys; JSON.parse keeps the last one.
test('a key selected twice has the type of its last occurrence', async () => {
  const res = await postgrest.from('channels').select('id::text,id').eq('id', 1).single()
  if (res.error) throw res.error
  expect(res.data).toEqual({ id: 1 })
  expectType<TypeEqual<typeof res.data, { id: number }>>(true)
})

test('a cast column after * replaces the star column', async () => {
  await withCaseRow({ price: 1, required_payload: {} }, async (id) => {
    const res = await postgrest
      .from('inference_cases')
      .select('*,price::text')
      .eq('id', id)
      .single()
    if (res.error) throw res.error
    expect(res.data.price).toBe('1')
    expectType<TypeEqual<typeof res.data.price, string>>(true)
  })
})

test('max() of an enum column has the enum type', async () => {
  await withCaseRow({ price: 1, required_payload: {}, status: 'ONLINE' }, async (id) => {
    const res = await postgrest.from('inference_cases').select('status.max()').eq('id', id).single()
    if (res.error) throw res.error
    expect(res.data).toEqual({ max: 'ONLINE' })
    expectType<TypeEqual<typeof res.data, { max: UserStatus | null }>>(true)
  })
})

test('min() of a text column is a string', async () => {
  await withCaseRow({ price: 1, required_payload: {}, note: 'x' }, async (id) => {
    const res = await postgrest.from('inference_cases').select('note.min()').eq('id', id).single()
    if (res.error) throw res.error
    expect(res.data).toEqual({ min: 'x' })
    expectType<TypeEqual<typeof res.data, { min: string | null }>>(true)
  })
})

// PostgREST embeds are left joins by default.
test('rel!hint!left(...) parses like rel!hint(...)', async () => {
  const left = await postgrest
    .from('messages')
    .select('id, users!username!left(status)')
    .eq('id', 2)
  const plain = await postgrest.from('messages').select('id, users!username(status)').eq('id', 2)
  if (left.error) throw left.error
  if (plain.error) throw plain.error
  expect(left.data).toEqual(plain.data)
  expectType<TypeEqual<typeof left.data, typeof plain.data>>(true)
})

test('an empty select is typed like *', async () => {
  const empty = await postgrest.from('channels').select('').eq('id', 1)
  const star = await postgrest.from('channels').select('*').eq('id', 1)
  if (empty.error) throw empty.error
  if (star.error) throw star.error
  expect(empty.data).toEqual(star.data)
  expectType<TypeEqual<typeof empty.data, typeof star.data>>(true)
})

test('a hyphenated JSON key', async () => {
  const res = await postgrest
    .from('users')
    .select('data->foo-bar')
    .eq('username', 'supabot')
    .single()
  if (res.error) throw res.error
  expect(res.data).toEqual({ 'foo-bar': null })
  expectType<TypeEqual<keyof typeof res.data, 'foo-bar'>>(true)
})

test('a negative JSON array index', async () => {
  const res = await postgrest.from('users').select('data->-1').eq('username', 'supabot').single()
  if (res.error) throw res.error
  expect(res.data).toEqual({ data: null })
  expectType<TypeEqual<keyof typeof res.data, 'data'>>(true)
})

test('whitespace around ->', async () => {
  const res = await postgrest.from('users').select('data -> foo').eq('username', 'supabot').single()
  if (res.error) throw res.error
  expect(res.data).toEqual({ foo: null })
  expectType<TypeEqual<keyof typeof res.data, 'foo'>>(true)
})

test('whitespace around !', async () => {
  const spaced = await postgrest.from('users').select('username, messages ! inner(id)')
  const plain = await postgrest.from('users').select('username, messages!inner(id)')
  if (spaced.error) throw spaced.error
  if (plain.error) throw plain.error
  expect(spaced.data).toEqual(plain.data)
  expectType<TypeEqual<typeof spaced.data, typeof plain.data>>(true)
})

test('whitespace inside count( )', async () => {
  const spaced = await postgrest.from('users').select('count( )').single()
  const plain = await postgrest.from('users').select('count()').single()
  if (spaced.error) throw spaced.error
  if (plain.error) throw plain.error
  expect(spaced.data).toEqual(plain.data)
  expectType<TypeEqual<typeof spaced.data, typeof plain.data>>(true)
})
