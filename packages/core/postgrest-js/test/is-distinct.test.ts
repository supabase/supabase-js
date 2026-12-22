import { PostgrestClient } from '../src/index'

const REST_URL = 'http://localhost:54321/rest/v1'

describe('isDistinct request', () => {
  const unused: typeof fetch = () => Promise.reject(new Error('not called'))
  const postgrest = new PostgrestClient(REST_URL, { fetch: unused })
  const params = (builder: unknown) => [...(builder as { url: URL }).url.searchParams]

  test('sends null as not.is.null, since isdistinct reads its operand as text', () => {
    const query = postgrest.from('hotel').select().isDistinct('name', null)
    expect(params(query)).toContainEqual(['name', 'not.is.null'])
  })

  test.each(['null', '', 0, false])('keeps isdistinct for %p', (value) => {
    const query = postgrest.from('hotel').select().isDistinct('name', value)
    expect(params(query)).toContainEqual(['name', `isdistinct.${value}`])
  })
})
