import GoTrueClient from '../src/GoTrueClient'
import { EXPIRY_MARGIN_MS } from '../src/lib/constants'
import { memoryLocalStorageAdapter } from '../src/lib/local-storage'

const STORAGE_KEY = 'test-refresh-margin'

const user = {
  id: 'test-user-id',
  aud: 'authenticated',
  role: 'authenticated',
  email: 'user@example.com',
  app_metadata: {},
  user_metadata: {},
  created_at: new Date(0).toISOString(),
}

const makeSession = (expiresInSeconds: number, lifetimeSeconds = 3600) => ({
  access_token: 'old-access-token',
  refresh_token: 'old-refresh-token',
  token_type: 'bearer',
  expires_in: lifetimeSeconds,
  expires_at: Math.floor(Date.now() / 1000) + expiresInSeconds,
  user,
})

const refreshingFetch = () =>
  jest.fn().mockImplementation(
    async () =>
      new Response(
        JSON.stringify({
          access_token: 'new-access-token',
          refresh_token: 'new-refresh-token',
          token_type: 'bearer',
          expires_in: 3600,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
  )

const setup = ({
  expiresInSeconds,
  lifetimeSeconds,
  refreshMarginMs,
}: {
  expiresInSeconds: number
  lifetimeSeconds?: number
  refreshMarginMs?: number
}) => {
  const mockFetch = refreshingFetch()
  const storage = memoryLocalStorageAdapter({
    [STORAGE_KEY]: JSON.stringify(makeSession(expiresInSeconds, lifetimeSeconds)),
  })
  const client = new GoTrueClient({
    url: 'http://localhost:9999',
    autoRefreshToken: false,
    persistSession: true,
    storage,
    storageKey: STORAGE_KEY,
    fetch: mockFetch,
    refreshMarginMs,
  })
  return { client, mockFetch }
}

const refreshCalls = (mockFetch: jest.Mock) =>
  mockFetch.mock.calls.filter(([url]) => String(url).includes('grant_type=refresh_token'))

const marginOf = (client: GoTrueClient) =>
  (client as unknown as { refreshMarginMs: number }).refreshMarginMs

describe('refreshMarginMs', () => {
  test('defaults to EXPIRY_MARGIN_MS', () => {
    const { client } = setup({ expiresInSeconds: 3600 })
    expect(marginOf(client)).toBe(EXPIRY_MARGIN_MS)
  })

  test.each([[-1], [Number.NaN], [Number.POSITIVE_INFINITY]])(
    'falls back to the default for %p',
    (refreshMarginMs) => {
      const { client } = setup({ expiresInSeconds: 3600, refreshMarginMs })
      expect(marginOf(client)).toBe(EXPIRY_MARGIN_MS)
    }
  )

  test('getSession() keeps the default 90 second margin when the option is not set', async () => {
    const outside = setup({ expiresInSeconds: 120 })
    const { data } = await outside.client.getSession()
    expect(data.session?.access_token).toBe('old-access-token')
    expect(refreshCalls(outside.mockFetch)).toHaveLength(0)

    const inside = setup({ expiresInSeconds: 60 })
    const { data: refreshed } = await inside.client.getSession()
    expect(refreshed.session?.access_token).toBe('new-access-token')
    expect(refreshCalls(inside.mockFetch)).toHaveLength(1)
  })

  test('getSession() refreshes within a wider margin', async () => {
    const { client, mockFetch } = setup({ expiresInSeconds: 200, refreshMarginMs: 5 * 60 * 1000 })

    const { data } = await client.getSession()

    expect(data.session?.access_token).toBe('new-access-token')
    expect(refreshCalls(mockFetch)).toHaveLength(1)
  })

  test('getSession() does not refresh outside a narrower margin', async () => {
    const { client, mockFetch } = setup({ expiresInSeconds: 60, refreshMarginMs: 10 * 1000 })

    const { data } = await client.getSession()

    expect(data.session?.access_token).toBe('old-access-token')
    expect(refreshCalls(mockFetch)).toHaveLength(0)
  })

  test('caps a wider margin at half of the access token lifetime', async () => {
    // 10 minute margin on a 5 minute token: capped at 150 seconds.
    const outside = setup({
      expiresInSeconds: 200,
      lifetimeSeconds: 300,
      refreshMarginMs: 10 * 60 * 1000,
    })
    const { data } = await outside.client.getSession()
    expect(data.session?.access_token).toBe('old-access-token')
    expect(refreshCalls(outside.mockFetch)).toHaveLength(0)

    const inside = setup({
      expiresInSeconds: 120,
      lifetimeSeconds: 300,
      refreshMarginMs: 10 * 60 * 1000,
    })
    const { data: refreshed } = await inside.client.getSession()
    expect(refreshed.session?.access_token).toBe('new-access-token')
    expect(refreshCalls(inside.mockFetch)).toHaveLength(1)
  })

  test('never caps a wider margin below the default', async () => {
    // Half of a 60 second lifetime is below 90 seconds, so the default applies.
    const { client, mockFetch } = setup({
      expiresInSeconds: 80,
      lifetimeSeconds: 60,
      refreshMarginMs: 10 * 60 * 1000,
    })

    await client.getSession()

    expect(refreshCalls(mockFetch)).toHaveLength(1)
  })

  test('the auto refresh tick uses a threshold derived from the margin', () => {
    const threshold = (refreshMarginMs?: number, lifetimeSeconds = 3600) => {
      const { client } = setup({ expiresInSeconds: 3600, refreshMarginMs })
      return (
        client as unknown as {
          _refreshThresholdTicksFor: (session: { expires_in: number }) => number
        }
      )._refreshThresholdTicksFor({ expires_in: lifetimeSeconds })
    }

    expect(threshold()).toBe(3)
    expect(threshold(5 * 60 * 1000)).toBe(10)
    expect(threshold(45 * 1000)).toBe(2)
    expect(threshold(0)).toBe(0)
    // Capped at half of a 5 minute lifetime: 150 seconds.
    expect(threshold(10 * 60 * 1000, 300)).toBe(5)
  })

  test('the auto refresh tick refreshes within a wider margin', async () => {
    const { client, mockFetch } = setup({ expiresInSeconds: 200, refreshMarginMs: 5 * 60 * 1000 })
    await client.initialize()
    mockFetch.mockClear()

    // Store a session that expires within the margin again, then run one tick.
    await (client as any)._saveSession(makeSession(200))
    await (client as any)._autoRefreshTokenTick()

    expect(refreshCalls(mockFetch)).toHaveLength(1)
  })
})
