import GoTrueClient from '../src/GoTrueClient'
import { memoryLocalStorageAdapter } from '../src/lib/local-storage'
import { AuthRetryableFetchError } from '../src/lib/errors'
import { _request, isAbortedFetchError } from '../src/lib/fetch'

const STORAGE_KEY = 'test-refresh-abort'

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

const abortError = () => new DOMException('This operation was aborted', 'AbortError')
const abortErrCode = () => Object.assign(new Error('The user aborted a request.'), { code: 'ABORT_ERR' })
const timeoutError = () =>
  new DOMException('The operation was aborted due to timeout', 'TimeoutError')
const networkError = () => new TypeError('fetch failed')

const refreshed = () =>
  new Response(JSON.stringify(createSession(3600, 'rotated-refresh-token')), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })

function setup(expiresIn: number, fetch: jest.Mock) {
  const storage = memoryLocalStorageAdapter({
    [STORAGE_KEY]: JSON.stringify(createSession(expiresIn)),
  })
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
  return { client, storage }
}

describe('_request() with an aborted fetch', () => {
  test('reports an AbortError as an AuthRetryableFetchError marked as aborted', async () => {
    const fetch = jest.fn().mockRejectedValue(abortError())

    const error = await _request(fetch, 'GET', 'http://localhost:9999/user').catch((e) => e)

    expect(error).toBeInstanceOf(AuthRetryableFetchError)
    expect(error.status).toBe(0)
    expect(error.message).toBe('This operation was aborted')
    expect(isAbortedFetchError(error)).toBe(true)
  })

  test('recognizes an error with the code ABORT_ERR', async () => {
    const fetch = jest.fn().mockRejectedValue(abortErrCode())

    const error = await _request(fetch, 'GET', 'http://localhost:9999/user').catch((e) => e)

    expect(error).toBeInstanceOf(AuthRetryableFetchError)
    expect(isAbortedFetchError(error)).toBe(true)
  })

  test('recognizes an abort while the response body is read', async () => {
    const fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: () => Promise.reject(abortError()),
    })

    const error = await _request(fetch, 'GET', 'http://localhost:9999/user').catch((e) => e)

    expect(error).toBeInstanceOf(AuthRetryableFetchError)
    expect(isAbortedFetchError(error)).toBe(true)
  })

  test.each([
    ['a network failure', networkError],
    ['a TimeoutError', timeoutError],
    ['a plain Error', () => new Error('boom')],
  ])('does not mark %s as aborted', async (_name, make) => {
    const fetch = jest.fn().mockRejectedValue(make())

    const error = await _request(fetch, 'GET', 'http://localhost:9999/user').catch((e) => e)

    expect(error).toBeInstanceOf(AuthRetryableFetchError)
    expect(isAbortedFetchError(error)).toBe(false)
  })

  test('isAbortedFetchError is false for other values', () => {
    expect(isAbortedFetchError(new AuthRetryableFetchError('down', 503))).toBe(false)
    expect(isAbortedFetchError(abortError())).toBe(false)
    expect(isAbortedFetchError(null)).toBe(false)
    expect(isAbortedFetchError('AbortError')).toBe(false)
  })
})

describe('token refresh when fetch is aborted', () => {
  test.each([
    ['an AbortError', abortError],
    ['an error with the code ABORT_ERR', abortErrCode],
  ])('does not retry after %s, and keeps the session', async (_name, make) => {
    const fetch = jest.fn().mockImplementation(async () => {
      throw make()
    })
    // the access token has expired, so a non-retryable failure would remove the session
    const { client, storage } = setup(-60, fetch)

    const { data, error } = await client.getSession()

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(data.session).toBeNull()
    expect(error?.name).toBe('AuthRetryableFetchError')
    // still the retryable error type: the stored session is kept for a later attempt
    expect(JSON.parse((await storage.getItem(STORAGE_KEY)) as string).refresh_token).toBe(
      'stored-refresh-token'
    )
  })

  test('returns the stored session when the access token is still valid', async () => {
    const fetch = jest.fn().mockImplementation(async () => {
      throw abortError()
    })
    // inside the refresh margin, not expired yet
    const { client } = setup(30, fetch)

    const { data, error } = await client.getSession()

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(error).toBeNull()
    expect(data.session?.refresh_token).toBe('stored-refresh-token')
  })

  test('refreshSession() returns the error after one attempt', async () => {
    const fetch = jest.fn().mockImplementation(async () => {
      throw abortError()
    })
    const { client } = setup(3600, fetch)

    const { data, error } = await client.refreshSession()

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(data.session).toBeNull()
    expect(error?.name).toBe('AuthRetryableFetchError')
  })

  test('stops retrying when a later attempt is aborted', async () => {
    const fetch = jest
      .fn()
      .mockRejectedValueOnce(networkError())
      .mockRejectedValueOnce(abortError())
      .mockResolvedValue(refreshed())
    const { client } = setup(-60, fetch)

    const { error } = await client.getSession()

    expect(fetch).toHaveBeenCalledTimes(2)
    expect(error?.name).toBe('AuthRetryableFetchError')
  })

  test.each([
    ['a network failure', networkError],
    ['a TimeoutError', timeoutError],
    ['a plain Error', () => new Error('boom')],
  ])('still retries after %s', async (_name, make) => {
    const fetch = jest
      .fn()
      .mockRejectedValueOnce(make())
      .mockRejectedValueOnce(make())
      .mockImplementation(async () => refreshed())
    const { client } = setup(-60, fetch)

    const { data, error } = await client.getSession()

    expect(fetch).toHaveBeenCalledTimes(3)
    expect(error).toBeNull()
    expect(data.session?.refresh_token).toBe('rotated-refresh-token')
  })
})
