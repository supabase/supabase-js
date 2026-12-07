import type { SelectQueryError } from '../../src/select-query-parser/utils'
import { MergeDeep } from 'type-fest'
import { PostgrestClient } from '../../src/index'
import { Database } from '../types.generated'
import { expectType, TypeEqual } from '../types'
import { postgrest, REST_URL } from './client'

type Functions = Database['public']['Functions']

test('single() on an rpc returning one row is that row', async () => {
  const res = await postgrest.rpc('function_returning_row').single()
  if (res.error) throw res.error
  expect(res.data).toMatchObject({ username: expect.any(String) })
  // RETURNS users (not SETOF): every field is null when the function finds no row.
  type Row = Functions['function_returning_row']['Returns']
  expectType<TypeEqual<typeof res.data, { [K in keyof Row]: Row[K] | null }>>(true)
})

test('maybeSingle() on a scalar rpc is the scalar', async () => {
  const res = await postgrest.rpc('get_status', { name_param: 'supabot' }).maybeSingle()
  if (res.error) throw res.error
  expect(res.data).toBe('ONLINE')
  expectType<TypeEqual<typeof res.data, Functions['get_status']['Returns'] | null>>(true)
})

test('a void function returns data null', async () => {
  const res = await postgrest.rpc('void_func')
  if (res.error) throw res.error
  expect(res.data).toBeNull()
  expectType<null extends typeof res.data ? true : false>(true)
})

// A function RETURNS <table> (not SETOF) yields an object whose fields are all null on no match.
test('rpc() of a composite function with no match has null fields', async () => {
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
  expectType<null extends NonNullable<typeof res.data>['id'] ? true : false>(true)
})

test('a single-row rpc is null once a filter removes its row', async () => {
  const res = await postgrest
    .rpc('function_returning_row')
    .select('username')
    .eq('username', 'nobody')
  if (res.error) throw res.error
  expect(res.data).toBeNull()
  expectType<null extends typeof res.data ? true : false>(true)
})

// public.get_personal_users() RETURNS SETOF personal.users.
async function personalRows() {
  const res = await postgrest.schema('personal').from('users').select('*')
  if (res.error) throw res.error
  return res.data
}

test('SetofOptions.toSchema resolves the target in the function return schema', async () => {
  const expected = await personalRows()
  const res = await postgrest.rpc('get_personal_users').select('*')
  if (res.error) throw res.error
  expect(res.data).toEqual(expected)
  expectType<TypeEqual<typeof res.data, typeof expected>>(true)
})

test('an rpc returning table rows drops computed fields without select()', async () => {
  const expected = await personalRows()
  const res = await postgrest.rpc('get_personal_users')
  if (res.error) throw res.error
  expect(res.data).toEqual(expected)
  expectType<TypeEqual<typeof res.data, typeof expected>>(true)
})

// PostgREST resolves embeds after the rpc by the bare name in the request schema, so a public
// relation of `users` embeds and a `personal`-only one (user_notes) is PGRST200.
test('embeds after a cross-schema rpc use the request schema relationships', async () => {
  const ok = await postgrest.rpc('get_personal_users').select('username, user_profiles(id)')
  if (ok.error) throw ok.error
  expect(ok.data[0]).toEqual({ username: expect.any(String), user_profiles: expect.any(Array) })
  expectType<TypeEqual<typeof ok.data, { username: string; user_profiles: { id: number }[] }[]>>(
    true
  )
  const bad = await postgrest.rpc('get_personal_users').select('username, user_notes(id)')
  expect(bad.error?.code).toBe('PGRST200')
})

// Without `toSchema` the bare `to` resolves in the request schema.
test('types without toSchema resolve the target in the request schema', async () => {
  type Fns = Database['public']['Functions']
  type Fn = Fns['get_personal_users']
  type OldDb = Omit<Database, 'public'> & {
    public: Omit<Database['public'], 'Functions'> & {
      Functions: Omit<Fns, 'get_personal_users'> & {
        get_personal_users: Omit<Fn, 'SetofOptions'> & {
          SetofOptions: Omit<Fn['SetofOptions'], 'toSchema'>
        }
      }
    }
  }
  const res = await new PostgrestClient<OldDb>(REST_URL)
    .rpc('get_personal_users')
    .select('username')
  if (res.error) throw res.error
  expectType<TypeEqual<typeof res.data, { username: string }[]>>(true)
})

// Embedding after .rpc() only works when SetofOptions.to is a bare name in the calling schema.
type Expected = { username: string; user_profiles: { id: number }[] }[]

test('embed after rpc whose SetofOptions.to is schema-qualified', async () => {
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

// Without SetofOptions the relation is unknown: inferring it from the row shape would accept a
// `RETURNS TABLE` function with the same columns, which PostgREST cannot embed from. Typegen
// always emits SetofOptions, so the error asks for regenerated types.
test('embed after rpc without SetofOptions asks for regenerated types', async () => {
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
  type Embed = (typeof res.data)[number]
  expectType<
    TypeEqual<
      Embed,
      SelectQueryError<"'function_returning_set_of_rows' has no SetofOptions naming the relation it returns, so embeds cannot be resolved: regenerate the database types">
    >
  >(true)
})
