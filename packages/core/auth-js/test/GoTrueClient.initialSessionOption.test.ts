import GoTrueClient from '../src/GoTrueClient'
import type { AuthChangeEvent, Session, SupportedStorage } from '../src/lib/types'

const STORAGE_KEY = 'test-initial-session-option'

const createSession = (expiresIn: number, refreshToken = 'stored-refresh-token') => ({
  access_token: `access-token-${refreshToken}`,
  refresh_token: refreshToken,
  token_type: 'bearer',
  expires_in: expiresIn,
  expires_at: Math.floor(Date.now() / 1000) + expiresIn,
  user: {
    id: 'test-user-id',
    aud: 'authenticated',
    role: 'authenticated',
    email: 'user@example.com',
    app_metadata: {},
    user_metadata: {},
    created_at: new Date(0).toISOString(),
  },
})

// Lets the unawaited work that onAuthStateChange() starts run to completion
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

function setup(expiresIn: number) {
  const items: Record<string, string> = { [STORAGE_KEY]: JSON.stringify(createSession(expiresIn)) }
  const getItem = jest.fn((key: string) => items[key] ?? null)
  const setItem = jest.fn((key: string, value: string) => {
    items[key] = value
  })
  const removeItem = jest.fn((key: string) => {
    delete items[key]
  })
  const storage: SupportedStorage = { getItem, setItem, removeItem }

  const fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/token?grant_type=refresh_token')) {
      return new Response(JSON.stringify(createSession(3600, 'rotated-refresh-token')), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response(null, { status: 204 })
  })

  // skipAutoInitialize, as a server client would set it: nothing but the
  // listener can load the session while the test is not calling the client.
  const client = new GoTrueClient({
    url: 'http://localhost:9999',
    autoRefreshToken: false,
    persistSession: true,
    detectSessionInUrl: false,
    skipAutoInitialize: true,
    storage,
    storageKey: STORAGE_KEY,
    fetch: fetch as unknown as typeof globalThis.fetch,
  })

  const events: Array<[AuthChangeEvent, string | undefined]> = []
  const callback = (event: AuthChangeEvent, session: Session | null) => {
    events.push([event, session?.refresh_token])
  }

  return { client, getItem, setItem, fetch, events, callback }
}

describe('onAuthStateChange() emitInitialSession option', () => {
  let dateNow: jest.SpyInstance

  beforeEach(() => {
    dateNow = jest.spyOn(Date, 'now')
  })

  afterEach(() => {
    dateNow.mockRestore()
  })

  test('by default the callback receives INITIAL_SESSION, which loads the session', async () => {
    const { client, getItem, fetch, events, callback } = setup(3600)
    dateNow.mockClear()

    client.onAuthStateChange(callback)
    await settle()

    expect(events).toEqual([['INITIAL_SESSION', 'stored-refresh-token']])
    expect(getItem).toHaveBeenCalledWith(STORAGE_KEY)
    expect(dateNow).toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  test('by default a session about to expire is refreshed when the callback is registered', async () => {
    const { client, fetch, setItem, events, callback } = setup(30)

    client.onAuthStateChange(callback)
    await settle()

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(String(fetch.mock.calls[0][0])).toContain('/token?grant_type=refresh_token')
    expect(setItem).toHaveBeenCalledWith(STORAGE_KEY, expect.any(String))
    expect(events).toEqual([
      ['TOKEN_REFRESHED', 'rotated-refresh-token'],
      ['INITIAL_SESSION', 'rotated-refresh-token'],
    ])
  })

  test('emitInitialSession: true behaves like the default', async () => {
    const { client, events, callback } = setup(3600)

    client.onAuthStateChange(callback, { emitInitialSession: true })
    await settle()

    expect(events).toEqual([['INITIAL_SESSION', 'stored-refresh-token']])
  })

  test('emitInitialSession: false registers the callback without loading the session', async () => {
    const { client, getItem, setItem, fetch, events, callback } = setup(3600)
    dateNow.mockClear()

    const { data } = client.onAuthStateChange(callback, { emitInitialSession: false })
    await settle()

    expect(data.subscription.id).toBeDefined()
    expect(events).toEqual([])
    expect(getItem).not.toHaveBeenCalled()
    expect(setItem).not.toHaveBeenCalled()
    expect(dateNow).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  test('emitInitialSession: false does not refresh a session that is about to expire', async () => {
    const { client, getItem, setItem, fetch, events, callback } = setup(30)

    client.onAuthStateChange(callback, { emitInitialSession: false })
    await settle()

    expect(events).toEqual([])
    expect(getItem).not.toHaveBeenCalled()
    expect(setItem).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  test('a callback registered with emitInitialSession: false receives later events', async () => {
    const { client, fetch, events, callback } = setup(30)

    client.onAuthStateChange(callback, { emitInitialSession: false })
    await settle()
    expect(events).toEqual([])

    // The first read is the caller's own: it refreshes, and the callback is told
    const { data, error } = await client.getSession()
    expect(error).toBeNull()
    expect(data.session?.refresh_token).toBe('rotated-refresh-token')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(events).toEqual([['TOKEN_REFRESHED', 'rotated-refresh-token']])

    await client.signOut({ scope: 'local' })
    expect(events).toEqual([
      ['TOKEN_REFRESHED', 'rotated-refresh-token'],
      ['SIGNED_OUT', undefined],
    ])
  })

  test('unsubscribe removes a callback registered with emitInitialSession: false', async () => {
    const { client, events, callback } = setup(30)

    const { data } = client.onAuthStateChange(callback, { emitInitialSession: false })
    data.subscription.unsubscribe()

    await client.getSession()
    expect(events).toEqual([])
  })

  test('each callback decides for itself', async () => {
    const { client, events, callback } = setup(3600)
    const other: AuthChangeEvent[] = []

    client.onAuthStateChange(callback, { emitInitialSession: false })
    client.onAuthStateChange((event) => {
      other.push(event)
    })
    await settle()

    expect(events).toEqual([])
    expect(other).toEqual(['INITIAL_SESSION'])
  })
})
