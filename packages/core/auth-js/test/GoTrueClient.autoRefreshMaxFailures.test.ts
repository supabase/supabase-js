import GoTrueClient from '../src/GoTrueClient'
import { AUTO_REFRESH_TICK_DURATION_MS, REFRESH_FAILURE_COOLDOWN_MS } from '../src/lib/constants'
import { AuthError, isAuthRetryableFetchError } from '../src/lib/errors'
import { memoryLocalStorageAdapter } from '../src/lib/local-storage'
import type { GoTrueClientOptions, LockFunc, Session } from '../src/lib/types'

const STORAGE_KEY = 'test-auto-refresh-max-failures'

const makeSession = (suffix: string, secondsUntilExpiry: number): Session => ({
  access_token: `access-token-${suffix}`,
  refresh_token: `refresh-token-${suffix}`,
  token_type: 'bearer',
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + secondsUntilExpiry,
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

const createClient = (
  storage: ReturnType<typeof memoryLocalStorageAdapter>,
  mockFetch: jest.Mock,
  extraOptions: Partial<GoTrueClientOptions> = {}
) =>
  new GoTrueClient({
    url: 'http://localhost:9999',
    autoRefreshToken: false,
    persistSession: true,
    storage,
    storageKey: STORAGE_KEY,
    fetch: mockFetch,
    skipAutoInitialize: true,
    ...extraOptions,
  })

describe('autoRefreshMaxFailures', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] })
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('stops auto-refresh after reaching autoRefreshMaxFailures on unreachable server and preserves session', async () => {
    const storage = memoryLocalStorageAdapter({
      [STORAGE_KEY]: JSON.stringify(makeSession('initial', -10)),
    })
    const onAutoRefreshError = jest.fn()
    const mockFetch = jest.fn().mockRejectedValue(new TypeError('Failed to fetch'))

    const client = createClient(storage, mockFetch, {
      autoRefreshMaxFailures: 3,
      onAutoRefreshError,
    })

    try {
      await client.initialize()
      await client.startAutoRefresh()

      // Run initial tick + inner retries (1st failed refresh cycle)
      await jest.advanceTimersByTimeAsync(AUTO_REFRESH_TICK_DURATION_MS)
      expect(onAutoRefreshError).not.toHaveBeenCalled()
      // @ts-expect-error inspect protected field in test
      expect(client.consecutiveAutoRefreshFailures).toBe(1)
      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshTicker).not.toBeNull()

      const fetchCallsAfterFirstCycle = mockFetch.mock.calls.length
      expect(fetchCallsAfterFirstCycle).toBeGreaterThan(0)

      // Advance past cooldown + 2nd failed cycle + cooldown + 3rd failed cycle
      await jest.advanceTimersByTimeAsync(REFRESH_FAILURE_COOLDOWN_MS * 4)

      expect(onAutoRefreshError).toHaveBeenCalledTimes(1)
      const reportedError = onAutoRefreshError.mock.calls[0][0]
      expect(isAuthRetryableFetchError(reportedError)).toBe(true)

      // Ticker has stopped cleanly
      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshTicker).toBeNull()
      // @ts-expect-error inspect protected field in test
      expect(client.consecutiveAutoRefreshFailures).toBe(3)

      // Stored session is preserved so the app decides whether to sign out
      const storedRaw = await storage.getItem(STORAGE_KEY)
      expect(storedRaw).not.toBeNull()
      expect(JSON.parse(storedRaw as string).refresh_token).toBe('refresh-token-initial')

      // Advancing time much further must trigger zero additional /token requests
      const callsAtCap = mockFetch.mock.calls.length
      await jest.advanceTimersByTimeAsync(AUTO_REFRESH_TICK_DURATION_MS * 20)
      expect(mockFetch.mock.calls.length).toBe(callsAtCap)
    } finally {
      await client.dispose()
    }
  })

  it('does not count cooldown-suppressed ticks toward autoRefreshMaxFailures', async () => {
    const storage = memoryLocalStorageAdapter({
      [STORAGE_KEY]: JSON.stringify(makeSession('cooldown', 30)),
    })
    const onAutoRefreshError = jest.fn()
    const mockFetch = jest.fn().mockRejectedValue(new TypeError('Network down'))

    const client = createClient(storage, mockFetch, {
      autoRefreshMaxFailures: 2,
      onAutoRefreshError,
    })

    // Stub _refreshAccessToken directly so each refresh attempt settles synchronously
    // with a retryable fetch error, isolating tick + cooldown counting.
    let refreshAttempts = 0
    // @ts-expect-error stub private method for deterministic test
    client._refreshAccessToken = jest.fn(async () => {
      refreshAttempts += 1
      return {
        data: { session: null, user: null },
        error: Object.assign(new AuthError('Failed to fetch', 0), {
          name: 'AuthRetryableFetchError',
          __isAuthError: true,
        }),
      }
    })

    try {
      await client.initialize()
      await client.startAutoRefresh()

      // t = 0: initial tick -> 1st real attempt fails -> cooldown set for 2 ticks (60s)
      await jest.advanceTimersByTimeAsync(0)
      expect(refreshAttempts).toBe(1)
      // @ts-expect-error inspect protected field in test
      expect(client.consecutiveAutoRefreshFailures).toBe(1)
      expect(onAutoRefreshError).not.toHaveBeenCalled()

      // t = 30s: tick fires during active cooldown -> cached failure returned, must NOT count as failure #2
      await jest.advanceTimersByTimeAsync(AUTO_REFRESH_TICK_DURATION_MS)
      expect(refreshAttempts).toBe(1)
      // @ts-expect-error inspect protected field in test
      expect(client.consecutiveAutoRefreshFailures).toBe(1)
      expect(onAutoRefreshError).not.toHaveBeenCalled()
      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshTicker).not.toBeNull()

      // t = 60s: cooldown expires -> 2nd real attempt runs and fails -> cap of 2 reached!
      await jest.advanceTimersByTimeAsync(AUTO_REFRESH_TICK_DURATION_MS)
      expect(refreshAttempts).toBe(2)
      // @ts-expect-error inspect protected field in test
      expect(client.consecutiveAutoRefreshFailures).toBe(2)
      expect(onAutoRefreshError).toHaveBeenCalledTimes(1)
      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshTicker).toBeNull()

      // Further ticks never fire
      await jest.advanceTimersByTimeAsync(AUTO_REFRESH_TICK_DURATION_MS * 10)
      expect(refreshAttempts).toBe(2)
    } finally {
      await client.dispose()
    }
  })

  it('recovers and resets failure counter when a refresh succeeds before the cap', async () => {
    const storage = memoryLocalStorageAdapter({
      [STORAGE_KEY]: JSON.stringify(makeSession('initial', 30)),
    })
    const onAutoRefreshError = jest.fn()
    const mockFetch = jest.fn()

    const client = createClient(storage, mockFetch, {
      autoRefreshMaxFailures: 3,
      onAutoRefreshError,
    })

    let attempt = 0
    // @ts-expect-error stub private method for deterministic test
    client._refreshAccessToken = jest.fn(async () => {
      attempt += 1
      if (attempt <= 2) {
        return {
          data: { session: null, user: null },
          error: Object.assign(new AuthError('Temporary outage', 503), {
            name: 'AuthRetryableFetchError',
            __isAuthError: true,
          }),
        }
      }
      if (attempt === 3) {
        const refreshed = makeSession('recovered', 120)
        return {
          data: { session: refreshed, user: refreshed.user },
          error: null,
        }
      }
      // Subsequent transient failure after recovery
      return {
        data: { session: null, user: null },
        error: Object.assign(new AuthError('Later blip', 503), {
          name: 'AuthRetryableFetchError',
          __isAuthError: true,
        }),
      }
    })

    try {
      await client.initialize()
      await client.startAutoRefresh()

      // Attempt 1 fails (t = 0)
      await jest.advanceTimersByTimeAsync(0)
      expect(attempt).toBe(1)
      // @ts-expect-error inspect protected field in test
      expect(client.consecutiveAutoRefreshFailures).toBe(1)

      // Attempt 2 fails after cooldown (t = 60s)
      await jest.advanceTimersByTimeAsync(REFRESH_FAILURE_COOLDOWN_MS)
      expect(attempt).toBe(2)
      // @ts-expect-error inspect protected field in test
      expect(client.consecutiveAutoRefreshFailures).toBe(2)
      expect(onAutoRefreshError).not.toHaveBeenCalled()

      // Attempt 3 succeeds after cooldown (t = 120s) -> counter resets to 0
      await jest.advanceTimersByTimeAsync(REFRESH_FAILURE_COOLDOWN_MS)
      expect(attempt).toBe(3)
      // @ts-expect-error inspect protected field in test
      expect(client.consecutiveAutoRefreshFailures).toBe(0)
      expect(onAutoRefreshError).not.toHaveBeenCalled()
      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshTicker).not.toBeNull()

      const stored = JSON.parse((await storage.getItem(STORAGE_KEY)) as string)
      expect(stored.refresh_token).toBe('refresh-token-recovered')

      // Next tick fails once -> counter starts fresh at 1 (does NOT trip cap of 3)
      await jest.advanceTimersByTimeAsync(AUTO_REFRESH_TICK_DURATION_MS)
      expect(attempt).toBe(4)
      // @ts-expect-error inspect protected field in test
      expect(client.consecutiveAutoRefreshFailures).toBe(1)
      expect(onAutoRefreshError).not.toHaveBeenCalled()
      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshTicker).not.toBeNull()
    } finally {
      await client.dispose()
    }
  })

  it('preserves default unlimited retry behavior when autoRefreshMaxFailures is not set', async () => {
    const storage = memoryLocalStorageAdapter({
      [STORAGE_KEY]: JSON.stringify(makeSession('unlimited', -10)),
    })
    const mockFetch = jest.fn()
    const client = createClient(storage, mockFetch)

    let attempts = 0
    // @ts-expect-error stub private method for deterministic test
    client._refreshAccessToken = jest.fn(async () => {
      attempts += 1
      return {
        data: { session: null, user: null },
        error: Object.assign(new AuthError('Offline', 0), {
          name: 'AuthRetryableFetchError',
          __isAuthError: true,
        }),
      }
    })

    try {
      await client.initialize()
      await client.startAutoRefresh()

      await jest.advanceTimersByTimeAsync(REFRESH_FAILURE_COOLDOWN_MS * 6)
      expect(attempts).toBeGreaterThanOrEqual(5)
      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshTicker).not.toBeNull()
    } finally {
      await client.dispose()
    }
  })

  it('allows explicit startAutoRefresh() to reset the counter and recover after hitting the cap', async () => {
    const storage = memoryLocalStorageAdapter({
      [STORAGE_KEY]: JSON.stringify(makeSession('restart', -10)),
    })
    const onAutoRefreshError = jest.fn()
    const mockFetch = jest.fn()
    const client = createClient(storage, mockFetch, {
      autoRefreshMaxFailures: 1,
      onAutoRefreshError,
    })

    let shouldFail = true
    // @ts-expect-error stub private method for deterministic test
    client._refreshAccessToken = jest.fn(async () => {
      if (shouldFail) {
        return {
          data: { session: null, user: null },
          error: Object.assign(new AuthError('Offline', 0), {
            name: 'AuthRetryableFetchError',
            __isAuthError: true,
          }),
        }
      }
      const recovered = makeSession('restarted-ok', 3600)
      return {
        data: { session: recovered, user: recovered.user },
        error: null,
      }
    })

    try {
      await client.initialize()
      await client.startAutoRefresh()

      await jest.advanceTimersByTimeAsync(0)
      expect(onAutoRefreshError).toHaveBeenCalledTimes(1)
      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshTicker).toBeNull()

      // Wait out cooldown and simulate network returning + app restarting auto-refresh
      shouldFail = false
      await jest.advanceTimersByTimeAsync(REFRESH_FAILURE_COOLDOWN_MS)
      await client.startAutoRefresh()
      await jest.advanceTimersByTimeAsync(0)

      // @ts-expect-error inspect protected field in test
      expect(client.consecutiveAutoRefreshFailures).toBe(0)
      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshTicker).not.toBeNull()
      const stored = JSON.parse((await storage.getItem(STORAGE_KEY)) as string)
      expect(stored.refresh_token).toBe('refresh-token-restarted-ok')
    } finally {
      await client.dispose()
    }
  })

  it('works identically with a custom legacy lock without deadlocking', async () => {
    const storage = memoryLocalStorageAdapter({
      [STORAGE_KEY]: JSON.stringify(makeSession('locked', -10)),
    })
    const onAutoRefreshError = jest.fn()
    const mockFetch = jest.fn()
    const customLock: LockFunc = async (_name, _timeout, fn) => await fn()
    const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})

    const client = createClient(storage, mockFetch, {
      lock: customLock,
      autoRefreshMaxFailures: 2,
      onAutoRefreshError,
    })

    let attempts = 0
    // @ts-expect-error stub private method for deterministic test
    client._refreshAccessToken = jest.fn(async () => {
      attempts += 1
      return {
        data: { session: null, user: null },
        error: Object.assign(new AuthError('Offline', 0), {
          name: 'AuthRetryableFetchError',
          __isAuthError: true,
        }),
      }
    })

    try {
      await client.initialize()
      await client.startAutoRefresh()

      await jest.advanceTimersByTimeAsync(REFRESH_FAILURE_COOLDOWN_MS * 3)
      expect(attempts).toBe(2)
      expect(onAutoRefreshError).toHaveBeenCalledTimes(1)
      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshTicker).toBeNull()
    } finally {
      consoleWarnSpy.mockRestore()
      await client.dispose()
    }
  })

  it('ignores non-positive or non-finite autoRefreshMaxFailures values and isolates throwing callbacks', async () => {
    const storage = memoryLocalStorageAdapter({
      [STORAGE_KEY]: JSON.stringify(makeSession('edge', -10)),
    })
    const mockFetch = jest.fn()

    const invalidZero = createClient(storage, mockFetch, { autoRefreshMaxFailures: 0 })
    const invalidNeg = createClient(storage, mockFetch, { autoRefreshMaxFailures: -3 })
    const invalidNaN = createClient(storage, mockFetch, { autoRefreshMaxFailures: Number.NaN })
    const invalidInf = createClient(storage, mockFetch, { autoRefreshMaxFailures: Infinity })

    // @ts-expect-error inspect protected field in test
    expect(invalidZero.autoRefreshMaxFailures).toBeNull()
    // @ts-expect-error inspect protected field in test
    expect(invalidNeg.autoRefreshMaxFailures).toBeNull()
    // @ts-expect-error inspect protected field in test
    expect(invalidNaN.autoRefreshMaxFailures).toBeNull()
    // @ts-expect-error inspect protected field in test
    expect(invalidInf.autoRefreshMaxFailures).toBeNull()

    await invalidZero.dispose()
    await invalidNeg.dispose()
    await invalidNaN.dispose()
    await invalidInf.dispose()

    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    const client = createClient(storage, mockFetch, {
      autoRefreshMaxFailures: 1,
      onAutoRefreshError: () => {
        throw new Error('user callback error')
      },
    })

    // @ts-expect-error stub private method for deterministic test
    client._refreshAccessToken = jest.fn(async () => ({
      data: { session: null, user: null },
      error: Object.assign(new AuthError('Offline', 0), {
        name: 'AuthRetryableFetchError',
        __isAuthError: true,
      }),
    }))

    try {
      await client.initialize()
      await client.startAutoRefresh()
      await jest.advanceTimersByTimeAsync(0)

      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshTicker).toBeNull()
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'onAutoRefreshError callback threw an error',
        expect.any(Error)
      )
    } finally {
      consoleErrorSpy.mockRestore()
      await client.dispose()
    }
  })

  it('isolates async onAutoRefreshError rejections instead of leaking unhandled rejections', async () => {
    const storage = memoryLocalStorageAdapter({
      [STORAGE_KEY]: JSON.stringify(makeSession('async-callback', -10)),
    })
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    const unhandledRejection = jest.fn()
    process.on('unhandledRejection', unhandledRejection)
    const callbackError = new Error('async callback failure')

    const client = createClient(storage, jest.fn(), {
      autoRefreshMaxFailures: 1,
      onAutoRefreshError: async () => {
        throw callbackError
      },
    })

    // @ts-expect-error stub private method for deterministic test
    client._refreshAccessToken = jest.fn(async () => ({
      data: { session: null, user: null },
      error: Object.assign(new AuthError('Offline', 0), {
        name: 'AuthRetryableFetchError',
        __isAuthError: true,
      }),
    }))

    try {
      await client.initialize()
      await client.startAutoRefresh()
      await jest.advanceTimersByTimeAsync(0)
      await new Promise((resolve) => setImmediate(resolve))

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'onAutoRefreshError callback threw an error',
        callbackError
      )
      expect(unhandledRejection).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandledRejection)
      consoleErrorSpy.mockRestore()
      await client.dispose()
    }
  })

  it('ignores a stale in-flight failure after startAutoRefresh resets the budget', async () => {
    const storage = memoryLocalStorageAdapter({
      [STORAGE_KEY]: JSON.stringify(makeSession('stale-in-flight', -10)),
    })
    const onAutoRefreshError = jest.fn()
    const client = createClient(storage, jest.fn(), {
      autoRefreshMaxFailures: 1,
      onAutoRefreshError,
    })

    let resolveRefresh!: (value: unknown) => void
    const pendingRefresh = new Promise((resolve) => {
      resolveRefresh = resolve
    })
    // @ts-expect-error stub private method for deterministic test
    client._refreshAccessToken = jest.fn(() => pendingRefresh)

    try {
      await client.initialize()
      await client.startAutoRefresh()
      await jest.advanceTimersByTimeAsync(0)

      // The old tick is awaiting the in-flight refresh.
      // @ts-expect-error inspect protected field in test
      expect(client.refreshingDeferred).not.toBeNull()

      // Reset the budget and replace the ticker while the old request is pending.
      await client.startAutoRefresh()
      await jest.advanceTimersByTimeAsync(0)

      resolveRefresh({
        data: { session: null, user: null },
        error: Object.assign(new AuthError('Stale failure', 0), {
          name: 'AuthRetryableFetchError',
          __isAuthError: true,
        }),
      })
      await pendingRefresh
      await jest.advanceTimersByTimeAsync(0)
      await Promise.resolve()

      // The stale failure must not consume the new budget or stop the new ticker.
      expect(onAutoRefreshError).not.toHaveBeenCalled()
      // @ts-expect-error inspect protected field in test
      expect(client.consecutiveAutoRefreshFailures).toBe(0)
      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshTicker).not.toBeNull()
    } finally {
      await client.dispose()
    }
  })

  it('restarts the ticker after a visible-tab recovery clears the failure cap', async () => {
    const storage = memoryLocalStorageAdapter({
      [STORAGE_KEY]: JSON.stringify(makeSession('visible-capped', 120)),
    })
    const onAutoRefreshError = jest.fn()
    const client = createClient(storage, jest.fn(), {
      autoRefreshToken: true,
      autoRefreshMaxFailures: 1,
      onAutoRefreshError,
    })

    let shouldFail = true
    // @ts-expect-error stub private method for deterministic test
    client._refreshAccessToken = jest.fn(async () => {
      if (shouldFail) {
        return {
          data: { session: null, user: null },
          error: Object.assign(new AuthError('Offline', 0), {
            name: 'AuthRetryableFetchError',
            __isAuthError: true,
          }),
        }
      }
      const recovered = makeSession('visible-recovered', 3600)
      return {
        data: { session: recovered, user: recovered.user },
        error: null,
      }
    })

    const globalObject = globalThis as unknown as { window?: unknown; document?: unknown }
    const originalWindow = globalObject.window
    const originalDocument = globalObject.document

    try {
      await client.initialize()
      // The first tick is outside the refresh margin; advance one tick so the
      // retryable failure is a fresh request (not a cooldown-cached result).
      await jest.advanceTimersByTimeAsync(AUTO_REFRESH_TICK_DURATION_MS)
      expect(onAutoRefreshError).toHaveBeenCalledTimes(1)
      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshTicker).toBeNull()

      // Let the failed refresh cooldown expire, then recover from the visible tab.
      shouldFail = false
      await jest.advanceTimersByTimeAsync(REFRESH_FAILURE_COOLDOWN_MS + 1)
      globalObject.window = { addEventListener: jest.fn(), removeEventListener: jest.fn() }
      globalObject.document = { visibilityState: 'visible' }

      // @ts-expect-error exercise the private visibility handler directly
      await client._onVisibilityChanged(false)

      // @ts-expect-error inspect protected field in test
      expect(client.consecutiveAutoRefreshFailures).toBe(0)
      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshTicker).not.toBeNull()
      const stored = JSON.parse((await storage.getItem(STORAGE_KEY)) as string)
      expect(stored.refresh_token).toBe('refresh-token-visible-recovered')
    } finally {
      if (originalWindow === undefined) {
        delete globalObject.window
      } else {
        globalObject.window = originalWindow
      }
      if (originalDocument === undefined) {
        delete globalObject.document
      } else {
        globalObject.document = originalDocument
      }
      await client.dispose()
    }
  })

  const flushAsync = async () => {
    await new Promise((resolve) => setImmediate(resolve))
  }

  it('stopAutoRefresh() prevents a late _saveSession() from restarting the ticker after the failure cap', async () => {
    const storage = memoryLocalStorageAdapter({
      [STORAGE_KEY]: JSON.stringify(makeSession('initial', 100)),
    })
    const mockFetch = jest.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    const client = createClient(storage, mockFetch, {
      autoRefreshToken: true,
      autoRefreshMaxFailures: 1,
    })

    try {
      await client.initialize()
      await client.startAutoRefresh()

      // First failed refresh cycle reaches the cap of 1: the ticker stops
      // and the cap-resume flag is set.
      await jest.advanceTimersByTimeAsync(AUTO_REFRESH_TICK_DURATION_MS)
      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshStoppedByFailureCap).toBe(true)
      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshTicker).toBeNull()

      // Explicit stop must clear the cap-resume flag and the failure budget.
      await client.stopAutoRefresh()
      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshStoppedByFailureCap).toBe(false)

      // A late _saveSession() (e.g. from a refresh that was pending when the
      // cap stopped the ticker) must not restart the ticker.
      // @ts-expect-error private method access
      await client._saveSession(makeSession('late', 3600))
      await flushAsync()

      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshTicker).toBeNull()
    } finally {
      await client.dispose()
    }
  })

  it('dispose() prevents a late _saveSession() from restarting the ticker after the failure cap', async () => {
    const storage = memoryLocalStorageAdapter({
      [STORAGE_KEY]: JSON.stringify(makeSession('initial', 100)),
    })
    const mockFetch = jest.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    const client = createClient(storage, mockFetch, {
      autoRefreshToken: true,
      autoRefreshMaxFailures: 1,
    })

    try {
      await client.initialize()
      await client.startAutoRefresh()

      // First failed refresh cycle reaches the cap of 1: the ticker stops
      // and the cap-resume flag is set.
      await jest.advanceTimersByTimeAsync(AUTO_REFRESH_TICK_DURATION_MS)
      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshStoppedByFailureCap).toBe(true)
      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshTicker).toBeNull()

      // Explicit dispose must clear the cap-resume flag and the failure budget.
      await client.dispose()
      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshStoppedByFailureCap).toBe(false)

      // A late _saveSession() (e.g. from a refresh that was pending when the
      // cap stopped the ticker) must not restart the ticker.
      // @ts-expect-error private method access
      await client._saveSession(makeSession('late', 3600))
      await flushAsync()

      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshTicker).toBeNull()
    } finally {
      await client.dispose()
    }
  })

  it('stopAutoRefresh() during in-flight visibility recovery prevents restarting the ticker', async () => {
    const storage = memoryLocalStorageAdapter({
      [STORAGE_KEY]: JSON.stringify(makeSession('stop-during-recovery', 3600)),
    })
    // No failure cap: explicit teardown must invalidate pending recovery starts.
    const client = createClient(storage, jest.fn(), {
      autoRefreshToken: true,
    })

    const globalObject = globalThis as unknown as { window?: unknown; document?: unknown }
    const originalWindow = globalObject.window
    const originalDocument = globalObject.document

    try {
      await client.initialize()

      let finishRecovery: () => void = () => {}
      let signalRecoveryStarted: () => void = () => {}
      const recoveryStarted = new Promise<void>((resolve) => {
        signalRecoveryStarted = resolve
      })
      // @ts-expect-error stub private method to keep recovery in flight
      client._recoverAndRefresh = jest.fn(
        () =>
          new Promise<void>((resolve) => {
            finishRecovery = resolve
            signalRecoveryStarted()
          })
      )

      globalObject.window = { addEventListener: jest.fn(), removeEventListener: jest.fn() }
      globalObject.document = { visibilityState: 'visible' }

      // @ts-expect-error exercise the private visibility handler directly
      const visibilityPromise = client._onVisibilityChanged(false)
      await recoveryStarted

      // Teardown while the visibility handler is suspended in recovery.
      await client.stopAutoRefresh()
      finishRecovery()
      await visibilityPromise

      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshTicker).toBeNull()
    } finally {
      if (originalWindow === undefined) {
        delete globalObject.window
      } else {
        globalObject.window = originalWindow
      }
      if (originalDocument === undefined) {
        delete globalObject.document
      } else {
        globalObject.document = originalDocument
      }
      await client.dispose()
    }
  })

  it('dispose() during in-flight visibility recovery prevents restarting the ticker', async () => {
    const storage = memoryLocalStorageAdapter({
      [STORAGE_KEY]: JSON.stringify(makeSession('dispose-during-recovery', 3600)),
    })
    // No failure cap: explicit teardown must invalidate pending recovery starts.
    const client = createClient(storage, jest.fn(), {
      autoRefreshToken: true,
    })

    const globalObject = globalThis as unknown as { window?: unknown; document?: unknown }
    const originalWindow = globalObject.window
    const originalDocument = globalObject.document

    try {
      await client.initialize()

      let finishRecovery: () => void = () => {}
      let signalRecoveryStarted: () => void = () => {}
      const recoveryStarted = new Promise<void>((resolve) => {
        signalRecoveryStarted = resolve
      })
      // @ts-expect-error stub private method to keep recovery in flight
      client._recoverAndRefresh = jest.fn(
        () =>
          new Promise<void>((resolve) => {
            finishRecovery = resolve
            signalRecoveryStarted()
          })
      )

      globalObject.window = { addEventListener: jest.fn(), removeEventListener: jest.fn() }
      globalObject.document = { visibilityState: 'visible' }

      // @ts-expect-error exercise the private visibility handler directly
      const visibilityPromise = client._onVisibilityChanged(false)
      await recoveryStarted

      // Teardown while the visibility handler is suspended in recovery.
      await client.dispose()
      finishRecovery()
      await visibilityPromise

      // @ts-expect-error inspect protected field in test
      expect(client.autoRefreshTicker).toBeNull()
    } finally {
      if (originalWindow === undefined) {
        delete globalObject.window
      } else {
        globalObject.window = originalWindow
      }
      if (originalDocument === undefined) {
        delete globalObject.document
      } else {
        globalObject.document = originalDocument
      }
      await client.dispose()
    }
  })
})
