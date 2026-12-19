import GoTrueClient from '../src/GoTrueClient'
import { memoryLocalStorageAdapter } from '../src/lib/local-storage'
import { AUTO_REFRESH_TICK_DURATION_MS } from '../src/lib/constants'

type ConnectivityStatus = 'online' | 'offline'

function createConnectivityStore(initial: ConnectivityStatus = 'online') {
  let state: ConnectivityStatus = initial
  const listeners = new Set<() => void>()

  return {
    store: {
      subscribe(listener: () => void) {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
      getSnapshot() {
        return state
      },
    },
    set(next: ConnectivityStatus) {
      if (state === next) return
      state = next
      for (const listener of Array.from(listeners)) {
        listener()
      }
    },
    listenerCount() {
      return listeners.size
    },
  }
}

function makeDueSession(suffix: string, expiresInSeconds = 30) {
  return {
    access_token: `access-${suffix}`,
    refresh_token: `refresh-${suffix}`,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + expiresInSeconds,
    user: {
      id: 'user-1',
      aud: 'authenticated',
      role: 'authenticated',
      email: 'user@example.com',
      app_metadata: {},
      user_metadata: {},
      created_at: new Date(0).toISOString(),
    },
  }
}

describe('GoTrueClient connectivity signal', () => {
  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it('defers initial due refresh while offline and refreshes immediately on online', async () => {
    const storageKey = 'test-auth-conn-init'
    const storage = memoryLocalStorageAdapter({
      [storageKey]: JSON.stringify(makeDueSession('old', 20)),
    })
    const mockFetch = jest.fn().mockImplementation(async () => {
      return new Response(JSON.stringify(makeDueSession('new', 3600)), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    const connectivity = createConnectivityStore('offline')

    const client = new GoTrueClient({
      url: 'http://localhost:9999',
      autoRefreshToken: true,
      persistSession: true,
      storage,
      storageKey,
      fetch: mockFetch,
      connectivity: connectivity.store,
    })

    try {
      await client.initialize()
      await new Promise((r) => setTimeout(r, 10))
      expect(mockFetch).not.toHaveBeenCalled()

      connectivity.set('online')
      await new Promise((r) => setTimeout(r, 20))

      expect(mockFetch).toHaveBeenCalledTimes(1)
      expect(String(mockFetch.mock.calls[0][0])).toContain('/token?grant_type=refresh_token')
      const { data } = await client.getSession()
      expect(data.session?.access_token).toBe('access-new')
    } finally {
      await client.dispose()
      expect(connectivity.listenerCount()).toBe(0)
    }
  })

  it('skips auto-refresh ticks while offline and avoids cooldown lockout after offline failure', async () => {
    jest.useFakeTimers()

    const storageKey = 'test-auth-conn-tick'
    const storage = memoryLocalStorageAdapter({
      [storageKey]: JSON.stringify(makeDueSession('stored', 30)),
    })

    let failFetch = true
    const mockFetch = jest.fn().mockImplementation(async () => {
      if (failFetch) {
        throw new TypeError('Failed to fetch')
      }
      return new Response(JSON.stringify(makeDueSession('recovered', 3600)), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    const connectivity = createConnectivityStore('online')

    const client = new GoTrueClient({
      url: 'http://localhost:9999',
      autoRefreshToken: true,
      persistSession: true,
      skipAutoInitialize: true,
      storage,
      storageKey,
      fetch: mockFetch,
      connectivity: connectivity.store,
    })

    try {
      // Simulate offline while a manual refresh fails with a network error:
      // `_refreshAccessToken` stops backoff retries and `lastRefreshFailure` is NOT recorded.
      connectivity.set('offline')
      const failed = await client.refreshSession()
      expect(failed.error).not.toBeNull()
      expect(mockFetch).toHaveBeenCalledTimes(1)

      mockFetch.mockClear()
      await client.startAutoRefresh()

      // Even after multiple tick durations offline, no /token calls fire.
      await jest.advanceTimersByTimeAsync(AUTO_REFRESH_TICK_DURATION_MS * 3)
      expect(mockFetch).not.toHaveBeenCalled()

      // Returning online immediately triggers a refresh without waiting for cooldown.
      failFetch = false
      connectivity.set('online')
      await jest.advanceTimersByTimeAsync(0)

      expect(mockFetch).toHaveBeenCalledTimes(1)
      const { data } = await client.getSession()
      expect(data.session?.access_token).toBe('access-recovered')
    } finally {
      await client.dispose()
      expect(connectivity.listenerCount()).toBe(0)
    }
  })

  it('unsubscribes cleanly on dispose so later online transitions do not fire ticks', async () => {
    const storageKey = 'test-auth-conn-dispose'
    const storage = memoryLocalStorageAdapter({
      [storageKey]: JSON.stringify(makeDueSession('stored', 20)),
    })
    const mockFetch = jest.fn()
    const connectivity = createConnectivityStore('offline')

    const client = new GoTrueClient({
      url: 'http://localhost:9999',
      autoRefreshToken: true,
      persistSession: true,
      storage,
      storageKey,
      fetch: mockFetch,
      connectivity: connectivity.store,
    })

    await client.initialize()
    expect(connectivity.listenerCount()).toBe(1)

    await client.dispose()
    expect(connectivity.listenerCount()).toBe(0)

    connectivity.set('online')
    await new Promise((r) => setTimeout(r, 10))
    expect(mockFetch).not.toHaveBeenCalled()
  })
})
