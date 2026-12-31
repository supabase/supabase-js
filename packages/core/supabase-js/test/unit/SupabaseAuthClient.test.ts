import { GoTrueClient } from '@supabase/auth-js'
import { SupabaseAuthClient } from '../../src/lib/SupabaseAuthClient'
import SupabaseClient from '../../src/SupabaseClient'
import { DEFAULT_HEADERS } from '../../src/lib/constants'

const DEFAULT_OPTIONS = {
  auth: {
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: true,
  },
  global: {
    headers: DEFAULT_HEADERS,
  },
  db: {
    schema: 'public',
  },
}
const settings = { ...DEFAULT_OPTIONS }

const authSettings = { ...settings.global, ...settings.auth }

test('it should create a new instance of the class', () => {
  const authClient = new SupabaseAuthClient(authSettings)
  expect(authClient).toBeInstanceOf(SupabaseAuthClient)
})

test('_initSupabaseAuthClient should overwrite authHeaders if headers are provided', () => {
  const authClient = new SupabaseClient('https://example.supabase.com', 'supabaseKey')[
    '_initSupabaseAuthClient'
  ](authSettings, {
    Authorization: 'Bearer custom-auth-header',
  })
  expect(authClient['headers']['Authorization']).toBe('Bearer custom-auth-header')
  expect(authClient['headers']['apikey']).toBe('supabaseKey')
})

test('_initSupabaseAuthClient should pass through throwOnError option', () => {
  const client = new SupabaseClient('https://example.supabase.com', 'supabaseKey')
  const authClient = client['_initSupabaseAuthClient'](
    { ...authSettings, throwOnError: true },
    undefined,
    undefined
  )

  expect((authClient as any).isThrowOnErrorEnabled()).toBe(true)
})

test('createClient should accept auth.throwOnError and wire it to auth client', () => {
  const supa = new SupabaseClient('https://example.supabase.com', 'supabaseKey', {
    auth: { throwOnError: true },
  })
  expect((supa.auth as any).isThrowOnErrorEnabled()).toBe(true)
})

// The two tests below verify that `lockAcquireTimeout` flows from
// `createClient({ auth: { lockAcquireTimeout: ... }})` through to the
// constructed `GoTrueClient` instance. The field is `protected`, so we
// cast through `unknown` to a precise shape rather than using `as any`.
// The targeted cast is deliberate: when the legacy lock path is removed in
// v3 (see `// TODO(v3): remove …` markers in `GoTrueClient.ts` and the
// SDK Linear ticket for the v3 cleanup), `grep -rn "lockAcquireTimeout"`
// surfaces both the production code AND these tests together so the
// removal is mechanical.

test('_initSupabaseAuthClient should pass through lockAcquireTimeout option', () => {
  const client = new SupabaseClient('https://example.supabase.com', 'supabaseKey')
  const authClient = client['_initSupabaseAuthClient'](
    { ...authSettings, lockAcquireTimeout: 30_000 },
    undefined,
    undefined
  )

  expect((authClient as unknown as { lockAcquireTimeout: number }).lockAcquireTimeout).toBe(30_000)
})

test('createClient should accept auth.lockAcquireTimeout and wire it to auth client', () => {
  const supa = new SupabaseClient('https://example.supabase.com', 'supabaseKey', {
    auth: { lockAcquireTimeout: 30_000 },
  })
  expect((supa.auth as unknown as { lockAcquireTimeout: number }).lockAcquireTimeout).toBe(30_000)
})

test('createClient should accept auth.skipAutoInitialize and wire it to auth client', async () => {
  const initializeSpy = jest.spyOn(GoTrueClient.prototype, 'initialize')
  try {
    const supa = new SupabaseClient('https://example.supabase.com', 'supabaseKey', {
      auth: { skipAutoInitialize: true },
    })
    // Wait a tick to let any auto-initialization run
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(initializeSpy).not.toHaveBeenCalled()
    expect(supa.auth).toBeInstanceOf(SupabaseAuthClient)
  } finally {
    initializeSpy.mockRestore()
  }
})

test('createClient gates MFA recovery codes methods when auth.experimental.recoveryCodes is not set', async () => {
  const supa = new SupabaseClient('https://example.supabase.com', 'supabaseKey')
  await expect(supa.auth.mfa.recoveryCodes.getStatus()).rejects.toThrow(
    /experimental.*recoveryCodes/
  )
})

test('createClient with auth.experimental.recoveryCodes enables the MFA recovery codes API', async () => {
  const statusResponse = {
    id: '00000000-0000-0000-0000-000000000000',
    type: 'recovery_code',
    total: 10,
    remaining: 7,
  }
  const mockFetch = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    headers: new Headers(),
    json: () => Promise.resolve(statusResponse),
  })
  const supa = new SupabaseClient('https://example.supabase.com', 'supabaseKey', {
    auth: { experimental: { recoveryCodes: true }, persistSession: false, autoRefreshToken: false },
    global: { fetch: mockFetch },
  })

  const { data, error } = await supa.auth.mfa.recoveryCodes.getStatus()

  expect(error).toBeNull()
  expect(data).toEqual(statusResponse)
  const [url, params] = mockFetch.mock.calls[0]
  expect(url).toBe('https://example.supabase.com/auth/v1/factors/recovery-codes')
  expect(params.method).toBe('GET')
})

describe('session load when the client is constructed', () => {
  const STORAGE_KEY = 'sb-example-auth-token'

  const createSession = (expiresIn: number, accessToken: string) => ({
    access_token: accessToken,
    refresh_token: 'refresh-token',
    token_type: 'bearer',
    expires_in: expiresIn,
    expires_at: Math.floor(Date.now() / 1000) + expiresIn,
    user: { id: 'user-id', aud: 'authenticated', app_metadata: {}, user_metadata: {} },
  })

  // Lets the unawaited work the constructor starts run to completion
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

  const setup = (expiresIn: number, auth: { skipAutoInitialize?: boolean }) => {
    const stored = JSON.stringify(createSession(expiresIn, 'stored-access-token'))
    const getItem = jest.fn((key: string) => (key === STORAGE_KEY ? stored : null))
    const setItem = jest.fn()
    const fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST' && String(input).includes('/auth/v1/token')) {
        return new Response(JSON.stringify(createSession(3600, 'refreshed-access-token')), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response('{}', { status: 202, headers: { 'content-type': 'application/json' } })
    })
    // The listener SupabaseClient registers to pass new tokens on to Realtime
    const handleTokenChanged = jest.spyOn(
      SupabaseClient.prototype as unknown as { _handleTokenChanged: (...args: unknown[]) => void },
      '_handleTokenChanged'
    )

    const client = new SupabaseClient('https://example.supabase.com', 'supabaseKey', {
      auth: {
        autoRefreshToken: false,
        detectSessionInUrl: false,
        storage: { getItem, setItem, removeItem: jest.fn() },
        ...auth,
      },
      global: { fetch: fetch as unknown as typeof globalThis.fetch },
    })

    return { client, getItem, setItem, fetch, handleTokenChanged }
  }

  afterEach(() => {
    jest.restoreAllMocks()
  })

  test('by default the stored session is loaded and passed on as INITIAL_SESSION', async () => {
    const { getItem, handleTokenChanged } = setup(3600, {})
    await settle()

    expect(getItem).toHaveBeenCalledWith(STORAGE_KEY)
    expect(handleTokenChanged).toHaveBeenCalledWith(
      'INITIAL_SESSION',
      'CLIENT',
      'stored-access-token'
    )
  })

  test('with skipAutoInitialize, constructing the client does not load the session', async () => {
    const { getItem, setItem, fetch, handleTokenChanged } = setup(3600, {
      skipAutoInitialize: true,
    })
    await settle()

    expect(getItem).not.toHaveBeenCalled()
    expect(setItem).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    expect(handleTokenChanged).not.toHaveBeenCalled()
  })

  test('with skipAutoInitialize, constructing the client does not refresh an expiring session', async () => {
    const { getItem, setItem, fetch } = setup(30, { skipAutoInitialize: true })
    await settle()

    expect(getItem).not.toHaveBeenCalled()
    expect(setItem).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  test('with skipAutoInitialize, a later refresh still reaches the token listener', async () => {
    const { client, fetch, handleTokenChanged } = setup(30, { skipAutoInitialize: true })
    await settle()

    const { data } = await client.auth.getSession()

    expect(data.session?.access_token).toBe('refreshed-access-token')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(handleTokenChanged).toHaveBeenCalledWith(
      'TOKEN_REFRESHED',
      'CLIENT',
      'refreshed-access-token'
    )
  })

  test('with skipAutoInitialize, a Realtime HTTP broadcast still carries the session token', async () => {
    const { client, fetch } = setup(3600, { skipAutoInitialize: true })

    await client.channel('room').httpSend('event', { hello: 'world' })

    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, init] = fetch.mock.calls[0]
    expect(String(url)).toContain('/realtime/v1/api/broadcast')
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer stored-access-token')
  })
})
