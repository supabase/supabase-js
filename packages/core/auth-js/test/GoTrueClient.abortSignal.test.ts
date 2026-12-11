import GoTrueClient from '../src/GoTrueClient'
import { isAuthAbortedError } from '../src/lib/errors'
import { memoryLocalStorageAdapter } from '../src/lib/local-storage'

const STORAGE_KEY = 'test-abort-signal'

const createStoredSession = () => ({
  access_token: 'test-access-token',
  refresh_token: 'test-refresh-token',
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

const setup = async (
  mockFetch: jest.Mock,
  { flowType = 'implicit' }: { flowType?: 'implicit' | 'pkce' } = {}
) => {
  const storage = memoryLocalStorageAdapter({
    [STORAGE_KEY]: JSON.stringify(createStoredSession()),
  })
  const client = new GoTrueClient({
    url: 'http://localhost:9999',
    autoRefreshToken: false,
    persistSession: true,
    storage,
    storageKey: STORAGE_KEY,
    fetch: mockFetch,
    flowType,
  })
  await client.initialize()
  return { client, storage }
}

// A fetch that never answers on its own and rejects when its signal aborts,
// the way the platform fetch does.
const hangingFetch = () =>
  jest.fn().mockImplementation(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init.signal
        if (!signal) return
        if (signal.aborted) {
          reject(signal.reason)
          return
        }
        signal.addEventListener('abort', () => reject(signal.reason))
      })
  )

describe('GoTrueClient AbortSignal', () => {
  test('getUser(jwt) passes the signal and returns AuthAbortedError on abort', async () => {
    const mockFetch = hangingFetch()
    const { client } = await setup(mockFetch)
    const controller = new AbortController()

    const pending = client.getUser('some-jwt', { signal: controller.signal })
    await new Promise((resolve) => setTimeout(resolve, 0))
    controller.abort()
    const { data, error } = await pending

    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(mockFetch.mock.calls[0][1].signal).toBe(controller.signal)
    expect(isAuthAbortedError(error)).toBe(true)
    expect(data.user).toBeNull()
  })

  test('getUser() without a jwt keeps the stored session when aborted', async () => {
    const mockFetch = hangingFetch()
    const { client, storage } = await setup(mockFetch)

    const { error } = await client.getUser(undefined, { signal: AbortSignal.abort() })

    expect(isAuthAbortedError(error)).toBe(true)
    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(await storage.getItem(STORAGE_KEY)).not.toBeNull()
  })

  test.each([
    [
      'signInWithPassword',
      (client: GoTrueClient, signal: AbortSignal) =>
        client.signInWithPassword({ email: 'a@example.com', password: 'x', options: { signal } }),
    ],
    [
      'signUp',
      (client: GoTrueClient, signal: AbortSignal) =>
        client.signUp({ email: 'a@example.com', password: 'x', options: { signal } }),
    ],
    [
      'signInWithOtp',
      (client: GoTrueClient, signal: AbortSignal) =>
        client.signInWithOtp({ email: 'a@example.com', options: { signal } }),
    ],
    [
      'verifyOtp',
      (client: GoTrueClient, signal: AbortSignal) =>
        client.verifyOtp({
          email: 'a@example.com',
          token: '123456',
          type: 'email',
          options: { signal },
        }),
    ],
    [
      'verifyOtp with token_hash',
      (client: GoTrueClient, signal: AbortSignal) =>
        client.verifyOtp({ token_hash: 'hash', type: 'email', options: { signal } }),
    ],
    [
      'resend',
      (client: GoTrueClient, signal: AbortSignal) =>
        client.resend({ email: 'a@example.com', type: 'signup', options: { signal } }),
    ],
    [
      'resetPasswordForEmail',
      (client: GoTrueClient, signal: AbortSignal) =>
        client.resetPasswordForEmail('a@example.com', { signal }),
    ],
    [
      'exchangeCodeForSession',
      (client: GoTrueClient, signal: AbortSignal) =>
        client.exchangeCodeForSession('code', { signal }),
    ],
  ])('%s passes the signal to fetch and returns AuthAbortedError', async (_name, call) => {
    const mockFetch = hangingFetch()
    const { client } = await setup(mockFetch)
    const signal = AbortSignal.abort()

    const { error } = await call(client, signal)

    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(mockFetch.mock.calls[0][1].signal).toBe(signal)
    expect(isAuthAbortedError(error)).toBe(true)
  })

  test('exchangeCodeForSession keeps the PKCE verifier when aborted', async () => {
    const mockFetch = hangingFetch()
    const { client, storage } = await setup(mockFetch, { flowType: 'pkce' })
    const verifierKey = `${STORAGE_KEY}-code-verifier`
    await storage.setItem(verifierKey, JSON.stringify('stored-verifier'))

    const { error } = await client.exchangeCodeForSession('code', {
      signal: AbortSignal.abort(),
    })

    expect(isAuthAbortedError(error)).toBe(true)
    expect(await storage.getItem(verifierKey)).toBe(JSON.stringify('stored-verifier'))
  })

  test('exchangeCodeForSession removes the PKCE verifier after a server error', async () => {
    const mockFetch = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ error_code: 'bad_code', msg: 'invalid' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })
    )
    const { client, storage } = await setup(mockFetch, { flowType: 'pkce' })
    const verifierKey = `${STORAGE_KEY}-code-verifier`
    await storage.setItem(verifierKey, JSON.stringify('stored-verifier'))

    const { error } = await client.exchangeCodeForSession('code')

    expect(error).not.toBeNull()
    expect(await storage.getItem(verifierKey)).toBeNull()
  })

  test('verifyOtp does not send the signal in the request body', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ user: null }), { status: 200 }))
    const { client } = await setup(mockFetch)

    await client.verifyOtp({
      email: 'a@example.com',
      token: '123456',
      type: 'email',
      options: { redirectTo: 'http://localhost/cb', signal: new AbortController().signal },
    })

    const body = JSON.parse(mockFetch.mock.calls[0][1].body)
    expect(body.options).toEqual({ redirectTo: 'http://localhost/cb' })
    expect(mockFetch.mock.calls[0][0]).toContain(
      `redirect_to=${encodeURIComponent('http://localhost/cb')}`
    )
  })
})
