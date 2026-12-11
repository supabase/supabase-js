import { tracingChannel } from 'node:diagnostics_channel'
import GoTrueClient from '../src/GoTrueClient'
import { AuthApiError, AuthRetryableFetchError } from '../src/lib/errors'
import type { AuthTracingContext } from '../src/lib/diagnostics'

interface CapturedEvent {
  phase: 'start' | 'end' | 'asyncStart' | 'asyncEnd' | 'error'
  context: AuthTracingContext & { error?: unknown; result?: unknown }
}

function makeJsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const SAMPLE_SESSION = {
  access_token: 'secret-access-token',
  refresh_token: 'secret-refresh-token',
  token_type: 'bearer',
  expires_in: 3600,
  user: {
    id: 'user-1',
    aud: 'authenticated',
    role: 'authenticated',
    email: 'ada@example.com',
    app_metadata: {},
    user_metadata: {},
    created_at: '2026-01-01T00:00:00Z',
  },
}

describe('supabase:auth diagnostics_channel', () => {
  const channel = tracingChannel('supabase:auth')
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

  function createClient(mockFetch: jest.Mock) {
    return new GoTrueClient({
      url: 'https://example.supabase.co/auth/v1',
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
      fetch: mockFetch as any,
    })
  }

  test('publishes signInWithPassword lifecycle without leaking credentials or tokens', async () => {
    const mockFetch = jest.fn().mockResolvedValue(makeJsonResponse(SAMPLE_SESSION, 200))
    const client = createClient(mockFetch)

    const { data, error } = await client.signInWithPassword({
      email: 'ada@example.com',
      password: 'super-secret-password',
    })

    expect(error).toBeNull()
    expect(data.user?.id).toBe('user-1')
    expect(events.map((e) => e.phase)).toEqual(['start', 'end', 'asyncStart', 'asyncEnd'])
    expect(events[0].context).toEqual({
      operation: 'signInWithPassword',
      method: 'POST',
    })
    expect(events[3].context.status).toBe(200)

    const serializedAllPhases = JSON.stringify(events)
    expect(serializedAllPhases).not.toContain('super-secret-password')
    expect(serializedAllPhases).not.toContain('ada@example.com')
    expect(serializedAllPhases).not.toContain('secret-access-token')
    expect(serializedAllPhases).not.toContain('secret-refresh-token')
    for (const event of events) {
      expect(event.context.result).toBeUndefined()
    }
  })

  test('excludes admin generateLink OTPs and action links across all lifecycle phases', async () => {
    const mockFetch = jest.fn().mockResolvedValue(
      makeJsonResponse(
        {
          action_link: 'https://example.supabase.co/auth/v1/verify?token=secret-action-token',
          email_otp: '987654',
          hashed_token: 'secret-hashed-token',
          redirect_to: 'https://app.example.com',
          verification_type: 'magiclink',
          id: '00000000-0000-0000-0000-000000000001',
          email: 'ada@example.com',
        },
        200
      )
    )
    const client = createClient(mockFetch)

    const { data, error } = await client.admin.generateLink({
      type: 'magiclink',
      email: 'ada@example.com',
    })

    expect(error).toBeNull()
    expect(data.properties?.email_otp).toBe('987654')
    expect(events.map((e) => e.phase)).toEqual(['start', 'end', 'asyncStart', 'asyncEnd'])

    const serializedAllPhases = JSON.stringify(events)
    expect(serializedAllPhases).not.toContain('secret-action-token')
    expect(serializedAllPhases).not.toContain('987654')
    expect(serializedAllPhases).not.toContain('secret-hashed-token')
    expect(serializedAllPhases).not.toContain('ada@example.com')
    for (const event of events) {
      expect(event.context.result).toBeUndefined()
    }
  })

  test('publishes refreshSession, getUser, signOut, and admin operations', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce(makeJsonResponse(SAMPLE_SESSION, 200))
      .mockResolvedValueOnce(makeJsonResponse(SAMPLE_SESSION.user, 200))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(makeJsonResponse(SAMPLE_SESSION.user, 200))

    const client = createClient(mockFetch)

    await client.refreshSession({ refresh_token: 'old-refresh-token' })
    expect(events[0].context).toEqual({ operation: 'refreshSession', method: 'POST' })
    expect(events[events.length - 1].context.status).toBe(200)

    events = []
    await client.getUser('secret-jwt-token')
    expect(events[0].context).toEqual({ operation: 'getUser', method: 'GET' })
    expect(events[events.length - 1].context.status).toBe(200)
    expect(JSON.stringify(events[0].context)).not.toContain('secret-jwt-token')

    events = []
    await client.admin.signOut('secret-jwt-token')
    expect(events[0].context).toEqual({ operation: 'signOut', method: 'POST' })
    expect(events[events.length - 1].context.status).toBe(204)

    events = []
    await client.admin.getUserById('00000000-0000-0000-0000-000000000001')
    expect(events[0].context).toEqual({ operation: 'admin.getUserById', method: 'GET' })
    expect(events[events.length - 1].context.status).toBe(200)
  })

  test('publishes error event with HTTP status on API failure', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValue(
        makeJsonResponse({ code: 'invalid_credentials', msg: 'Invalid login credentials' }, 400)
      )
    const client = createClient(mockFetch)

    const { error } = await client.signInWithPassword({
      email: 'ada@example.com',
      password: 'wrong',
    })

    expect(error).toBeInstanceOf(AuthApiError)
    expect(events.map((e) => e.phase)).toEqual(['start', 'end', 'error', 'asyncStart', 'asyncEnd'])
    const errEvent = events.find((e) => e.phase === 'error')!
    expect(errEvent.context.operation).toBe('signInWithPassword')
    expect(errEvent.context.status).toBe(400)
    expect(errEvent.context.error).toBeInstanceOf(AuthApiError)
  })

  test('publishes error event with status 0 on network failure', async () => {
    const mockFetch = jest.fn().mockRejectedValue(new TypeError('network down'))
    const client = createClient(mockFetch)

    const { error } = await client.getUser('jwt-123')

    expect(error).toBeInstanceOf(AuthRetryableFetchError)
    const errEvent = events.find((e) => e.phase === 'error')!
    expect(errEvent.context.operation).toBe('getUser')
    expect(errEvent.context.status).toBe(0)
    expect(errEvent.context.error).toBeInstanceOf(AuthRetryableFetchError)
  })

  test('no-ops cleanly when process.getBuiltinModule is unavailable', async () => {
    const original = (process as any).getBuiltinModule
    const mockFetch = jest.fn().mockResolvedValue(makeJsonResponse(SAMPLE_SESSION.user, 200))
    const client = createClient(mockFetch)

    try {
      Object.defineProperty(process, 'getBuiltinModule', {
        value: undefined,
        configurable: true,
        writable: true,
      })
      const { data, error } = await client.getUser('jwt-123')
      expect(error).toBeNull()
      expect(data.user?.id).toBe('user-1')
      expect(events).toHaveLength(0)
    } finally {
      Object.defineProperty(process, 'getBuiltinModule', {
        value: original,
        configurable: true,
        writable: true,
      })
    }

    await client.getUser('jwt-123')
    expect(events.length).toBeGreaterThan(0)
  })
})
