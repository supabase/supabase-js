import GoTrueClient from '../src/GoTrueClient'
import { AUTO_REFRESH_TICK_DURATION_MS } from '../src/lib/constants'
import { isAuthRetryableFetchError } from '../src/lib/errors'
import { memoryLocalStorageAdapter } from '../src/lib/local-storage'

const STORAGE_KEY = 'test-refresh-retry'

const makeSession = (expiresInSeconds: number) => ({
  access_token: 'test-access-token',
  refresh_token: 'test-refresh-token',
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

const unavailable = () =>
  jest
    .fn()
    .mockImplementation(
      async () => new Response(JSON.stringify({ message: 'unavailable' }), { status: 503 })
    )

const setup = (
  mockFetch: jest.Mock,
  refreshRetry?: { maxElapsedMs?: number },
  expiresInSeconds = 3600
) => {
  const storage = memoryLocalStorageAdapter({
    [STORAGE_KEY]: JSON.stringify(makeSession(expiresInSeconds)),
  })
  const client = new GoTrueClient({
    url: 'http://localhost:9999',
    autoRefreshToken: false,
    persistSession: true,
    storage,
    storageKey: STORAGE_KEY,
    fetch: mockFetch,
    refreshRetry,
  })
  return { client, storage }
}

const refreshCalls = (mockFetch: jest.Mock) =>
  mockFetch.mock.calls.filter(([url]) => String(url).includes('grant_type=refresh_token'))

describe('refreshRetry', () => {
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

  test('defaults to the auto refresh tick duration', () => {
    const { client } = setup(unavailable())
    expect(
      (client as unknown as { refreshRetryMaxElapsedMs: number }).refreshRetryMaxElapsedMs
    ).toBe(AUTO_REFRESH_TICK_DURATION_MS)
  })

  test.each([[{}], [{ maxElapsedMs: -1 }], [{ maxElapsedMs: Number.NaN }]])(
    'falls back to the default for %p',
    (refreshRetry) => {
      const { client } = setup(unavailable(), refreshRetry)
      expect(
        (client as unknown as { refreshRetryMaxElapsedMs: number }).refreshRetryMaxElapsedMs
      ).toBe(AUTO_REFRESH_TICK_DURATION_MS)
    }
  )

  test('maxElapsedMs: 0 makes a single attempt and returns a retryable error', async () => {
    const mockFetch = unavailable()
    const { client } = setup(mockFetch, { maxElapsedMs: 0 })

    const startedAt = Date.now()
    const { error } = await client.refreshSession({ refresh_token: 'test-refresh-token' })

    expect(refreshCalls(mockFetch)).toHaveLength(1)
    expect(isAuthRetryableFetchError(error)).toBe(true)
    expect(Date.now() - startedAt).toBeLessThan(1000)
  })

  test('stops retrying once the next backoff would pass the budget', async () => {
    const mockFetch = unavailable()
    // Attempt 0 at ~0 ms; the 200 ms backoff fits in 500 ms, so attempt 1
    // runs at ~200 ms; the next 400 ms backoff would end at ~600 ms, so the
    // refresh stops there.
    const { client } = setup(mockFetch, { maxElapsedMs: 500 })

    const { error } = await client.refreshSession({ refresh_token: 'test-refresh-token' })

    expect(refreshCalls(mockFetch)).toHaveLength(2)
    expect(isAuthRetryableFetchError(error)).toBe(true)
  })

  test('keeps the stored session when the budget runs out with an expired access token', async () => {
    const mockFetch = unavailable()
    const { client, storage } = setup(mockFetch, { maxElapsedMs: 0 }, -60)
    const signedOut = jest.fn()
    client.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') signedOut()
    })

    const { error } = await client.getSession()

    expect(refreshCalls(mockFetch)).toHaveLength(1)
    expect(isAuthRetryableFetchError(error)).toBe(true)
    expect(await storage.getItem(STORAGE_KEY)).not.toBeNull()
    expect(signedOut).not.toHaveBeenCalled()
  })

  test('does not retry an error that is not retryable', async () => {
    const mockFetch = jest.fn().mockImplementation(
      async () =>
        new Response(JSON.stringify({ code: 'refresh_token_not_found', message: 'x' }), {
          status: 400,
        })
    )
    const { client } = setup(mockFetch, { maxElapsedMs: 10_000 })

    await client.refreshSession({ refresh_token: 'test-refresh-token' })

    expect(refreshCalls(mockFetch)).toHaveLength(1)
  })
})
