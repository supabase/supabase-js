import { describe, test, vi, expect, afterEach } from 'vitest'
import { DEFAULT_API_KEY, setupRealtimeTest, type TestSetup } from './helpers/setup'
import type { RealtimeHttpBroadcastMessage } from '../src/RealtimeClient'

const createMockResponse = (status: number, statusText?: string, body?: unknown) => ({
  status,
  statusText: statusText || 'OK',
  headers: new Headers(),
  body: null,
  json: vi.fn().mockResolvedValue(body || {}),
})

const MESSAGES: RealtimeHttpBroadcastMessage[] = [
  { topic: 'user:1', event: 'notify', payload: { id: 1 }, private: true },
  { topic: 'user:2', event: 'notify', payload: { id: 2 } },
]

describe('httpSendMany', () => {
  let testSetup: TestSetup

  const createClient = (
    fetchStub: ReturnType<typeof vi.fn>,
    hasToken = false,
    timeout?: number
  ) => {
    testSetup = setupRealtimeTest({
      fetch: fetchStub as unknown as typeof fetch,
      timeout,
      ...(hasToken ? { accessToken: () => Promise.resolve('token123') } : {}),
    })
    return testSetup.client
  }

  afterEach(() => {
    testSetup?.cleanup()
  })

  test('posts every message to the batch broadcast endpoint in one request', async () => {
    const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202, 'Accepted'))
    const client = createClient(fetchStub)

    const result = await client.httpSendMany(MESSAGES)

    expect(result).toEqual({ success: true })
    expect(fetchStub).toHaveBeenCalledTimes(1)
    const [url, options] = fetchStub.mock.calls[0]
    expect(url).toBe(`${testSetup.realtimeUrl.replace(/^wss/, 'https')}/api/broadcast`)
    expect(options.method).toBe('POST')
    expect(options.headers.apikey).toBe(DEFAULT_API_KEY)
    expect(options.headers['Content-Type']).toBe('application/json')
    expect(options.headers.Authorization).toBeUndefined()
    expect(JSON.parse(options.body)).toEqual({
      messages: [
        { topic: 'user:1', event: 'notify', payload: { id: 1 }, private: true },
        { topic: 'user:2', event: 'notify', payload: { id: 2 }, private: false },
      ],
    })
  })

  test('sends the access token as a bearer token', async () => {
    const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202, 'Accepted'))
    const client = createClient(fetchStub, true)
    await client.setAuth()

    await client.httpSendMany(MESSAGES)

    const [, options] = fetchStub.mock.calls[0]
    expect(options.headers.Authorization).toBe('Bearer token123')
  })

  test('aborts the request after the timeout', async () => {
    const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202, 'Accepted'))
    const client = createClient(fetchStub, false, 5000)

    await client.httpSendMany(MESSAGES, { timeout: 3000 })

    const [, options] = fetchStub.mock.calls[0]
    expect(options.signal).toBeInstanceOf(AbortSignal)
  })

  test('rejects with the abort error when the request times out', async () => {
    const timeoutError = new Error('Request timeout')
    timeoutError.name = 'AbortError'
    const fetchStub = vi.fn().mockRejectedValue(timeoutError)
    const client = createClient(fetchStub)

    await expect(client.httpSendMany(MESSAGES)).rejects.toThrow('Request timeout')
  })

  test('keeps the timeout running while the error body is read', async () => {
    // Like a real fetch, the body read fails once the request is aborted.
    const fetchStub = vi
      .fn()
      .mockImplementation(async (_url: string, options: { signal?: AbortSignal }) => ({
        ...createMockResponse(500, 'Internal Server Error'),
        json: () =>
          new Promise((_resolve, reject) => {
            options.signal?.addEventListener('abort', () => {
              const abortError = new Error('The body read was aborted')
              abortError.name = 'AbortError'
              reject(abortError)
            })
          }),
      }))
    const client = createClient(fetchStub)

    await expect(client.httpSendMany(MESSAGES, { timeout: 50 })).rejects.toThrow(
      'Internal Server Error'
    )
  }, 2000)

  test('rejects without a request when there are no messages', async () => {
    const fetchStub = vi.fn()
    const client = createClient(fetchStub)

    await expect(client.httpSendMany([])).rejects.toThrow(
      'At least one message is required for httpSendMany()'
    )
    expect(fetchStub).not.toHaveBeenCalled()
  })

  test('rejects with the message of an error response', async () => {
    const fetchStub = vi.fn().mockResolvedValue(
      createMockResponse(429, 'Too Many Requests', {
        message: 'Too many messages to broadcast, please reduce the batch size',
      })
    )
    const client = createClient(fetchStub)

    await expect(client.httpSendMany(MESSAGES)).rejects.toThrow(
      'Too many messages to broadcast, please reduce the batch size'
    )
  })

  test('rejects with the validation errors of a 422 response', async () => {
    const fetchStub = vi.fn().mockResolvedValue(
      createMockResponse(422, 'Unprocessable Entity', {
        errors: { messages: [{}, { payload: ["can't be blank"] }] },
      })
    )
    const client = createClient(fetchStub)

    await expect(client.httpSendMany(MESSAGES)).rejects.toThrow(
      '{"messages":[{},{"payload":["can\'t be blank"]}]}'
    )
  })

  test('falls back to the status text when the error body is not JSON', async () => {
    const fetchStub = vi.fn().mockResolvedValue({
      ...createMockResponse(503, 'Service Unavailable'),
      json: vi.fn().mockRejectedValue(new Error('Invalid JSON')),
    })
    const client = createClient(fetchStub)

    await expect(client.httpSendMany(MESSAGES)).rejects.toThrow('Service Unavailable')
  })
})
