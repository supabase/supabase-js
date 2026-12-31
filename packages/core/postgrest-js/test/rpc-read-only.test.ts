import { PostgrestClient } from '../src/index'

const REST_URL = 'http://localhost:3000'

function setup(response: Partial<Response> = {}) {
  const mockFetch = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: new Headers(),
    text: async () => '[]',
    ...response,
  })
  const client = new PostgrestClient(REST_URL, { fetch: mockFetch as any })

  const request = () => {
    const [url, options] = mockFetch.mock.calls[0] as [string, RequestInit]
    return {
      method: options.method,
      url: new URL(url),
      body: options.body as string | undefined,
      prefer: (options.headers as Record<string, string>)['prefer'],
    }
  }

  return { client, mockFetch, request }
}

describe('rpc() read-only calls', () => {
  describe('arguments that travel as query parameters', () => {
    test('sends text, numbers, booleans and bigints as GET', async () => {
      const { client, request } = setup()

      await client.rpc('fn', { text: 'chair', count: 3, flag: false, big: 10n }, { get: true })

      const { method, url, body } = request()
      expect(method).toBe('GET')
      expect(url.pathname).toBe('/rpc/fn')
      expect(Object.fromEntries(url.searchParams)).toEqual({
        text: 'chair',
        count: '3',
        flag: 'false',
        big: '10',
      })
      expect(body).toBeUndefined()
    })

    test('sends an array of scalars as an array literal', async () => {
      const { client, request } = setup()

      await client.rpc('fn', { ids: [1, 2, 3] }, { get: true })

      const { method, url } = request()
      expect(method).toBe('GET')
      expect(url.searchParams.get('ids')).toBe('{1,2,3}')
    })

    test('leaves an undefined argument out without changing the method', async () => {
      const { client, request } = setup()

      await client.rpc('fn', { text: 'chair', missing: undefined }, { get: true })

      const { method, url } = request()
      expect(method).toBe('GET')
      expect([...url.searchParams.keys()]).toEqual(['text'])
    })

    test.each([
      'notable',
      'island.resort',
      'in',
      'equal.to',
      'a eq.5',
      'https://example.com/is.html',
      '1.5',
      '',
    ])('sends %p as GET: it only resembles a filter', async (value) => {
      const { client, request } = setup()

      await client.rpc('fn', { text: value }, { get: true })

      const { method, url } = request()
      expect(method).toBe('GET')
      expect(url.searchParams.get('text')).toBe(value)
    })

    test('keeps HEAD for a call without rows', async () => {
      const { client, request } = setup()

      await client.rpc('fn', { text: 'chair' }, { head: true, count: 'exact' })

      const { method, url, prefer } = request()
      expect(method).toBe('HEAD')
      expect(url.searchParams.get('text')).toBe('chair')
      expect(prefer).toBe('count=exact')
    })
  })

  describe('arguments that only reach the function in a body', () => {
    const expectPost = (
      { method, url, body }: ReturnType<ReturnType<typeof setup>['request']>,
      args: object
    ) => {
      expect(method).toBe('POST')
      expect(url.pathname).toBe('/rpc/fn')
      expect(url.search).toBe('')
      expect(JSON.parse(body!)).toEqual(args)
    }

    test('sends a null as POST instead of the text "null"', async () => {
      const { client, request } = setup()
      const args = { category: null, text: 'chair' }

      await client.rpc('fn', args, { get: true })

      expectPost(request(), args)
    })

    test('sends an object as POST instead of "[object Object]"', async () => {
      const { client, request } = setup()
      const args = { filter: { color: 'red' } }

      await client.rpc('fn', args, { get: true })

      expectPost(request(), args)
    })

    test('sends an array of objects as POST', async () => {
      const { client, request } = setup()
      const args = { rows: [{ id: 1 }, { id: 2 }] }

      await client.rpc('fn', args, { get: true })

      expectPost(request(), args)
    })

    test('sends a Date as POST, where it becomes an ISO 8601 string', async () => {
      const { client, request } = setup()
      const since = new Date('2026-01-02T03:04:05.000Z')

      await client.rpc('fn', { since }, { get: true })

      expectPost(request(), { since: '2026-01-02T03:04:05.000Z' })
    })

    test.each(['select', 'columns', 'on_conflict', 'order', 'limit', 'offset', 'and', 'or'])(
      'sends an argument named %s as POST: PostgREST reads that name as a request option',
      async (name) => {
        const { client, request } = setup()
        const args = { [name]: 'value', text: 'chair' }

        await client.rpc('fn', args, { get: true })

        expectPost(request(), args)
      }
    )

    test('sends an argument with a dot in its name as POST', async () => {
      const { client, request } = setup()
      const args = { 'author.name': 'kiwi' }

      await client.rpc('fn', args, { get: true })

      expectPost(request(), args)
    })

    test.each([
      'eq.5',
      'neq.5',
      'gt.5',
      'gte.5',
      'lt.5',
      'lte.5',
      'like.*chair*',
      'ilike.*chair*',
      'match.^a',
      'imatch.^a',
      'cs.{a}',
      'cd.{a}',
      'ov.{a}',
      'sl.(1,2)',
      'sr.(1,2)',
      'nxl.(1,2)',
      'nxr.(1,2)',
      'adj.(1,2)',
      'in.(1,2)',
      'is.null',
      'isdistinct.5',
      'fts.cat',
      'plfts.cat',
      'phfts.cat',
      'wfts.cat',
      'fts(english).cat',
      'like(any).{a*,b*}',
      'not.eq.5',
      'not.sure what this is',
    ])('sends %p as POST: PostgREST would read it as a filter', async (value) => {
      const { client, request } = setup()
      const args = { text: value }

      await client.rpc('fn', args, { get: true })

      expectPost(request(), args)
    })

    test('keeps the count preference and asks for the rows', async () => {
      const { client, request } = setup()

      await client.rpc('fn', { category: null }, { get: true, count: 'exact' })

      expect(request().prefer).toBe('count=exact')
    })

    test('returns the rows of a get call sent as POST', async () => {
      const { client } = setup({ text: async () => '[{"id":1}]' })

      const { data, error } = await client.rpc('fn', { category: null }, { get: true })

      expect(error).toBeNull()
      expect(data).toEqual([{ id: 1 }])
    })

    test('asks for no rows when a head call is sent as POST', async () => {
      const { client, request } = setup({ text: async () => '' })
      const args = { category: null }

      const { data, error } = await client.rpc('fn', args, { head: true, count: 'exact' })

      expectPost(request(), args)
      expect(request().prefer).toBe('count=exact, return=minimal')
      expect(error).toBeNull()
      expect(data).toBeNull()
    })

    test('does not retry a call sent as POST', async () => {
      const { client, mockFetch } = setup({
        ok: false,
        status: 520,
        statusText: 'Origin Error',
        text: async () => 'Cloudflare timeout',
      })

      const { error } = await client.rpc('fn', { category: null }, { get: true })

      expect(error).not.toBeNull()
      expect(mockFetch).toHaveBeenCalledTimes(1)
    })
  })
})
