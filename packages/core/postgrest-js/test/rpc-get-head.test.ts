import PostgrestClient from '../src/PostgrestClient'
import PostgrestError from '../src/PostgrestError'
import { RPC_READ_REFUSAL_CODE } from '../src/rpcReadRefusal'

// No Docker: every request goes to an injected fetch.
const BASE = 'https://example.com/rest/v1'

const setup = () => {
  const fetchMock = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: new Headers(),
    text: async () => '"ok"',
  })
  const client = new PostgrestClient<any>(BASE, { fetch: fetchMock as any })
  // untyped client: `fn` is not in any schema, the request building is what is tested
  const call = (args: object | undefined, options: { get?: boolean; head?: boolean } = {}) =>
    client.rpc('fn', args as any, options) as any
  return { fetchMock, call }
}

describe('rpc method', () => {
  test('POST by default, with the arguments in the body', async () => {
    const { fetchMock, call } = setup()
    await call({ a: 1, o: { x: 1 } })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(`${BASE}/rpc/fn`)
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ a: 1, o: { x: 1 } })
  })

  test('POST for get: false and head: false, even with a reserved key or an operator-looking string', async () => {
    const { fetchMock, call } = setup()
    await call({ select: 'eq.x' }, { get: false, head: false })
    expect(fetchMock.mock.calls[0][1].method).toBe('POST')
  })

  test('GET with get: true carries scalar and array arguments in the query string', async () => {
    const { fetchMock, call } = setup()
    const res = await call(
      { a: 1, b: 'x y', c: [1, 2, 3], d: ['p', 'q'], skipped: undefined, color: 'red' },
      { get: true }
    )
    expect(res.error).toBeNull()
    const [url, init] = fetchMock.mock.calls[0]
    expect(init.method).toBe('GET')
    expect(init.body).toBeUndefined()
    expect(new URL(url).search).toBe('?a=1&b=x+y&c=%7B1%2C2%2C3%7D&d=%7Bp%2Cq%7D&color=red')
  })

  test('HEAD with head: true, and head wins over get', async () => {
    const { fetchMock, call } = setup()
    await call({ a: 1 }, { head: true })
    await call({ a: 1 }, { head: true, get: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    for (const [url, init] of fetchMock.mock.calls) {
      expect(init.method).toBe('HEAD')
      expect(url).toBe(`${BASE}/rpc/fn?a=1`)
    }
  })

  test('a value that merely contains an operator, or an array element that looks like one, is sent', async () => {
    const { fetchMock, call } = setup()
    const res = await call(
      { a: 'x.eq.y', b: 'equal.', c: ['eq.x', 'in.(1)'], d: 'not' },
      { get: true }
    )
    expect(res.error).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test('arrays, dates and objects are encoded into the query string, on GET and HEAD alike', async () => {
    const { fetchMock, call } = setup()
    const args = {
      list: ['a,b', 'say "hi"', 'C:\\dir', 'x y', 'NULL', '', null, 3],
      nested: [
        [1, 2],
        ['p q', 'r'],
      ],
      day: new Date('2020-01-02T03:04:05.678Z'),
      days: [new Date(0)],
      obj: { x: [1, 'a,b'], y: null },
      objs: [{ x: 1 }],
      nul: null,
    }
    await call(args, { get: true })
    await call(args, { head: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls.map(([, init]) => init.method)).toEqual(['GET', 'HEAD'])
    for (const [url, init] of fetchMock.mock.calls) {
      expect(url.startsWith(`${BASE}/rpc/fn?`)).toBe(true)
      expect(Object.fromEntries(new URL(url).searchParams)).toEqual({
        list: '{"a,b","say \\"hi\\"","C:\\\\dir","x y","NULL","",NULL,3}',
        nested: '{{1,2},{"p q",r}}',
        day: '2020-01-02T03:04:05.678Z',
        days: '{1970-01-01T00:00:00.000Z}',
        obj: '{"x":[1,"a,b"],"y":null}',
        objs: '{"{\\"x\\":1}"}',
        nul: 'null',
      })
      expect(init.body).toBeUndefined()
    }
  })

  test('the exact query string of the encoded arguments', async () => {
    const { fetchMock, call } = setup()
    await call({ list: ['a,b', 'c'], day: new Date(0), obj: { x: 1 } }, { get: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(init.method).toBe('GET')
    expect(url).toBe(
      `${BASE}/rpc/fn?list=%7B%22a%2Cb%22%2Cc%7D&day=1970-01-01T00%3A00%3A00.000Z&obj=%7B%22x%22%3A1%7D`
    )
  })

  test('a bigint inside an object is sent as a string, like in a POST body', async () => {
    const { fetchMock, call } = setup()
    await call({ payload: { n: 10n } }, { get: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(new URL(fetchMock.mock.calls[0][0]).searchParams.get('payload')).toBe('{"n":"10"}')
  })

  describe.each([
    ['GET', { get: true }],
    ['HEAD', { head: true }],
  ])('%s with a value that cannot be serialized', (_method, options) => {
    const circular: Record<string, unknown> = {}
    circular.self = circular
    const cases: [string, string, unknown][] = [
      ['an invalid date', 'when', new Date(NaN)],
      ['a circular object', 'loop', circular],
      ['an invalid date in an array', 'days', [new Date(NaN)]],
    ]

    test.each(cases)('%s returns a PGRSTJS01 error and never fetches', async (_n, key, value) => {
      const { fetchMock, call } = setup()
      const res = await call({ ok: 1, [key]: value }, options)
      expect(fetchMock).not.toHaveBeenCalled()
      expect(res.data).toBeNull()
      expect(res.error).toBeInstanceOf(PostgrestError)
      expect(res.error.code).toBe(RPC_READ_REFUSAL_CODE)
      expect(res.error.message).toMatch(
        new RegExp(`^GET and HEAD cannot encode the value of '${key}': .+`)
      )
    })

    test('rejects with throwOnError()', async () => {
      const { fetchMock, call } = setup()
      const promise = call({ when: new Date(NaN) }, options).throwOnError()
      await expect(promise).rejects.toMatchObject({ code: 'PGRSTJS01' })
      expect(fetchMock).not.toHaveBeenCalled()
    })
  })

  test('count sets Prefer on GET', async () => {
    const { fetchMock, call } = setup()
    await call({ a: 1 }, { get: true, count: 'exact' } as any)
    expect(fetchMock.mock.calls[0][1].headers.prefer).toBe('count=exact')
  })
})

describe('rpc GET and HEAD refusals', () => {
  const refused: [string, object, string][] = [
    ['select', { select: 'x' }, "GET and HEAD refuse the reserved key 'select'"],
    ['columns', { columns: 'x' }, "GET and HEAD refuse the reserved key 'columns'"],
    ['on_conflict', { on_conflict: 'x' }, "GET and HEAD refuse the reserved key 'on_conflict'"],
    ['order', { order: 'x' }, "GET and HEAD refuse the reserved key 'order'"],
    ['limit', { limit: 1 }, "GET and HEAD refuse the reserved key 'limit'"],
    ['offset', { offset: 1 }, "GET and HEAD refuse the reserved key 'offset'"],
    ['and', { and: 'x' }, "GET and HEAD refuse the reserved key 'and'"],
    ['or', { or: 'x' }, "GET and HEAD refuse the reserved key 'or'"],
    ['dotted key', { 'x.limit': 1 }, "GET and HEAD refuse the reserved key 'x.limit'"],
    ['eq.', { v: 'eq.1' }, "GET and HEAD refuse a value read as a filter for 'v'"],
    ['eq(any).', { v: 'eq(any).1' }, "GET and HEAD refuse a value read as a filter for 'v'"],
    ['not.', { v: 'not.eq.1' }, "GET and HEAD refuse a value read as a filter for 'v'"],
    ['in.', { v: 'in.(1,2)' }, "GET and HEAD refuse a value read as a filter for 'v'"],
    ['is.', { v: 'is.null' }, "GET and HEAD refuse a value read as a filter for 'v'"],
    ['fts(lang).', { v: 'fts(english).x' }, "GET and HEAD refuse a value read as a filter for 'v'"],
    ['cs.', { v: 'cs.{1}' }, "GET and HEAD refuse a value read as a filter for 'v'"],
    ['imatch.', { v: 'imatch.^a' }, "GET and HEAD refuse a value read as a filter for 'v'"],
  ]

  describe.each([
    ['GET', { get: true }],
    ['HEAD', { head: true }],
  ])('%s', (_method, options) => {
    test.each(refused)('refuses %s without a network call', async (_name, args, message) => {
      const { fetchMock, call } = setup()
      const res = await call(args, options)
      expect(fetchMock).not.toHaveBeenCalled()
      expect(res.data).toBeNull()
      expect(res.count).toBeNull()
      expect(res.success).toBe(false)
      expect(res.status).toBe(0)
      expect(res.error).toBeInstanceOf(PostgrestError)
      expect(res.error.code).toBe(RPC_READ_REFUSAL_CODE)
      expect(res.error.message).toBe(message)
    })

    test('refuses a non-string value whose encoded text reads as a filter', async () => {
      const { fetchMock, call } = setup()
      class Status {
        toString() {
          return 'eq.active'
        }
      }
      const res = await call({ v: new Status() }, options)
      expect(fetchMock).not.toHaveBeenCalled()
      expect(res.error.code).toBe(RPC_READ_REFUSAL_CODE)
      expect(res.error.message).toBe("GET and HEAD refuse a value read as a filter for 'v'")
    })

    test('refuses a reserved key without serializing any argument', async () => {
      const { fetchMock, call } = setup()
      const toJSON = jest.fn(() => {
        throw Object.create(null)
      })
      const res = await call({ select: { toJSON }, v: { toJSON }, w: 'eq.active' }, options)
      expect(toJSON).not.toHaveBeenCalled()
      expect(fetchMock).not.toHaveBeenCalled()
      expect(res.error.code).toBe(RPC_READ_REFUSAL_CODE)
      expect(res.error.message).toBe(
        "GET and HEAD refuse the reserved key 'select'; GET and HEAD refuse a value read as a filter for 'w'"
      )
    })

    test('an Error cause whose message getter throws is a PGRSTJS01 result, not a throw', async () => {
      const { fetchMock, call } = setup()
      const cause = new Error()
      Object.defineProperty(cause, 'message', {
        get() {
          throw new Error('getter')
        },
      })
      const res = await call(
        {
          v: {
            toJSON() {
              throw cause
            },
          },
        },
        options
      )
      expect(fetchMock).not.toHaveBeenCalled()
      expect(res.error.code).toBe(RPC_READ_REFUSAL_CODE)
      expect(res.error.message).toBe(
        "GET and HEAD cannot encode the value of 'v': unserializable value"
      )
    })

    test('a non-serializable value whose thrown cause has no string form is a PGRSTJS01 result, not a throw', async () => {
      const { fetchMock, call } = setup()
      const res = await call(
        {
          v: {
            toJSON() {
              throw Object.create(null)
            },
          },
        },
        options
      )
      expect(fetchMock).not.toHaveBeenCalled()
      expect(res.error.code).toBe(RPC_READ_REFUSAL_CODE)
      expect(res.error.message).toBe(
        "GET and HEAD cannot encode the value of 'v': unserializable value"
      )
    })

    test('throws with throwOnError() and still never fetches', async () => {
      const { fetchMock, call } = setup()
      const promise = call({ select: 'x' }, options).throwOnError()
      await expect(promise).rejects.toBeInstanceOf(PostgrestError)
      await expect(promise).rejects.toMatchObject({ code: 'PGRSTJS01' })
      expect(fetchMock).not.toHaveBeenCalled()
    })

    test('names every offending key', async () => {
      const { call } = setup()
      const res = await call({ select: 'x', v: { x: 1 }, w: 'eq.1', ok: 1 }, options)
      expect(res.error.message).toBe(
        "GET and HEAD refuse the reserved key 'select'; GET and HEAD refuse a value read as a filter for 'w'"
      )
    })

    test('an undefined value is not sent and not refused', async () => {
      const { fetchMock, call } = setup()
      const res = await call({ select: undefined, v: undefined, a: 1 }, options)
      expect(res.error).toBeNull()
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    test('a chained filter keeps the refusal', async () => {
      const { fetchMock, call } = setup()
      const res = await call({ select: 'x' }, options).eq('id', 1)
      expect(res.error.code).toBe(RPC_READ_REFUSAL_CODE)
      expect(fetchMock).not.toHaveBeenCalled()
    })
  })

  test('no arguments are fine on GET and HEAD', async () => {
    const { fetchMock, call } = setup()
    await call(undefined, { get: true })
    await call(undefined, { head: true })
    expect(fetchMock.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
      [`${BASE}/rpc/fn`, 'GET'],
      [`${BASE}/rpc/fn`, 'HEAD'],
    ])
  })
})
