import GoTrueClient from '../src/GoTrueClient'
import { AuthInvalidJwtError } from '../src/lib/errors'
import { memoryLocalStorageAdapter } from '../src/lib/local-storage'

const STORAGE_KEY = 'test-malformed-jwt'

const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const token = (header: unknown, payload: unknown) => `${b64url(header)}.${b64url(payload)}.c2ln`

const validHeader = { alg: 'ES256', kid: 'key-1', typ: 'JWT' }
const validPayload = { sub: 'test-user-id', exp: Math.floor(Date.now() / 1000) + 3600 }

const createStoredSession = (accessToken: string) => ({
  access_token: accessToken,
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

const setup = async (storedAccessToken?: string) => {
  const mockFetch = jest.fn()
  const storage = memoryLocalStorageAdapter(
    storedAccessToken
      ? { [STORAGE_KEY]: JSON.stringify(createStoredSession(storedAccessToken)) }
      : {}
  )
  const client = new GoTrueClient({
    url: 'http://localhost:9999',
    autoRefreshToken: false,
    persistSession: true,
    storage,
    storageKey: STORAGE_KEY,
    fetch: mockFetch,
  })
  await client.initialize()
  return { client, mockFetch }
}

const expectInvalidJwtError = (error: unknown) => {
  expect(error).toBeInstanceOf(AuthInvalidJwtError)
  expect((error as AuthInvalidJwtError).message).toBe('JWT header or payload is not a JSON object')
}

describe('JWTs whose header or payload is not a JSON object', () => {
  test('getClaims returns an error for a header that is null', async () => {
    const { client, mockFetch } = await setup()
    const { data, error } = await client.getClaims(token(null, validPayload))
    expect(data).toBeNull()
    expectInvalidJwtError(error)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  test('setSession returns an error for a payload that is null', async () => {
    const { client, mockFetch } = await setup()
    const { data, error } = await client.setSession({
      access_token: token(validHeader, null),
      refresh_token: 'test-refresh-token',
    })
    expect(data).toEqual({ session: null, user: null })
    expectInvalidJwtError(error)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  test('getAuthenticatorAssuranceLevel returns an error for a jwt whose payload is null', async () => {
    const { client, mockFetch } = await setup()
    const { data, error } = await client.mfa.getAuthenticatorAssuranceLevel(
      token(validHeader, null)
    )
    expect(data).toBeNull()
    expectInvalidJwtError(error)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  test('getAuthenticatorAssuranceLevel returns an error for a stored session whose payload is an array', async () => {
    const { client } = await setup(token(validHeader, []))
    const { data, error } = await client.mfa.getAuthenticatorAssuranceLevel()
    expect(data).toBeNull()
    expectInvalidJwtError(error)
  })
})
