import { PostgrestClient } from '../src/index'

const REST_URL = 'http://localhost:54321/rest/v1'

// PostgREST reads `eq.null` as the string 'null', so a null in match() has to
// be sent as `is.null` to filter on SQL NULL.
describe('match with a null value', () => {
  const unused: typeof fetch = () => Promise.reject(new Error('not called'))
  const postgrest = new PostgrestClient(REST_URL, { fetch: unused })
  const params = (builder: unknown) => [...(builder as { url: URL }).url.searchParams]

  test('sends is.null for a null value', () => {
    const query = postgrest.from('users').select().match({ username: 'supabot', deleted_at: null })
    expect(params(query)).toEqual([
      ['select', '*'],
      ['username', 'eq.supabot'],
      ['deleted_at', 'is.null'],
    ])
  })

  test('keeps eq for the string "null" and other values', () => {
    const query = postgrest.from('users').select().match({ a: 'null', b: 0, c: false })
    expect(params(query)).toEqual([
      ['select', '*'],
      ['a', 'eq.null'],
      ['b', 'eq.0'],
      ['c', 'eq.false'],
    ])
  })

  test('still skips undefined values', () => {
    const query = postgrest.from('users').select().match({ a: undefined, b: null })
    expect(params(query)).toEqual([
      ['select', '*'],
      ['b', 'is.null'],
    ])
  })
})
