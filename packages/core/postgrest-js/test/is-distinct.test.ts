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

describe('isDistinct with null, against PostgREST', () => {
  const postgrest = new PostgrestClient(REST_URL)

  test('leaves out the null rows of a text column', async () => {
    const { data, error } = await postgrest
      .from('hotel')
      .select('id')
      .isDistinct('name', null)
      .order('id')
    expect(error).toBeNull()
    expect(data!.map(({ id }) => id)).toEqual([1, 2, 3])
  })

  test('is accepted on a column that is not text', async () => {
    const { data, error } = await postgrest
      .from('booking')
      .select('id')
      .isDistinct('hotel_id', null)
      .order('id')
    expect(error).toBeNull()
    expect(data!.map(({ id }) => id)).toEqual([1, 2, 3, 5, 6, 8])
  })
})
