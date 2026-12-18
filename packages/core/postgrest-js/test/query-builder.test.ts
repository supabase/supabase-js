import { PostgrestClient } from '../src/index'

function createMockClient() {
  const fetch = jest.fn().mockImplementation(() =>
    Promise.resolve(
      new Response('[]', {
        headers: { 'Content-Type': 'application/json' },
        status: 200,
      })
    )
  )
  const postgrest = new PostgrestClient('https://example.supabase.co/rest/v1', {
    fetch: fetch as any,
  })
  return { fetch, postgrest }
}

describe('PostgrestQueryBuilder', () => {
  test('normalizes select columns with and without whitespace or quoted identifiers', async () => {
    const { fetch, postgrest } = createMockClient()

    const cases: Array<[string | undefined, string]> = [
      [undefined, '*'],
      ['id,name,email', 'id,name,email'],
      [' id,\n  name,\temail ', 'id,name,email'],
      [' id,\n "column whitespace",\tname ', 'id,"column whitespace",name'],
      [
        'a, "col ""name""", "first\nsecond", "" , "unclosed col\tname',
        'a,"col ""name""","first\nsecond","","unclosed col\tname',
      ],
    ]

    for (const [input, expected] of cases) {
      fetch.mockClear()
      await postgrest.from('users').select(input)
      const requestUrl = new URL(fetch.mock.calls[0][0])
      expect(requestUrl.searchParams.get('select')).toBe(expected)
    }
  })

  test('normalizes select columns on transform builder mutations', async () => {
    const { fetch, postgrest } = createMockClient()

    await postgrest
      .from('users')
      .insert({ name: 'test' })
      .select(' id,\n "column whitespace",\tname ')

    const requestUrl = new URL(fetch.mock.calls[0][0])
    expect(requestUrl.searchParams.get('select')).toBe('id,"column whitespace",name')
  })
})
