import { PostgrestClient } from '../src/index'
import type { CustomUserDataType } from './column-types'
import { expectType, TypeEqual } from './types'

const postgrest = new PostgrestClient('http://localhost:54321/rest/v1')

// `public.users.data` is typed by the column override (column-types.ts); these rows hold what its paths read
const DATA = {
  foo: { bar: { nested: 'n' }, baz: 'z' },
  bar: { baz: 3 },
  en: 'TWO',
  record: { k: 'v' },
  recordNumber: null,
} satisfies CustomUserDataType
const NAMES = ['json-paths-a-full', 'json-paths-b-jsonnull', 'json-paths-c-sqlnull']

beforeAll(async () => {
  await postgrest.from('users').delete().in('username', NAMES)
  const { error } = await postgrest.from('users').insert([
    { username: NAMES[0]!, data: DATA },
    { username: NAMES[1]!, data: { ...DATA, record: null } },
    { username: NAMES[2]!, data: null },
  ])
  expect(error).toBeNull()
})
afterAll(async () => {
  await postgrest.from('users').delete().in('username', NAMES)
})

const SELECT =
  'username, t:data->>en, a:data->bar->baz, b:data->bar->>baz, r:data->record->>k, j:data->record, n:data->foo->nope, i:data->0->>x, k:data->"0"->>x' as const

type Row = {
  username: string
  t: 'ONE' | 'TWO' | 'THREE' | null
  a: number | null
  b: string | null
  r: string | null
  j: { [k: string]: unknown } | null
  n: null
  i: null
  k: null
}

test('a path reads what the shape and the row say: SQL NULL, JSON null, a member that is not there', async () => {
  const res = await postgrest.from('users').select(SELECT).in('username', NAMES).order('username')
  expect(res.error).toBeNull()
  expect(res.data).toEqual([
    {
      username: NAMES[0],
      t: 'TWO',
      a: 3,
      b: '3',
      r: 'v',
      j: { k: 'v' },
      n: null,
      i: null,
      k: null,
    },
    // a JSON null reads as null, `->` and `->>`
    { username: NAMES[1], t: 'TWO', a: 3, b: '3', r: null, j: null, n: null, i: null, k: null },
    // a NULL column: every path is NULL
    { username: NAMES[2], t: null, a: null, b: null, r: null, j: null, n: null, i: null, k: null },
  ])
  type Result = Exclude<typeof res.data, null>
  expectType<TypeEqual<Result, Row[]>>(true)
})

test('IS NOT NULL on a ->> path removes its null, on a -> path it does not remove a JSON null', async () => {
  const text = await postgrest
    .from('users')
    .select(SELECT)
    .in('username', NAMES)
    .not('data->>en', 'is', null)
    .order('username')
  expect(text.error).toBeNull()
  // the NULL column is out: `->>` is not null for the two others
  expect(text.data?.map((r) => r.username)).toEqual([NAMES[0], NAMES[1]])
  type TextRow = Exclude<typeof text.data, null>[number]
  expectType<TypeEqual<TextRow['t'], 'ONE' | 'TWO' | 'THREE'>>(true)
  // the facts of an expression do not reach another
  expectType<TypeEqual<TextRow['r'], string | null>>(true)

  const arrow = await postgrest
    .from('users')
    .select(SELECT)
    .in('username', NAMES)
    .not('data->record', 'is', null)
    .order('username')
  expect(arrow.error).toBeNull()
  // a JSON null is not an SQL NULL: that row is still there, and its `j` is null
  expect(arrow.data?.map((r) => [r.username, r.j])).toEqual([
    [NAMES[0], { k: 'v' }],
    [NAMES[1], null],
  ])
  type ArrowRow = Exclude<typeof arrow.data, null>[number]
  expectType<TypeEqual<ArrowRow['j'], { [k: string]: unknown } | null>>(true)
})

test('a filter on a path takes the declared member as its operand, not the column catalog type', async () => {
  const res = await postgrest
    .from('users')
    .select(SELECT)
    .in('username', NAMES)
    .eq('data->>en', 'TWO')
    .order('username')
  expect(res.error).toBeNull()
  // the filter reads only `en`: the row whose `record` is a JSON null has the same `en`, and the NULL column has none
  expect(res.data?.map((r) => r.username)).toEqual([NAMES[0], NAMES[1]])
  // 'NOPE' is a text, but not one the declared member allows
  // @ts-expect-error is not assignable to the declared literals of the member
  postgrest.from('users').select(SELECT).eq('data->>en', 'NOPE')
})
