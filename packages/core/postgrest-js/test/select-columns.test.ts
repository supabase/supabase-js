import { PostgrestClient } from '../src/index'
import { expectType, TypeEqual } from './types'

const postgrest = new PostgrestClient('http://localhost:54321/rest/v1')

const NAME = 'select-columns-a'
const CORNER_ID = 91001

beforeAll(async () => {
  await postgrest.from('users').delete().eq('username', NAME)
  await postgrest.from('cornercase').delete().eq('id', CORNER_ID)
})
afterAll(async () => {
  await postgrest.from('users').delete().eq('username', NAME)
  await postgrest.from('cornercase').delete().eq('id', CORNER_ID)
})

describe('select with a column list', () => {
  test('on a table', async () => {
    const { data, error } = await postgrest
      .from('cornercase')
      .select(['id', 'array_column'] as const)
      .eq('id', 1)
      .single()
    expect(error).toBeNull()
    expect(data).toEqual({ id: 1, array_column: ['test', 'one'] })
    expectType<TypeEqual<typeof data, { id: number; array_column: string[] | null } | null>>(true)
  })

  test('on a query that returns the inserted row', async () => {
    const { data, error } = await postgrest
      .from('users')
      .insert({ username: NAME })
      .select(['username', 'status'] as const)
      .single()
    expect(error).toBeNull()
    expect(data).toEqual({ username: NAME, status: 'ONLINE' })
    expectType<TypeEqual<keyof NonNullable<typeof data>, 'username' | 'status'>>(true)
  })

  test('on a column name that needs quoting', async () => {
    const { data, error } = await postgrest
      .from('cornercase')
      .insert({ id: CORNER_ID, 'column whitespace': 'foo' })
      .select(['column whitespace', 'id'] as const)
      .single()
    expect(error).toBeNull()
    expect(data).toEqual({ 'column whitespace': 'foo', id: CORNER_ID })
  })

  test('a list of one reads one column, and a runtime list reads the same columns', async () => {
    const columns: ('id' | 'column whitespace')[] = ['column whitespace']
    const { data, error } = await postgrest.from('cornercase').select(columns).eq('id', 1).single()
    expect(error).toBeNull()
    expect(data).toEqual({ 'column whitespace': null })
  })
})

// Each name is sent quoted, so PostgREST takes it whole: its own error names the column it parsed, and an
// unquoted `b,c` would be two columns. None of these are columns, so the names are cast past the types.
describe('quoting of identifiers PostgREST would misparse', () => {
  const parsed = async (name: string) => {
    const { error } = await postgrest.from('cornercase').select(['id', name] as never)
    return error?.message
  }

  test.each([
    ['a comma', 'b,c'],
    ['a parenthesis', 'a(b)'],
    ['a double quote', 'a"b'],
    ['a backslash', 'a\\b'],
    ['a colon', 'a:b'],
    ['a JSON arrow', 'a->b'],
    ['a cast', 'a::int'],
  ])('%s stays one column name', async (_label, name) => {
    expect(await parsed(name)).toBe(`column cornercase.${name} does not exist`)
  })

  test('the request carries the quoted list', async () => {
    const fetch = jest.fn().mockResolvedValue(new Response('[]', { status: 200 }))
    const client = new PostgrestClient('http://localhost:54321/rest/v1', { fetch })
    await client
      .from('cornercase')
      .select(['id', 'column whitespace', 'a,b', 'q"r', 'x\\y'] as never)
    const url = new URL(fetch.mock.calls[0]![0] as string)
    expect(url.searchParams.get('select')).toBe('id,"column whitespace","a,b","q\\"r","x\\\\y"')
  })
})
