import { PostgrestClient } from '../src/index'

// JSON.stringify drops keys whose value is undefined, so the request body never carries them.
// PostgREST writes NULL for a column listed in `columns` that a row lacks, so listing such a key
// replaces its column default (insert) or the stored value (upsert) with NULL.
describe('bulk insert/upsert columns param', () => {
  const requestFor = async (
    build: (client: PostgrestClient) => PromiseLike<unknown>
  ): Promise<{ columns: string | null; body: string }> => {
    const fetch = jest.fn().mockResolvedValue(new Response('', { status: 201 }))
    await build(new PostgrestClient('http://localhost:3000', { fetch }))
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit]
    return { columns: new URL(url).searchParams.get('columns'), body: init.body as string }
  }

  test('insert omits a key that is undefined in every row', async () => {
    const req = await requestFor((c) => c.from('items').insert([{ name: 'a', status: undefined }]))
    expect(req.body).toBe('[{"name":"a"}]')
    expect(req.columns).toBe('"name"')
  })

  test('upsert omits a key that is undefined in every row', async () => {
    const req = await requestFor((c) =>
      c.from('items').upsert([{ id: 1, name: 'first', note: undefined }])
    )
    expect(req.body).toBe('[{"id":1,"name":"first"}]')
    expect(req.columns).toBe('"id","name"')
  })

  test('keeps a key that another row defines, and keeps null values', async () => {
    const req = await requestFor((c) =>
      c.from('items').insert([
        { name: 'a', note: undefined, status: null },
        { name: 'b', note: 'x' },
      ])
    )
    expect(req.columns?.split(',').sort()).toEqual(['"name"', '"note"', '"status"'])
  })
})
