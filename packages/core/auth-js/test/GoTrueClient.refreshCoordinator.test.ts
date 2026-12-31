import GoTrueClient from '../src/GoTrueClient'
import { memoryLocalStorageAdapter } from '../src/lib/local-storage'
import type { AuthResponse } from '../src/lib/types'

const STORAGE_KEY = 'test-refresh-coordinator'

const makeSession = (suffix: string, expiresInSeconds = 3600) => ({
  access_token: `test-access-token-${suffix}`,
  refresh_token: `test-refresh-token-${suffix}`,
  token_type: 'bearer',
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + expiresInSeconds,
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

// Answers each refresh after a short delay, so concurrent refreshes overlap.
const slowRefreshFetch = () =>
  jest.fn().mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
    return new Response(JSON.stringify(makeSession('refreshed')), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  })

const refreshesOf = (mockFetch: jest.Mock, refreshToken: string) =>
  mockFetch.mock.calls.filter(([, init]) => JSON.parse(init.body).refresh_token === refreshToken)
    .length

const inFlightCoordinator = () => {
  const inFlight = new Map<string, Promise<AuthResponse>>()
  return jest.fn((refreshToken: string, refresh: () => Promise<AuthResponse>) => {
    let pending = inFlight.get(refreshToken)
    if (!pending) {
      pending = refresh().finally(() => inFlight.delete(refreshToken))
      inFlight.set(refreshToken, pending)
    }
    return pending
  })
}

// One client per "request", each with its own storage holding the same
// expired session, as a server creates them.
const makeClient = (
  mockFetch: jest.Mock,
  refreshCoordinator?: ReturnType<typeof inFlightCoordinator>
) => {
  const storage = memoryLocalStorageAdapter({
    [STORAGE_KEY]: JSON.stringify(makeSession('stored', -60)),
  })
  const client = new GoTrueClient({
    url: 'http://localhost:9999',
    autoRefreshToken: false,
    persistSession: true,
    storage,
    storageKey: STORAGE_KEY,
    fetch: mockFetch,
    refreshCoordinator,
  })
  const events: string[] = []
  client.onAuthStateChange((event) => {
    events.push(event)
  })
  return { client, storage, events }
}

describe('refreshCoordinator', () => {
  let consoleSpies: jest.SpyInstance[]

  beforeEach(() => {
    consoleSpies = [
      jest.spyOn(console, 'warn').mockImplementation(() => {}),
      jest.spyOn(console, 'error').mockImplementation(() => {}),
    ]
  })

  afterEach(() => {
    consoleSpies.forEach((spy) => spy.mockRestore())
  })

  test('clients sharing a coordinator send one refresh for the same refresh token', async () => {
    const mockFetch = slowRefreshFetch()
    const coordinator = inFlightCoordinator()
    const a = makeClient(mockFetch, coordinator)
    const b = makeClient(mockFetch, coordinator)

    const [resultA, resultB] = await Promise.all([a.client.getSession(), b.client.getSession()])

    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(coordinator.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(new Set(coordinator.mock.calls.map(([token]) => token))).toEqual(
      new Set(['test-refresh-token-stored'])
    )
    for (const [{ data, error }, { storage, events }] of [
      [resultA, a],
      [resultB, b],
    ] as const) {
      expect(error).toBeNull()
      expect(data.session?.access_token).toBe('test-access-token-refreshed')
      expect(JSON.parse((await storage.getItem(STORAGE_KEY)) as string).refresh_token).toBe(
        'test-refresh-token-refreshed'
      )
      expect(events).toContain('TOKEN_REFRESHED')
    }
  })

  test('without a coordinator each client sends its own refresh', async () => {
    const mockFetch = slowRefreshFetch()
    const a = makeClient(mockFetch)
    const b = makeClient(mockFetch)

    await Promise.all([a.client.getSession(), b.client.getSession()])

    expect(mockFetch).toHaveBeenCalledTimes(2)
  })

  test('a shared error result reaches every client', async () => {
    const mockFetch = jest.fn().mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
      return new Response(
        JSON.stringify({ error_code: 'refresh_token_not_found', message: 'Invalid Refresh Token' }),
        { status: 400 }
      )
    })
    const coordinator = inFlightCoordinator()
    const a = makeClient(mockFetch, coordinator)
    const b = makeClient(mockFetch, coordinator)

    const results = await Promise.all([
      a.client.refreshSession({ refresh_token: 'shared-token' }),
      b.client.refreshSession({ refresh_token: 'shared-token' }),
    ])

    expect(refreshesOf(mockFetch, 'shared-token')).toBe(1)
    for (const { error } of results) {
      expect(error?.name).toBe('AuthApiError')
      expect(error?.code).toBe('refresh_token_not_found')
    }
  })

  test('refresh tokens that differ are not shared', async () => {
    const mockFetch = slowRefreshFetch()
    const coordinator = inFlightCoordinator()
    const a = makeClient(mockFetch, coordinator)
    const b = makeClient(mockFetch, coordinator)

    await Promise.all([
      a.client.refreshSession({ refresh_token: 'token-a' }),
      b.client.refreshSession({ refresh_token: 'token-b' }),
    ])

    expect(refreshesOf(mockFetch, 'token-a')).toBe(1)
    expect(refreshesOf(mockFetch, 'token-b')).toBe(1)
  })
})
