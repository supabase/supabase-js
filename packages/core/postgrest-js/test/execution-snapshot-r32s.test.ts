import { PostgrestClient } from '../src/index'

// A request is fixed when `then()` starts it: builders are mutable and chainable, so a later call on the same
// builder (`maybeSingle()`, `csv()`, `select(.., { head: true })`, `throwOnError()`, a longer URL) must not
// change how the response of an already started request is read.

const REST_URL = 'https://example.com'

function deferredFetch(
  body: string,
  init: { ok?: boolean; status?: number; contentRange?: string } = {}
) {
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const fetchMock = jest.fn(async () => {
    await gate
    const headers = new Headers()
    if (init.contentRange) headers.set('content-range', init.contentRange)
    return {
      ok: init.ok ?? true,
      status: init.status ?? 200,
      statusText: init.ok === false ? 'Bad Request' : 'OK',
      text: () => Promise.resolve(body),
      headers,
    }
  })
  const client = new PostgrestClient(REST_URL, { fetch: fetchMock as any })
  return { client, fetchMock, release }
}

describe('response of a started request ignores later builder mutations', () => {
  test('maybeSingle() after a started request keeps the array', async () => {
    const { client, release } = deferredFetch('[]')
    const q = client.from('users').select('username').limit(0)

    const first = q.throwOnError().then((r) => r.data)
    const second = q.maybeSingle().then((r) => r.data)
    release()

    expect(await first).toEqual([])
    expect(await second).toBeNull()
  })

  test('maybeSingle() after a started request does not unwrap one row nor refuse many', async () => {
    const { client, release } = deferredFetch('[{"username":"a"},{"username":"b"}]')
    const q = client.from('users').select('username')

    const first = q.then((r) => r)
    const second = q.maybeSingle().then((r) => r)
    release()

    const [a, b] = await Promise.all([first, second])
    expect(a.error).toBeNull()
    expect(a.data).toEqual([{ username: 'a' }, { username: 'b' }])
    expect(a.status).toBe(200)
    expect(b.error?.code).toBe('PGRST116')
    expect(b.status).toBe(406)
  })

  test('single() after an in-flight maybeSingle() keeps the maybeSingle unwrapping', async () => {
    const { client, release } = deferredFetch('[]')
    const q = client.from('users').select('username').limit(0)

    const first = q.maybeSingle().then((r) => r.data)
    const second = q.single().then((r) => r.data)
    release()

    expect(await first).toBeNull()
    // single() sends the object Accept header: the server answers, the client does not unwrap
    expect(await second).toEqual([])
  })

  test('csv() after a started request does not turn its JSON body into text', async () => {
    const { client, release } = deferredFetch('[{"username":"a"}]')
    const q = client.from('users').select('username')

    const first = q.then((r) => r.data)
    const second = q.csv().then((r) => r.data)
    release()

    expect(await first).toEqual([{ username: 'a' }])
    expect(await second).toBe('[{"username":"a"}]')
  })

  test('a started csv() request is not re-read as JSON after single()', async () => {
    const { client, release } = deferredFetch('username\na')
    const q = client.from('users').select('username').csv()

    const first = q.then((r) => r)
    ;(q as any).single()
    release()

    const res = await first
    expect(res.error).toBeNull()
    expect(res.data).toBe('username\na')
  })

  test('explain() after a started request does not turn its JSON body into text', async () => {
    const { client, release } = deferredFetch('[{"username":"a"}]')
    const q = client.from('users').select('username')

    const first = q.then((r) => r.data)
    const second = q.explain().then((r) => r.data)
    release()

    expect(await first).toEqual([{ username: 'a' }])
    expect(await second).toBe('[{"username":"a"}]')
  })

  test('a started text explain() request is not re-read as JSON after single()', async () => {
    const { client, release } = deferredFetch('Seq Scan on users')
    const q = client.from('users').select('username').explain()

    const first = q.then((r) => r)
    ;(q as any).single()
    release()

    const res = await first
    expect(res.error).toBeNull()
    expect(res.data).toBe('Seq Scan on users')
  })

  test('select(.., { head: true }) after a started GET keeps the body and the count', async () => {
    const { client, release, fetchMock } = deferredFetch('[{"username":"a"}]', {
      contentRange: '0-0/5',
    })
    const q = client.from('users').select('username')

    const first = q.then((r) => r)
    q.select('username', { head: true, count: 'exact' })
    release()

    const res = await first
    expect(fetchMock.mock.calls).toHaveLength(1)
    expect((fetchMock.mock.calls[0] as any)[1].method).toBe('GET')
    expect(res.data).toEqual([{ username: 'a' }])
    // the count preference was not part of the started request
    expect(res.count).toBeNull()
  })

  test('throwOnError() after a started request does not make it throw', async () => {
    const { client, release } = deferredFetch('{"message":"boom","code":"P0001"}', {
      ok: false,
      status: 400,
    })
    const q = client.from('users').select('username')

    const first = q.then((r) => r)
    q.throwOnError()
    release()

    const res = await first
    expect(res.error?.code).toBe('P0001')
    expect(res.data).toBeNull()
  })

  test('throwOnError() after a started maybeSingle() does not make its refusal throw', async () => {
    const { client, release } = deferredFetch('[{"username":"a"},{"username":"b"}]')
    const q = client.from('users').select('username').maybeSingle()

    const first = q.then((r) => r)
    q.throwOnError()
    release()

    const res = await first
    expect(res.error?.code).toBe('PGRST116')
    expect(res.status).toBe(406)
  })

  test('a started throwOnError() request still rejects', async () => {
    const { client, release } = deferredFetch('{"message":"boom","code":"P0001"}', {
      ok: false,
      status: 400,
    })
    const q = client.from('users').select('username').throwOnError()

    const first = q.then((r) => r)
    release()

    await expect(first).rejects.toMatchObject({ code: 'P0001' })
  })

  test('a filter added after a started request does not change its failure hint', async () => {
    const fetchMock = jest.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
      const err = new Error('aborted')
      err.name = 'AbortError'
      throw err
    })
    const client = new PostgrestClient(REST_URL, { fetch: fetchMock as any })
    const q = client.from('users').select('username')

    const first = q.then((r) => r)
    q.in(
      'username',
      Array.from({ length: 5000 }, (_, i) => String(i))
    )
    const res = await first

    expect(res.error?.hint).toBe('Request was aborted (timeout or manual cancellation)')
  })

  test('each execution of the same builder snapshots its own state', async () => {
    const { client, release, fetchMock } = deferredFetch('[{"username":"a"}]')
    const q = client.from('users').select('username')

    const a = q.then((r) => r.data)
    const b = q.csv().then((r) => r.data)
    const c = q.maybeSingle().then((r) => r.data)
    release()

    expect(await a).toEqual([{ username: 'a' }])
    expect(await b).toBe('[{"username":"a"}]')
    expect(await c).toBe('[{"username":"a"}]')
    const accepts = fetchMock.mock.calls.map((call) => (call as any)[1].headers.accept)
    expect(accepts).toEqual([undefined, 'text/csv', 'text/csv'])
  })
})

// The witness against the real PostgREST of the test database (read only).
describe('real PostgREST', () => {
  test('an empty list stays an array when maybeSingle() is called while it is in flight', async () => {
    const slowFetch: typeof fetch = async (input, init) => {
      await new Promise((resolve) => setTimeout(resolve, 100))
      return fetch(input, init)
    }
    const client = new PostgrestClient('http://127.0.0.1:54321/rest/v1', { fetch: slowFetch })
    const q = client.from('users').select('username').limit(0)

    const first = q.throwOnError().then((r) => r.data)
    await q.maybeSingle()

    expect(await first).toEqual([])
  })
})
