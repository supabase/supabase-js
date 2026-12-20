import { describe, expect, test, vi } from 'vitest'
import RealtimeClient from '../src/RealtimeClient'

function createMockResponse(
  status: number,
  body: unknown = null,
  statusText = status === 202 ? 'Accepted' : 'Error'
) {
  return {
    status,
    statusText,
    headers: new Headers(),
    body: null,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response
}

describe('RealtimeClient.httpSendMany', () => {
  test('posts normalized messages batch to /api/broadcast with apikey, Authorization, and client headers', async () => {
    const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
    const client = new RealtimeClient('https://example.supabase.co/realtime/v1', {
      params: { apikey: 'sb_publishable_123' },
      headers: { 'X-Client-Info': 'custom-client/1.0' },
      fetch: fetchStub,
    })
    await client.setAuth('jwt-token-1')

    const result = await client.httpSendMany([
      { topic: 'user:1', event: 'notify', payload: { id: 1 }, private: true },
      { topic: 'realtime:user:2', event: 'notify', payload: { id: 2 } },
    ])

    expect(result).toEqual({ success: true })
    expect(fetchStub).toHaveBeenCalledTimes(1)

    const [url, init] = fetchStub.mock.calls[0]
    expect(url).toBe('https://example.supabase.co/realtime/v1/api/broadcast')
    expect(init.method).toBe('POST')
    expect(init.headers).toMatchObject({
      apikey: 'sb_publishable_123',
      Authorization: 'Bearer jwt-token-1',
      'Content-Type': 'application/json',
      'X-Client-Info': 'custom-client/1.0',
    })
    expect(JSON.parse(init.body)).toEqual({
      messages: [
        { topic: 'user:1', event: 'notify', payload: { id: 1 }, private: true },
        { topic: 'user:2', event: 'notify', payload: { id: 2 }, private: false },
      ],
    })
    expect(init.signal).toBeDefined()
  })

  test('refreshes accessToken callback on each batch and waits for newer auth generation', async () => {
    const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
    let seq = 0
    const accessToken = vi.fn(async () => {
      seq += 1
      if (seq === 1) {
        await new Promise((r) => setTimeout(r, 20))
        return 'callback-jwt-1'
      }
      return 'callback-jwt-2'
    })
    const client = new RealtimeClient('https://example.supabase.co/realtime/v1', {
      params: { apikey: 'anon-key' },
      accessToken,
      fetch: fetchStub,
    })

    // Trigger concurrent auth supersede during first batch wait
    const batchPromise = client.httpSendMany([
      { topic: 'room:1', event: 'msg', payload: { text: 'hi' }, private: true },
    ])
    await new Promise((r) => setTimeout(r, 5))
    const newerAuth = client.setAuth()
    await newerAuth

    const result = await batchPromise
    expect(result).toEqual({ success: true })
    expect(fetchStub.mock.calls[0][1].headers.Authorization).toBe('Bearer callback-jwt-2')

    // Subsequent batch resolves callback again instead of sticking to cached token
    accessToken.mockResolvedValueOnce('callback-jwt-3')
    await client.httpSendMany([{ topic: 'room:1', event: 'msg', payload: { text: 'next' } }])
    expect(fetchStub.mock.calls[1][1].headers.Authorization).toBe('Bearer callback-jwt-3')
  })

  test('validates non-empty messages, topics, events, and payloads', async () => {
    const fetchStub = vi.fn()
    const client = new RealtimeClient('https://example.supabase.co/realtime/v1', {
      params: { apikey: 'anon-key' },
      fetch: fetchStub,
    })

    await expect(client.httpSendMany([])).rejects.toThrow(/At least one message/)
    await expect(
      client.httpSendMany([{ topic: '', event: 'msg', payload: { ok: true } }])
    ).rejects.toThrow(/Topic is required/)
    await expect(
      client.httpSendMany([{ topic: 'realtime:   ', event: 'msg', payload: { ok: true } }])
    ).rejects.toThrow(/Topic is required/)
    await expect(
      client.httpSendMany([{ topic: 'room', event: '', payload: { ok: true } }])
    ).rejects.toThrow(/Event is required/)
    await expect(
      client.httpSendMany([{ topic: 'room', event: 'msg', payload: null }])
    ).rejects.toThrow(/Payload is required/)
    await expect(
      client.httpSendMany([{ topic: 'room', event: 'msg', payload: undefined }])
    ).rejects.toThrow(/Payload is required/)

    expect(fetchStub).not.toHaveBeenCalled()
  })

  test('rejects with parsed server error, statusText fallback, 404 hint, and timeout abort', async () => {
    const fetchErrorBody = vi
      .fn()
      .mockResolvedValue(createMockResponse(400, { error: 'Too many messages' }, 'Bad Request'))
    const client = new RealtimeClient('https://example.supabase.co/realtime/v1', {
      params: { apikey: 'anon-key' },
      fetch: fetchErrorBody,
    })

    await expect(
      client.httpSendMany([{ topic: 'room', event: 'msg', payload: { ok: true } }])
    ).rejects.toThrow('Too many messages')

    const cancel404 = vi.fn().mockResolvedValue(undefined)
    const fetch404 = vi.fn().mockResolvedValue({
      ...createMockResponse(404, null, 'Not Found'),
      body: { cancel: cancel404 },
    })
    const client404 = new RealtimeClient('https://example.supabase.co/realtime/v1', {
      params: { apikey: 'anon-key' },
      fetch: fetch404,
    })
    await expect(
      client404.httpSendMany([{ topic: 'room', event: 'msg', payload: { ok: true } }])
    ).rejects.toThrow(/POST \/api\/broadcast/)
    expect(cancel404).toHaveBeenCalledTimes(1)

    const clientSlowAuth = new RealtimeClient('https://example.supabase.co/realtime/v1', {
      params: { apikey: 'anon-key' },
      accessToken: () => new Promise(() => {}),
      fetch: vi.fn(),
    })
    await expect(
      clientSlowAuth.httpSendMany([{ topic: 'room', event: 'msg', payload: { ok: true } }], {
        timeout: 20,
      })
    ).rejects.toThrow(/Request timed out/)

    const fetchStalledJson = vi.fn().mockResolvedValue({
      status: 503,
      statusText: 'Service Unavailable',
      headers: new Headers(),
      body: null,
      json: () => new Promise(() => {}),
    })
    const clientStalledJson = new RealtimeClient('https://example.supabase.co/realtime/v1', {
      params: { apikey: 'anon-key' },
      fetch: fetchStalledJson,
    })
    await expect(
      clientStalledJson.httpSendMany([{ topic: 'room', event: 'msg', payload: { ok: true } }], {
        timeout: 20,
      })
    ).rejects.toThrow(/Request timed out/)

    const fetchUnparseable = vi.fn().mockResolvedValue({
      status: 503,
      statusText: 'Service Unavailable',
      headers: new Headers(),
      body: null,
      json: vi.fn().mockRejectedValue(new Error('invalid json')),
    })
    const client503 = new RealtimeClient('https://example.supabase.co/realtime/v1', {
      params: { apikey: 'anon-key' },
      fetch: fetchUnparseable,
    })
    await expect(
      client503.httpSendMany([{ topic: 'room', event: 'msg', payload: { ok: true } }])
    ).rejects.toThrow('Service Unavailable')

    const fetchTimeout = vi.fn().mockImplementation((_url: string, init: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
        })
      })
    })
    const clientTimeout = new RealtimeClient('https://example.supabase.co/realtime/v1', {
      params: { apikey: 'anon-key' },
      fetch: fetchTimeout,
    })
    await expect(
      clientTimeout.httpSendMany([{ topic: 'room', event: 'msg', payload: { ok: true } }], {
        timeout: 20,
      })
    ).rejects.toThrow('Aborted')
  })

  test('deduplicates case-variant configured Authorization headers when no access token exists', async () => {
    const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
    const client = new RealtimeClient('https://example.supabase.co/realtime/v1', {
      params: { apikey: 'anon-key' },
      headers: {
        authorization: 'Bearer legacy-configured',
        Authorization: 'Bearer preferred-configured',
      },
      fetch: fetchStub,
    })

    await client.httpSendMany([{ topic: 'room', event: 'msg', payload: { ok: true } }])

    const headers = fetchStub.mock.calls[0][1].headers as Record<string, string>
    const authEntries = Object.entries(headers).filter(([k]) => k.toLowerCase() === 'authorization')
    expect(authEntries).toHaveLength(1)
    expect(authEntries[0][1]).toBe('Bearer preferred-configured')
  })

  test('strips query parameters from the batch broadcast request URL without mutating httpEndpoint', async () => {
    const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
    const client = new RealtimeClient(
      'wss://example.supabase.co/realtime/v1/websocket?apikey=query-key&vsn=2.0.0',
      {
        params: { apikey: 'anon-key' },
        fetch: fetchStub,
      }
    )

    const beforeHttpEndpoint = client.httpEndpoint
    await client.httpSendMany([{ topic: 'room', event: 'msg', payload: { ok: true } }])

    expect(fetchStub).toHaveBeenCalledTimes(1)
    expect(fetchStub.mock.calls[0][0]).toBe('https://example.supabase.co/realtime/v1/api/broadcast')
    expect(client.httpEndpoint).toBe(beforeHttpEndpoint)
  })

  test('reuses an in-flight accessToken refresh across concurrent httpSendMany calls', async () => {
    let resolveToken!: (token: string | null) => void
    const accessToken = vi.fn().mockImplementation(
      () =>
        new Promise<string | null>((resolve) => {
          resolveToken = resolve
        })
    )
    const fetchStub = vi.fn().mockImplementation(() => Promise.resolve(createMockResponse(202)))
    const client = new RealtimeClient('https://example.supabase.co/realtime/v1', {
      params: { apikey: 'anon-key' },
      accessToken,
      fetch: fetchStub,
    })

    const first = client.httpSendMany([{ topic: 'room', event: 'msg', payload: { idx: 1 } }])
    const second = client.httpSendMany([{ topic: 'room', event: 'msg', payload: { idx: 2 } }])

    await Promise.resolve()
    resolveToken('shared-token')
    await Promise.all([first, second])

    expect(accessToken).toHaveBeenCalledTimes(1)
    expect(fetchStub).toHaveBeenCalledTimes(2)
    expect(fetchStub.mock.calls[0][1].headers.Authorization).toBe('Bearer shared-token')
    expect(fetchStub.mock.calls[1][1].headers.Authorization).toBe('Bearer shared-token')
  })

  test('rejects sparse batch arrays with empty slots before calling fetch', async () => {
    const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
    const client = new RealtimeClient('https://example.supabase.co/realtime/v1', {
      params: { apikey: 'anon-key' },
      fetch: fetchStub,
    })

    const sparse = new Array(3)
    sparse[0] = { topic: 'room', event: 'msg', payload: { ok: 1 } }
    sparse[2] = { topic: 'room', event: 'msg', payload: { ok: 2 } }

    await expect(client.httpSendMany(sparse)).rejects.toThrow(/Topic is required/)
    expect(fetchStub).not.toHaveBeenCalled()
  })

  test('stops waiting on a superseded auth refresh when a newer setAuth completes', async () => {
    const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
    const client = new RealtimeClient('https://example.supabase.co/realtime/v1', {
      params: { apikey: 'anon-key' },
      accessToken: () => new Promise(() => {}),
      fetch: fetchStub,
    })

    const batchPromise = client.httpSendMany(
      [{ topic: 'room', event: 'msg', payload: { ok: true } }],
      {
        timeout: 50,
      }
    )

    await Promise.resolve()
    await client.setAuth('superseding-token')
    const result = await batchPromise

    expect(result).toEqual({ success: true })
    expect(fetchStub).toHaveBeenCalledTimes(1)
    expect(fetchStub.mock.calls[0][1].headers.Authorization).toBe('Bearer superseding-token')
  })

  test('rejects unserializable batch payloads before refreshing auth or calling fetch', async () => {
    const accessToken = vi.fn().mockResolvedValue('tok-should-not-run')
    const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
    const client = new RealtimeClient('https://example.supabase.co/realtime/v1', {
      params: { apikey: 'anon-key' },
      accessToken,
      fetch: fetchStub,
    })

    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic

    await expect(
      client.httpSendMany([{ topic: 'room', event: 'msg', payload: cyclic }])
    ).rejects.toThrow()
    expect(accessToken).not.toHaveBeenCalled()
    expect(fetchStub).not.toHaveBeenCalled()
  })
})
