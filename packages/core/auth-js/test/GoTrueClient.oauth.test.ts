import GoTrueClient from '../src/GoTrueClient'
import { AuthApiError, AuthSessionMissingError } from '../src/lib/errors'
import { memoryLocalStorageAdapter } from '../src/lib/local-storage'

const STORAGE_KEY = 'test-oauth-jwt'
const AUTH_URL = 'http://localhost:9999'

const createStoredSession = (accessToken = 'stored-access-token') => ({
  access_token: accessToken,
  refresh_token: 'stored-refresh-token',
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

const createClient = async (
  mockFetch: jest.Mock,
  {
    withSession = false,
    persistSession = false,
    throwOnError = false,
  }: { withSession?: boolean; persistSession?: boolean; throwOnError?: boolean } = {}
) => {
  const storage = memoryLocalStorageAdapter(
    withSession ? { [STORAGE_KEY]: JSON.stringify(createStoredSession()) } : {}
  )
  const client = new GoTrueClient({
    url: AUTH_URL,
    autoRefreshToken: false,
    persistSession,
    storage,
    storageKey: STORAGE_KEY,
    fetch: mockFetch,
    throwOnError,
  })
  await client.initialize()
  return client
}

const getAuthHeader = (mockFetch: jest.Mock, callIndex = 0): string | undefined => {
  const [, init] = mockFetch.mock.calls[callIndex]
  const headers = init?.headers
  if (headers instanceof Headers) {
    return headers.get('Authorization') ?? undefined
  }
  return headers?.Authorization ?? headers?.authorization
}

describe('GoTrueClient oauth server methods', () => {
  describe('listGrants', () => {
    test('uses explicit jwt without requiring a stored session', async () => {
      const grants = [
        {
          client: { id: 'client-1', name: 'Test App', uri: 'https://example.com', logo_uri: '' },
          scopes: ['openid', 'email'],
          granted_at: '2026-01-01T00:00:00Z',
        },
      ]
      const mockFetch = jest
        .fn()
        .mockResolvedValue(new Response(JSON.stringify(grants), { status: 200 }))
      const client = await createClient(mockFetch, { withSession: false, persistSession: false })

      const { data, error } = await client.oauth.listGrants({ jwt: 'explicit-jwt' })

      expect(error).toBeNull()
      expect(data).toEqual(grants)
      expect(mockFetch).toHaveBeenCalledTimes(1)
      expect(mockFetch.mock.calls[0][0]).toBe(`${AUTH_URL}/user/oauth/grants`)
      expect(mockFetch.mock.calls[0][1].method).toBe('GET')
      expect(getAuthHeader(mockFetch)).toBe('Bearer explicit-jwt')
    })

    test('prefers explicit jwt over a stored session access token', async () => {
      const mockFetch = jest
        .fn()
        .mockResolvedValue(new Response(JSON.stringify([]), { status: 200 }))
      const client = await createClient(mockFetch, { withSession: true, persistSession: true })

      const { data, error } = await client.oauth.listGrants({ jwt: 'caller-bearer-token' })

      expect(error).toBeNull()
      expect(data).toEqual([])
      expect(getAuthHeader(mockFetch)).toBe('Bearer caller-bearer-token')
    })

    test('uses stored session access token when jwt is omitted', async () => {
      const mockFetch = jest
        .fn()
        .mockResolvedValue(new Response(JSON.stringify([]), { status: 200 }))
      const client = await createClient(mockFetch, { withSession: true, persistSession: true })

      const { data, error } = await client.oauth.listGrants()

      expect(error).toBeNull()
      expect(data).toEqual([])
      expect(getAuthHeader(mockFetch)).toBe('Bearer stored-access-token')
    })

    test('returns AuthSessionMissingError when neither jwt nor stored session is present', async () => {
      const mockFetch = jest.fn()
      const client = await createClient(mockFetch, { withSession: false, persistSession: false })

      const { data, error } = await client.oauth.listGrants()

      expect(data).toBeNull()
      expect(error).toBeInstanceOf(AuthSessionMissingError)
      expect(mockFetch).not.toHaveBeenCalled()
    })

    test('returns AuthApiError on HTTP failure when explicit jwt is rejected', async () => {
      const mockFetch = jest
        .fn()
        .mockResolvedValue(new Response(JSON.stringify({ msg: 'invalid token' }), { status: 401 }))
      const client = await createClient(mockFetch, { withSession: false, persistSession: false })

      const { data, error } = await client.oauth.listGrants({ jwt: 'bad-jwt' })

      expect(data).toBeNull()
      expect(error).toBeInstanceOf(AuthApiError)
      expect(error?.status).toBe(401)
    })

    test('throws AuthApiError when throwOnError is true and explicit jwt fails', async () => {
      const mockFetch = jest
        .fn()
        .mockResolvedValue(new Response(JSON.stringify({ msg: 'invalid token' }), { status: 401 }))
      const client = await createClient(mockFetch, {
        withSession: false,
        persistSession: false,
        throwOnError: true,
      })

      await expect(client.oauth.listGrants({ jwt: 'bad-jwt' })).rejects.toBeInstanceOf(AuthApiError)
    })
  })

  describe('revokeGrant', () => {
    test('uses explicit jwt without requiring a stored session', async () => {
      const mockFetch = jest.fn().mockResolvedValue(new Response(null, { status: 204 }))
      const client = await createClient(mockFetch, { withSession: false, persistSession: false })

      const { data, error } = await client.oauth.revokeGrant({
        clientId: 'client-uuid-123',
        jwt: 'explicit-jwt',
      })

      expect(error).toBeNull()
      expect(data).toEqual({})
      expect(mockFetch).toHaveBeenCalledTimes(1)
      expect(mockFetch.mock.calls[0][0]).toBe(
        `${AUTH_URL}/user/oauth/grants?client_id=client-uuid-123`
      )
      expect(mockFetch.mock.calls[0][1].method).toBe('DELETE')
      expect(getAuthHeader(mockFetch)).toBe('Bearer explicit-jwt')
    })

    test('returns AuthSessionMissingError when neither jwt nor stored session is present', async () => {
      const mockFetch = jest.fn()
      const client = await createClient(mockFetch, { withSession: false, persistSession: false })

      const { data, error } = await client.oauth.revokeGrant({ clientId: 'client-uuid-123' })

      expect(data).toBeNull()
      expect(error).toBeInstanceOf(AuthSessionMissingError)
      expect(mockFetch).not.toHaveBeenCalled()
    })
  })

  describe('authorization consent methods with explicit jwt', () => {
    test('getAuthorizationDetails sends explicit jwt without a stored session', async () => {
      const details = {
        authorization_id: 'auth-123',
        redirect_uri: 'https://client.example/cb',
        client: { id: 'client-1', name: 'Test App', uri: 'https://client.example', logo_uri: '' },
        user: { id: 'user-1', email: 'user@example.com' },
        scope: 'openid',
      }
      const mockFetch = jest
        .fn()
        .mockResolvedValue(new Response(JSON.stringify(details), { status: 200 }))
      const client = await createClient(mockFetch, { withSession: false, persistSession: false })

      const { data, error } = await client.oauth.getAuthorizationDetails('auth-123', {
        jwt: 'explicit-jwt',
      })

      expect(error).toBeNull()
      expect(data).toEqual(details)
      expect(mockFetch.mock.calls[0][0]).toBe(`${AUTH_URL}/oauth/authorizations/auth-123`)
      expect(mockFetch.mock.calls[0][1].method).toBe('GET')
      expect(getAuthHeader(mockFetch)).toBe('Bearer explicit-jwt')
    })

    test('approveAuthorization sends explicit jwt without a stored session', async () => {
      const consentResponse = { redirect_url: 'https://client.example/cb?code=abc' }
      const mockFetch = jest
        .fn()
        .mockResolvedValue(new Response(JSON.stringify(consentResponse), { status: 200 }))
      const client = await createClient(mockFetch, { withSession: false, persistSession: false })

      const { data, error } = await client.oauth.approveAuthorization('auth-123', {
        skipBrowserRedirect: true,
        jwt: 'explicit-jwt',
      })

      expect(error).toBeNull()
      expect(data).toEqual(consentResponse)
      expect(mockFetch.mock.calls[0][0]).toBe(`${AUTH_URL}/oauth/authorizations/auth-123/consent`)
      expect(mockFetch.mock.calls[0][1].method).toBe('POST')
      expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ action: 'approve' })
      expect(getAuthHeader(mockFetch)).toBe('Bearer explicit-jwt')
    })

    test('denyAuthorization sends explicit jwt without a stored session', async () => {
      const consentResponse = { redirect_url: 'https://client.example/cb?error=access_denied' }
      const mockFetch = jest
        .fn()
        .mockResolvedValue(new Response(JSON.stringify(consentResponse), { status: 200 }))
      const client = await createClient(mockFetch, { withSession: false, persistSession: false })

      const { data, error } = await client.oauth.denyAuthorization('auth-123', {
        skipBrowserRedirect: true,
        jwt: 'explicit-jwt',
      })

      expect(error).toBeNull()
      expect(data).toEqual(consentResponse)
      expect(mockFetch.mock.calls[0][0]).toBe(`${AUTH_URL}/oauth/authorizations/auth-123/consent`)
      expect(mockFetch.mock.calls[0][1].method).toBe('POST')
      expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ action: 'deny' })
      expect(getAuthHeader(mockFetch)).toBe('Bearer explicit-jwt')
    })
  })
})
