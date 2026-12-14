import { tracingChannel } from 'node:diagnostics_channel'
import {
  FunctionRegion,
  FunctionsClient,
  FunctionsFetchError,
  FunctionsHttpError,
  FunctionsRelayError,
} from '../src/index'
import type { FunctionsTracingContext } from '../src/diagnostics'

interface CapturedEvent {
  phase: 'start' | 'end' | 'asyncStart' | 'asyncEnd' | 'error'
  context: FunctionsTracingContext & { error?: unknown; result?: unknown }
}

describe('supabase:functions diagnostics_channel', () => {
  const channel = tracingChannel('supabase:functions')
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

  test('publishes name, region, method, and HTTP status for invoke()', async () => {
    const mockFetch = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ greeting: 'secret-function-output' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    )
    const client = new FunctionsClient('https://example.supabase.co/functions/v1', {
      customFetch: mockFetch as any,
    })

    const { data, error } = await client.invoke('hello-world', { body: { name: 'Ada' } })

    expect(error).toBeNull()
    expect(data).toEqual({ greeting: 'secret-function-output' })
    expect(events.map((e) => e.phase)).toEqual(['start', 'end', 'asyncStart', 'asyncEnd'])
    expect(events[0].context).toEqual({
      name: 'hello-world',
      region: 'any',
      method: 'POST',
    })
    expect(events[3].context.status).toBe(200)
    expect(JSON.stringify(events)).not.toContain('secret-function-output')
    for (const event of events) {
      expect(event.context.result).toBeUndefined()
    }
  })

  test('records explicit invoke region and method', async () => {
    const mockFetch = jest.fn().mockResolvedValue(
      new Response('ok', {
        status: 200,
        headers: { 'content-type': 'text/plain' },
      })
    )
    const client = new FunctionsClient('https://example.supabase.co/functions/v1', {
      customFetch: mockFetch as any,
    })

    await client.invoke('health', { region: FunctionRegion.UsEast1, method: 'GET' })

    expect(events[0].context).toEqual({
      name: 'health',
      region: 'us-east-1',
      method: 'GET',
    })
    expect(events[events.length - 1].context.status).toBe(200)
  })

  test('records HTTP status for FunctionsHttpError, FunctionsRelayError, and 0 for FunctionsFetchError', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce(new Response('Internal Error', { status: 500 }))
      .mockResolvedValueOnce(
        new Response('Relay Error', { status: 502, headers: { 'x-relay-error': 'true' } })
      )
      .mockRejectedValueOnce(new TypeError('network down'))

    const client = new FunctionsClient('https://example.supabase.co/functions/v1', {
      customFetch: mockFetch as any,
    })

    const httpRes = await client.invoke('boom')
    expect(httpRes.error).toBeInstanceOf(FunctionsHttpError)
    expect(events.find((e) => e.phase === 'asyncEnd')?.context.status).toBe(500)

    events = []
    const relayRes = await client.invoke('relay-fail')
    expect(relayRes.error).toBeInstanceOf(FunctionsRelayError)
    expect(events.find((e) => e.phase === 'asyncEnd')?.context.status).toBe(502)

    events = []
    const fetchRes = await client.invoke('offline')
    expect(fetchRes.error).toBeInstanceOf(FunctionsFetchError)
    expect(events.find((e) => e.phase === 'asyncEnd')?.context.status).toBe(0)
  })

  test('no-ops cleanly when process.getBuiltinModule is unavailable', async () => {
    const original = (process as any).getBuiltinModule
    const mockFetch = jest.fn().mockResolvedValue(new Response('ok', { status: 200 }))
    const client = new FunctionsClient('https://example.supabase.co/functions/v1', {
      customFetch: mockFetch as any,
    })

    try {
      Object.defineProperty(process, 'getBuiltinModule', {
        value: undefined,
        configurable: true,
        writable: true,
      })
      const { data, error } = await client.invoke('hello-world')
      expect(error).toBeNull()
      expect(data).toBe('ok')
      expect(events).toHaveLength(0)
    } finally {
      Object.defineProperty(process, 'getBuiltinModule', {
        value: original,
        configurable: true,
        writable: true,
      })
    }

    await client.invoke('hello-world')
    expect(events.length).toBeGreaterThan(0)
  })
})
