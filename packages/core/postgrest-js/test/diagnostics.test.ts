import { AsyncLocalStorage } from 'node:async_hooks'
import { tracingChannel } from 'node:diagnostics_channel'
import { PostgrestClient, PostgrestError, PostgrestQueryBuilder } from '../src/index'
import type { PostgrestTracingContext } from '../src/diagnostics'

interface CapturedEvent {
  phase: 'start' | 'end' | 'asyncStart' | 'asyncEnd' | 'error'
  context: PostgrestTracingContext & { error?: unknown; result?: unknown }
}

function makeJsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return new Response(text, {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

describe('supabase:postgrest diagnostics_channel', () => {
  const channel = tracingChannel('supabase:postgrest')
  let events: CapturedEvent[]
  let subscribers: {
    start: (ctx: unknown) => void
    end: (ctx: unknown) => void
    asyncStart: (ctx: unknown) => void
    asyncEnd: (ctx: unknown) => void
    error: (ctx: unknown) => void
  }

  beforeEach(() => {
    events = []
    subscribers = {
      start: (ctx) => events.push({ phase: 'start', context: { ...(ctx as any) } }),
      end: (ctx) => events.push({ phase: 'end', context: { ...(ctx as any) } }),
      asyncStart: (ctx) => events.push({ phase: 'asyncStart', context: { ...(ctx as any) } }),
      asyncEnd: (ctx) => events.push({ phase: 'asyncEnd', context: { ...(ctx as any) } }),
      error: (ctx) => events.push({ phase: 'error', context: { ...(ctx as any) } }),
    }
    channel.subscribe(subscribers)
  })

  afterEach(() => {
    channel.unsubscribe(subscribers)
  })

  test('publishes start and asyncEnd context for from().select()', async () => {
    const mockFetch = jest.fn().mockResolvedValue(
      makeJsonResponse([
        { id: 1, name: 'Ada' },
        { id: 2, name: 'Grace' },
      ])
    )
    const client = new PostgrestClient('https://example.supabase.co/rest/v1', {
      schema: 'public',
      fetch: mockFetch as any,
    })

    const res = await client.from('users').select('id,name')

    expect(res.error).toBeNull()
    expect(events.map((e) => e.phase)).toEqual(['start', 'end', 'asyncStart', 'asyncEnd'])

    const startCtx = events[0].context
    expect(startCtx).toEqual({
      method: 'GET',
      schema: 'public',
      relation: 'users',
      url: 'https://example.supabase.co/rest/v1/users',
      head: false,
    })
    expect('rpc' in startCtx).toBe(false)
    expect('count' in startCtx).toBe(false)

    const endCtx = events[3].context
    expect(endCtx.status).toBe(200)
    expect(endCtx.rows).toBe(2)
    expect(endCtx.result).toBeUndefined()
  })

  test('records head and count for HEAD count queries without rows', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValue(new Response(null, { status: 200, headers: { 'content-range': '*/42' } }))
    const client = new PostgrestClient('https://example.supabase.co/rest/v1', {
      schema: 'public',
      fetch: mockFetch as any,
    })

    const res = await client.from('users').select('*', { head: true, count: 'exact' })

    expect(res.count).toBe(42)
    expect(events[0].context).toMatchObject({
      method: 'HEAD',
      schema: 'public',
      relation: 'users',
      count: 'exact',
      head: true,
    })
    const endCtx = events[events.length - 1].context
    expect(endCtx.status).toBe(200)
    expect(endCtx.rows).toBeUndefined()
  })

  test('records rows for single(), maybeSingle(), and minimal insert', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce(makeJsonResponse({ id: 1 }))
      .mockResolvedValueOnce(makeJsonResponse([]))
      .mockResolvedValueOnce(new Response('', { status: 201 }))

    const client = new PostgrestClient('https://example.supabase.co/rest/v1', {
      fetch: mockFetch as any,
    })

    await client.from('users').select('*').single()
    expect(events.find((e) => e.phase === 'asyncEnd')?.context.rows).toBe(1)

    events = []
    await client.from('users').select('*').maybeSingle()
    expect(events.find((e) => e.phase === 'asyncEnd')?.context.rows).toBe(0)

    events = []
    await client.from('users').insert({ name: 'Ada' })
    const insertEnd = events.find((e) => e.phase === 'asyncEnd')!.context
    expect(insertEnd.method).toBe('POST')
    expect(insertEnd.status).toBe(201)
    expect(insertEnd.rows).toBeUndefined()
  })

  test('records rpc name and preserves head=true on object-arg RPC POST', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce(makeJsonResponse([{ total: 10 }]))
      .mockResolvedValueOnce(new Response('', { status: 200 }))

    const client = new PostgrestClient('https://example.supabase.co/rest/v1', {
      schema: 'analytics',
      fetch: mockFetch as any,
    })

    await client.rpc('get_totals', { active: true })
    const firstEnd = events.find((e) => e.phase === 'asyncEnd')!.context
    expect(firstEnd).toMatchObject({
      method: 'POST',
      schema: 'analytics',
      rpc: 'get_totals',
      head: false,
      status: 200,
      rows: 1,
    })
    expect('relation' in firstEnd).toBe(false)

    events = []
    await client.rpc('count_matching', { filter: { a: 1 } }, { head: true, count: 'estimated' })
    const secondEnd = events.find((e) => e.phase === 'asyncEnd')!.context
    expect(secondEnd).toMatchObject({
      method: 'POST',
      schema: 'analytics',
      rpc: 'count_matching',
      count: 'estimated',
      head: true,
      status: 200,
    })
    expect(secondEnd.rows).toBeUndefined()
  })

  test('sanitizes query parameters and excludes response payloads across all lifecycle phases', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce(makeJsonResponse([{ id: 1, api_token: 'db-secret-row-value' }]))
      .mockResolvedValueOnce(makeJsonResponse({ valid: true, secret: 'rpc-response-secret' }))

    const client = new PostgrestClient('https://example.supabase.co/rest/v1', {
      schema: 'public',
      fetch: mockFetch as any,
    })

    const selectRes = await client.from('api_keys').select('*').eq('secret', 'filter-secret-value')
    expect(selectRes.data).toEqual([{ id: 1, api_token: 'db-secret-row-value' }])
    expect(mockFetch.mock.calls[0][0]).toContain('filter-secret-value')
    expect(events[0].context.url).toBe('https://example.supabase.co/rest/v1/api_keys')

    const serializedSelect = JSON.stringify(events)
    expect(serializedSelect).not.toContain('filter-secret-value')
    expect(serializedSelect).not.toContain('db-secret-row-value')
    for (const event of events) {
      expect(event.context.result).toBeUndefined()
    }

    events = []
    const rpcRes = await client.rpc(
      'check_token',
      { token: 'rpc-query-secret-token' },
      { get: true }
    )
    expect(rpcRes.data).toEqual({ valid: true, secret: 'rpc-response-secret' })
    expect(mockFetch.mock.calls[1][0]).toContain('rpc-query-secret-token')
    expect(events[0].context.url).toBe('https://example.supabase.co/rest/v1/rpc/check_token')

    const serializedRpc = JSON.stringify(events)
    expect(serializedRpc).not.toContain('rpc-query-secret-token')
    expect(serializedRpc).not.toContain('rpc-response-secret')
    for (const event of events) {
      expect(event.context.result).toBeUndefined()
    }
  })

  test('publishes events for getOpenApiSpec()', async () => {
    const mockFetch = jest.fn().mockResolvedValue(makeJsonResponse({ swagger: '2.0', paths: {} }))
    const client = new PostgrestClient('https://example.supabase.co/rest/v1', {
      schema: 'public',
      fetch: mockFetch as any,
    })

    const res = await client.getOpenApiSpec()
    expect(res.error).toBeNull()

    const endCtx = events.find((e) => e.phase === 'asyncEnd')!.context
    expect(endCtx).toMatchObject({
      method: 'GET',
      schema: 'public',
      url: 'https://example.supabase.co/rest/v1/',
      head: false,
      status: 200,
    })
    expect('relation' in endCtx).toBe(false)
    expect('rpc' in endCtx).toBe(false)
    expect(endCtx.result).toBeUndefined()
  })

  test('records error status for HTTP errors and emits error event when throwOnError is set', async () => {
    const errorPayload = { message: 'permission denied', details: '', hint: '', code: '42501' }
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce(makeJsonResponse(errorPayload, 403))
      .mockResolvedValueOnce(makeJsonResponse(errorPayload, 403))

    const client = new PostgrestClient('https://example.supabase.co/rest/v1', {
      fetch: mockFetch as any,
    })

    const res = await client.from('secrets').select('*')
    expect(res.status).toBe(403)
    expect(events.map((e) => e.phase)).toEqual(['start', 'end', 'asyncStart', 'asyncEnd'])
    expect(events[3].context.status).toBe(403)
    expect(events[3].context.rows).toBeUndefined()

    events = []
    await expect(client.from('secrets').select('*').throwOnError()).rejects.toBeInstanceOf(
      PostgrestError
    )
    expect(events.map((e) => e.phase)).toEqual(['start', 'end', 'error', 'asyncStart', 'asyncEnd'])
    const errEvent = events.find((e) => e.phase === 'error')!
    expect(errEvent.context.status).toBe(403)
    expect(errEvent.context.error).toBeInstanceOf(PostgrestError)
  })

  test('records status 0 on transport failures for both returning and throwing modes', async () => {
    const networkError = new TypeError('fetch failed')
    const mockFetch = jest.fn().mockRejectedValue(networkError)
    const client = new PostgrestClient('https://example.supabase.co/rest/v1', {
      fetch: mockFetch as any,
      retry: false,
    })

    const res = await client.from('users').select('*')
    expect(res.status).toBe(0)
    expect(events.find((e) => e.phase === 'asyncEnd')?.context.status).toBe(0)

    events = []
    await expect(client.from('users').select('*').throwOnError()).rejects.toBe(networkError)
    const errEvent = events.find((e) => e.phase === 'error')!
    expect(errEvent.context.status).toBe(0)
    expect(errEvent.context.error).toBe(networkError)
  })

  test('infers relation when PostgrestQueryBuilder is constructed standalone', async () => {
    const mockFetch = jest.fn().mockResolvedValue(makeJsonResponse([{ id: 1 }]))
    const queryBuilder = new PostgrestQueryBuilder(
      new URL('https://example.supabase.co/rest/v1/orders'),
      { fetch: mockFetch as any }
    )

    await queryBuilder.select('*')
    expect(events[0].context.relation).toBe('orders')
    expect(events[events.length - 1].context.rows).toBe(1)
  })

  test('propagates AsyncLocalStorage store bound to channel into fetch', async () => {
    const store = new AsyncLocalStorage<PostgrestTracingContext>()
    let observedInFetch: PostgrestTracingContext | undefined
    channel.start.bindStore(store, (ctx: unknown) => ctx as PostgrestTracingContext)

    try {
      const mockFetch = jest.fn(async () => {
        observedInFetch = store.getStore()
        return makeJsonResponse([{ id: 1 }])
      })
      const client = new PostgrestClient('https://example.supabase.co/rest/v1', {
        schema: 'public',
        fetch: mockFetch as any,
      })

      await client.from('items').select('*')
      expect(observedInFetch?.relation).toBe('items')
      expect(observedInFetch?.method).toBe('GET')
    } finally {
      channel.start.unbindStore(store)
    }
  })

  test('no-ops cleanly when process.getBuiltinModule is unavailable (browser / RN)', async () => {
    const original = (process as any).getBuiltinModule
    const mockFetch = jest.fn().mockResolvedValue(makeJsonResponse([{ id: 1 }]))
    const client = new PostgrestClient('https://example.supabase.co/rest/v1', {
      fetch: mockFetch as any,
    })

    try {
      Object.defineProperty(process, 'getBuiltinModule', {
        value: undefined,
        configurable: true,
        writable: true,
      })
      const res = await client.from('users').select('*')
      expect(res.data).toEqual([{ id: 1 }])
      expect(events).toHaveLength(0)
    } finally {
      Object.defineProperty(process, 'getBuiltinModule', {
        value: original,
        configurable: true,
        writable: true,
      })
    }

    await client.from('users').select('*')
    expect(events.length).toBeGreaterThan(0)
  })
})
