import { PostgrestClient, PostgrestError } from '../src/index'
import type { PostgrestResponseSuccess, PostgrestSingleResponse } from '../src/index'
import { expectType, TypeEqual } from './types'

const REST_URL = 'http://localhost:3000'

function okFetch(body = '[{"id":1}]') {
  return jest.fn().mockImplementation(async () => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: new Headers(),
    text: async () => body,
  }))
}

describe('PostgrestBuilder.execute', () => {
  test('sends the request once and returns the same promise on every call', async () => {
    const fetchMock = okFetch()
    const client = new PostgrestClient(REST_URL, { fetch: fetchMock as any })
    const query = client.from('users').select()

    const first = query.execute()
    const second = query.execute()

    expect(first).toBe(second)
    expect(first).toBeInstanceOf(Promise)
    const [a, b] = await Promise.all([first, second])
    expect(a).toBe(b)
    expect(a.data).toEqual([{ id: 1 }])
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await query.execute()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test('awaiting the builder itself still sends a new request each time', async () => {
    const fetchMock = okFetch()
    const client = new PostgrestClient(REST_URL, { fetch: fetchMock as any })
    const query = client.from('users').select()

    await query
    await query

    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  test('changes made after the first call do not affect the returned promise', async () => {
    const fetchMock = okFetch()
    const client = new PostgrestClient(REST_URL, { fetch: fetchMock as any })
    const query = client.from('users').select()

    const promise = query.execute()
    query.eq('id', 1)

    expect(query.execute()).toBe(promise)
    await promise
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url] = fetchMock.mock.calls[0] as [URL]
    expect(url.toString()).toBe(`${REST_URL}/users?select=*`)
  })

  test('changes made while the request is pending do not alter response processing', async () => {
    let answer: (value: unknown) => void = () => {}
    const fetchMock = jest.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve
        })
    )
    const client = new PostgrestClient(REST_URL, { fetch: fetchMock as any })
    const query = client.from('users').select()

    const promise = query.execute()
    query.setHeader('Accept', 'text/csv')
    query.throwOnError()
    await new Promise((resolve) => setTimeout(resolve, 0))
    answer({
      ok: false,
      status: 400,
      statusText: 'Bad Request',
      headers: new Headers(),
      text: async () => '{"message":"bad","code":"PGRST100","details":null,"hint":null}',
    })

    const result = await promise
    expect(result.error?.code).toBe('PGRST100')
    expect(result.status).toBe(400)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test('JSON bodies stay parsed when Accept changes while the request is pending', async () => {
    let answer: (value: unknown) => void = () => {}
    const fetchMock = jest.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve
        })
    )
    const client = new PostgrestClient(REST_URL, { fetch: fetchMock as any })
    const query = client.from('users').select()

    const promise = query.execute()
    query.setHeader('Accept', 'text/csv')
    await new Promise((resolve) => setTimeout(resolve, 0))
    answer({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: new Headers(),
      text: async () => '[{"id":1}]',
    })

    expect((await promise).data).toEqual([{ id: 1 }])
  })

  test('rejects once with throwOnError and keeps the rejection', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      statusText: 'Bad Request',
      headers: new Headers(),
      text: async () => JSON.stringify({ message: 'bad', details: '', hint: '', code: '42703' }),
    })
    const client = new PostgrestClient(REST_URL, { fetch: fetchMock as any })
    const query = client.from('users').select().throwOnError()

    await expect(query.execute()).rejects.toBeInstanceOf(PostgrestError)
    await expect(query.execute()).rejects.toBeInstanceOf(PostgrestError)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test('works on rpc() builders', async () => {
    const fetchMock = okFetch('"hello"')
    const client = new PostgrestClient(REST_URL, { fetch: fetchMock as any })

    const { data } = await client.rpc('hello').execute()

    expect(data).toBe('hello')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test('has the same result type as awaiting the builder', async () => {
    const client = new PostgrestClient(REST_URL, { fetch: okFetch() as any })
    const query = client.from('users').select()
    const throwing = client.from('users').select().throwOnError()

    const result = query.execute()
    const thrown = throwing.execute()

    expectType<TypeEqual<typeof result, Promise<Awaited<typeof query>>>>(true)
    expectType<TypeEqual<Awaited<typeof result>, PostgrestSingleResponse<any[]>>>(true)
    expectType<TypeEqual<Awaited<typeof thrown>, PostgrestResponseSuccess<any[]>>>(true)
    await Promise.all([result, thrown])
  })
})
