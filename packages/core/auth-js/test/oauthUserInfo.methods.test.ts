import { GoTrueClient } from '../src/index'
import { AuthApiError, AuthSessionMissingError } from '../src/lib/errors'
import { memoryLocalStorageAdapter } from '../src/lib/local-storage'
import type { OAuthUserInfo, Session } from '../src/lib/types'

// Fetch is always mocked in this file, so the URL is never resolved.
const TEST_URL = 'http://localhost:9999'
const USERINFO_URL = `${TEST_URL}/oauth/userinfo`
const TEST_HEADERS = { apikey: 'test-publishable-key' }
const STORED_ACCESS_TOKEN = 'test-access-token'
const OAUTH_CLIENT_ACCESS_TOKEN = 'oauth-client-access-token'
const STORAGE_KEY = 'oauth-userinfo-methods-test'

const USER_INFO: OAuthUserInfo = {
  sub: '11111111-2222-3333-4444-555555555555',
  email: 'oauth-user@example.com',
  email_verified: true,
  name: 'OAuth User',
  updated_at: 1767225600,
  user_metadata: { name: 'OAuth User' },
}

const mockSession = (): Session =>
  ({
    access_token: STORED_ACCESS_TOKEN,
    refresh_token: 'test-refresh-token',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: {
      id: USER_INFO.sub,
      aud: 'authenticated',
      role: 'authenticated',
      app_metadata: {},
      user_metadata: {},
      created_at: '2026-01-01T00:00:00.000Z',
    },
  }) as Session

const jsonResponse = (body: unknown, status = 200) => ({
  ok: status < 400,
  status,
  headers: new Headers({ 'x-supabase-api-version': '2024-01-01' }),
  json: () => Promise.resolve(body),
})

const createClient = async ({
  withSession = true,
  throwOnError = false,
}: { withSession?: boolean; throwOnError?: boolean } = {}) => {
  const mockFetch = jest.fn()
  const storage = memoryLocalStorageAdapter()
  if (withSession) {
    await storage.setItem(STORAGE_KEY, JSON.stringify(mockSession()))
  }
  const client = new GoTrueClient({
    url: TEST_URL,
    headers: TEST_HEADERS,
    storageKey: STORAGE_KEY,
    storage,
    autoRefreshToken: false,
    persistSession: true,
    fetch: mockFetch as unknown as typeof fetch,
    throwOnError,
  })
  await client.initialize()
  return { client, mockFetch, storage }
}

const lastRequest = (mockFetch: jest.Mock) => {
  const [url, params] = mockFetch.mock.calls[mockFetch.mock.calls.length - 1]
  return { url, params }
}

describe('oauth.getUserInfo', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  test('is a bound method that can be destructured', async () => {
    const { client, mockFetch } = await createClient()
    const { getUserInfo } = client.oauth
    mockFetch.mockResolvedValueOnce(jsonResponse(USER_INFO))

    const { data, error } = await getUserInfo(OAUTH_CLIENT_ACCESS_TOKEN)

    expect(error).toBeNull()
    expect(data).toEqual(USER_INFO)
  })

  test('issues GET /oauth/userinfo with the given access token', async () => {
    const { client, mockFetch } = await createClient()
    mockFetch.mockResolvedValueOnce(jsonResponse(USER_INFO))

    const { data, error } = await client.oauth.getUserInfo(OAUTH_CLIENT_ACCESS_TOKEN)

    expect(error).toBeNull()
    expect(data).toEqual(USER_INFO)
    expect(mockFetch).toHaveBeenCalledTimes(1)
    const { url, params } = lastRequest(mockFetch)
    expect(url).toBe(USERINFO_URL)
    expect(params.method).toBe('GET')
    expect(params.headers.Authorization).toBe(`Bearer ${OAUTH_CLIENT_ACCESS_TOKEN}`)
    expect(params.headers.apikey).toBe(TEST_HEADERS.apikey)
    expect(params.body).toBeUndefined()
  })

  test('uses the current session when no access token is given', async () => {
    const { client, mockFetch } = await createClient()
    mockFetch.mockResolvedValueOnce(jsonResponse({ sub: USER_INFO.sub }))

    const { data, error } = await client.oauth.getUserInfo()

    expect(error).toBeNull()
    expect(data).toEqual({ sub: USER_INFO.sub })
    const { url, params } = lastRequest(mockFetch)
    expect(url).toBe(USERINFO_URL)
    expect(params.headers.Authorization).toBe(`Bearer ${STORED_ACCESS_TOKEN}`)
  })

  test('waits for initialization before reading the session', async () => {
    const { client, mockFetch } = await createClient()
    let finishInitialization: () => void = () => {}
    const internals = client as unknown as { initializePromise: Promise<unknown> }
    internals.initializePromise = new Promise((resolve) => {
      finishInitialization = () => resolve({ error: null })
    })
    mockFetch.mockResolvedValueOnce(jsonResponse({ sub: USER_INFO.sub }))

    const pending = client.oauth.getUserInfo()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mockFetch).not.toHaveBeenCalled()

    finishInitialization()
    const { data, error } = await pending

    expect(error).toBeNull()
    expect(data).toEqual({ sub: USER_INFO.sub })
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  test('does not wait for initialization when an access token is given', async () => {
    const { client, mockFetch } = await createClient()
    const internals = client as unknown as { initializePromise: Promise<unknown> }
    internals.initializePromise = new Promise(() => {})
    mockFetch.mockResolvedValueOnce(jsonResponse(USER_INFO))

    const { data, error } = await client.oauth.getUserInfo(OAUTH_CLIENT_ACCESS_TOKEN)

    expect(error).toBeNull()
    expect(data).toEqual(USER_INFO)
  })

  test('returns AuthSessionMissingError without a token or a session', async () => {
    const { client, mockFetch } = await createClient({ withSession: false })

    const { data, error } = await client.oauth.getUserInfo()

    expect(data).toBeNull()
    expect(error).toBeInstanceOf(AuthSessionMissingError)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  test('returns the API error and keeps the current session', async () => {
    const { client, mockFetch, storage } = await createClient()
    mockFetch.mockResolvedValueOnce(
      jsonResponse(
        {
          code: 403,
          error_code: 'bad_jwt',
          msg: 'invalid JWT: unable to parse or verify signature',
        },
        403
      )
    )

    const { data, error } = await client.oauth.getUserInfo(OAUTH_CLIENT_ACCESS_TOKEN)

    expect(data).toBeNull()
    expect(error).toBeInstanceOf(AuthApiError)
    expect(error?.status).toBe(403)
    expect(error?.code).toBe('bad_jwt')
    expect(await storage.getItem(STORAGE_KEY)).not.toBeNull()
  })

  test('returns feature_disabled when the OAuth server is off', async () => {
    const { client, mockFetch } = await createClient()
    mockFetch.mockResolvedValueOnce(
      jsonResponse(
        { code: 404, error_code: 'feature_disabled', msg: 'OAuth server is disabled' },
        404
      )
    )

    const { data, error } = await client.oauth.getUserInfo(OAUTH_CLIENT_ACCESS_TOKEN)

    expect(data).toBeNull()
    expect(error?.code).toBe('feature_disabled')
  })

  test('throws the error when throwOnError is set', async () => {
    const { client, mockFetch } = await createClient({ throwOnError: true })
    mockFetch.mockResolvedValueOnce(
      jsonResponse(
        {
          code: 403,
          error_code: 'bad_jwt',
          msg: 'invalid JWT: unable to parse or verify signature',
        },
        403
      )
    )

    await expect(client.oauth.getUserInfo(OAUTH_CLIENT_ACCESS_TOKEN)).rejects.toBeInstanceOf(
      AuthApiError
    )
  })
})
