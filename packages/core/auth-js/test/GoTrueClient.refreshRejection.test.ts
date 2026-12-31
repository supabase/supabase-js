import GoTrueClient from '../src/GoTrueClient'
import { memoryLocalStorageAdapter } from '../src/lib/local-storage'
import type { SupportedStorage } from '../src/lib/types'

const makeSession = (suffix: string) => ({
  access_token: `test-access-token-${suffix}`,
  refresh_token: `test-refresh-token-${suffix}`,
  token_type: 'bearer',
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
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

describe('single-caller refresh failure', () => {
  let consoleErrorSpy: jest.SpyInstance

  beforeEach(() => {
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    consoleErrorSpy.mockRestore()
  })

  it('rejects the caller without producing an unhandled rejection', async () => {
    const storageKey = 'test-refresh-rejection'
    const storage = memoryLocalStorageAdapter({
      [storageKey]: JSON.stringify(makeSession('stored')),
    })
    const mockFetch = jest.fn().mockResolvedValue(
      new Response(JSON.stringify(makeSession('refreshed')), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    )

    const client = new GoTrueClient({
      url: 'http://localhost:9999',
      autoRefreshToken: false,
      persistSession: true,
      storage,
      storageKey,
      fetch: mockFetch,
    })

    // A subscriber throwing on TOKEN_REFRESHED escapes `_callRefreshToken` as
    // a non-AuthError: the caller must receive it, and the refresh dedupe
    // deferred (which has no concurrent subscriber here) must not leak it as
    // an unhandled rejection.
    const {
      data: { subscription },
    } = client.onAuthStateChange((event) => {
      if (event === 'TOKEN_REFRESHED') {
        throw new Error('subscriber boom')
      }
    })

    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)

    try {
      await expect(client.refreshSession()).rejects.toThrow('subscriber boom')

      // Unhandled rejections are reported on later ticks — drain a few so a
      // leak would have fired the listener before we assert.
      await new Promise((resolve) => setImmediate(resolve))
      await new Promise((resolve) => setImmediate(resolve))
    } finally {
      process.removeListener('unhandledRejection', onUnhandled)
      subscription.unsubscribe()
      await client.dispose()
    }

    expect(unhandled).toEqual([])
  })
})

describe('concurrent refresh when removing the dead session fails', () => {
  const storageKey = 'test-concurrent-refresh-rejection'
  let consoleErrorSpy: jest.SpyInstance

  beforeEach(() => {
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    consoleErrorSpy.mockRestore()
  })

  const setup = () => {
    const storage = memoryLocalStorageAdapter()
    const mockFetch = jest.fn(async () => {
      // Leave time for the second caller to join the refresh.
      await new Promise((resolve) => setTimeout(resolve, 20))
      return new Response(
        JSON.stringify({ code: 'refresh_token_not_found', message: 'Refresh Token Not Found' }),
        { status: 400, headers: { 'content-type': 'application/json' } }
      )
    })
    const client = new GoTrueClient({
      url: 'http://localhost:9999',
      autoRefreshToken: false,
      persistSession: true,
      storage,
      storageKey,
      fetch: mockFetch,
    })
    return { client, storage, mockFetch }
  }

  const getSessionTwice = async (client: GoTrueClient, storage: SupportedStorage) => {
    const expired = { ...makeSession('expired'), expires_at: Math.floor(Date.now() / 1000) - 60 }
    storage.setItem(storageKey, JSON.stringify(expired))

    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve('timed out'), 1000)
    })
    try {
      return await Promise.all(
        [client.getSession(), client.getSession()].map((caller) =>
          Promise.race([
            caller.then(
              () => 'resolved',
              (error) => error.message
            ),
            timeout,
          ])
        )
      )
    } finally {
      clearTimeout(timer)
    }
  }

  it('rejects every caller when a SIGNED_OUT subscriber throws', async () => {
    const { client, storage, mockFetch } = setup()
    await new Promise<void>((ready) => {
      client.onAuthStateChange((event) => {
        if (event === 'INITIAL_SESSION') ready()
        if (event === 'SIGNED_OUT') throw new Error('subscriber boom')
      })
    })

    expect(await getSessionTwice(client, storage)).toEqual(['subscriber boom', 'subscriber boom'])
    expect(mockFetch).toHaveBeenCalledTimes(1)
    await client.dispose()
  })

  it('rejects every caller when storage throws', async () => {
    const { client, storage, mockFetch } = setup()
    await client.initialize()
    storage.removeItem = () => {
      throw new Error('storage boom')
    }

    expect(await getSessionTwice(client, storage)).toEqual(['storage boom', 'storage boom'])
    expect(mockFetch).toHaveBeenCalledTimes(1)
    await client.dispose()
  })
})
