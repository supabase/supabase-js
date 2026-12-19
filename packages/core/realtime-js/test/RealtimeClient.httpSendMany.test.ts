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

  test('resolves accessToken callback before sending when no token is cached yet', async () => {
    const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
    const accessToken = vi.fn().mockResolvedValue('callback-jwt')
    const client = new RealtimeClient('https://example.supabase.co/realtime/v1', {
      params: { apikey: 'anon-key' },
      accessToken,
      fetch: fetchStub,
    })

    const result = await client.httpSendMany([
      { topic: 'room:1', event: 'msg', payload: { text: 'hi' }, private: true },
    ])

    expect(result).toEqual({ success: true })
    expect(accessToken).toHaveBeenCalledTimes(1)
    expect(fetchStub.mock.calls[0][1].headers.Authorization).toBe('Bearer callback-jwt')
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

    const fetch404 = vi.fn().mockResolvedValue(createMockResponse(404, null, 'Not Found'))
    const client404 = new RealtimeClient('https://example.supabase.co/realtime/v1', {
      params: { apikey: 'anon-key' },
      fetch: fetch404,
    })
    await expect(
      client404.httpSendMany([{ topic: 'room', event: 'msg', payload: { ok: true } }])
    ).rejects.toThrow(/POST \/api\/broadcast/)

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
})
