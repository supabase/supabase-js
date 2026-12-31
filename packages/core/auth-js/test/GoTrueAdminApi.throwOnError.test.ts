import GoTrueAdminApi from '../src/GoTrueAdminApi'
import GoTrueClient from '../src/GoTrueClient'
import { AuthApiError, AuthError } from '../src/lib/errors'

const VALID_UUID = '11111111-1111-4111-8111-111111111111'
const SECOND_UUID = '22222222-2222-4222-8222-222222222222'
const AUTH_URL = 'http://localhost:9999'

function createErrorFetch(status = 404, message = 'Resource not found') {
  return jest.fn(async () => {
    return new Response(JSON.stringify({ message, code: 'not_found' }), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })
  })
}

function createOkFetch(body: unknown) {
  return jest.fn(async () => {
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  })
}

describe('GoTrueAdminApi throwOnError option', () => {
  test('propagates throwOnError from GoTrueClient to auth.admin', () => {
    const clientWithThrow = new GoTrueClient({
      url: AUTH_URL,
      autoRefreshToken: false,
      persistSession: false,
      throwOnError: true,
    })
    const clientDefault = new GoTrueClient({
      url: AUTH_URL,
      autoRefreshToken: false,
      persistSession: false,
    })

    expect(clientWithThrow.admin.isThrowOnErrorEnabled()).toBe(true)
    expect(clientDefault.admin.isThrowOnErrorEnabled()).toBe(false)
  })

  test.each([
    ['signOut', (admin: GoTrueAdminApi) => admin.signOut('fake-jwt')],
    ['inviteUserByEmail', (admin: GoTrueAdminApi) => admin.inviteUserByEmail('a@example.com')],
    [
      'generateLink',
      (admin: GoTrueAdminApi) => admin.generateLink({ type: 'magiclink', email: 'a@example.com' }),
    ],
    ['createUser', (admin: GoTrueAdminApi) => admin.createUser({ email: 'a@example.com' })],
    ['listUsers', (admin: GoTrueAdminApi) => admin.listUsers()],
    ['getUserById', (admin: GoTrueAdminApi) => admin.getUserById(VALID_UUID)],
    [
      'updateUserById',
      (admin: GoTrueAdminApi) => admin.updateUserById(VALID_UUID, { email: 'b@example.com' }),
    ],
    ['deleteUser', (admin: GoTrueAdminApi) => admin.deleteUser(VALID_UUID)],
    ['mfa.listFactors', (admin: GoTrueAdminApi) => admin.mfa.listFactors({ userId: VALID_UUID })],
    [
      'mfa.deleteFactor',
      (admin: GoTrueAdminApi) => admin.mfa.deleteFactor({ userId: VALID_UUID, id: SECOND_UUID }),
    ],
    ['oauth.listClients', (admin: GoTrueAdminApi) => admin.oauth.listClients()],
    ['oauth.getClient', (admin: GoTrueAdminApi) => admin.oauth.getClient(VALID_UUID)],
    [
      'oauth.createClient',
      (admin: GoTrueAdminApi) =>
        admin.oauth.createClient({
          client_name: 'Test',
          redirect_uris: ['https://example.com/cb'],
        }),
    ],
    [
      'oauth.updateClient',
      (admin: GoTrueAdminApi) => admin.oauth.updateClient(VALID_UUID, { client_name: 'Updated' }),
    ],
    ['oauth.deleteClient', (admin: GoTrueAdminApi) => admin.oauth.deleteClient(VALID_UUID)],
    [
      'oauth.regenerateClientSecret',
      (admin: GoTrueAdminApi) => admin.oauth.regenerateClientSecret(VALID_UUID),
    ],
    [
      'customProviders.listProviders',
      (admin: GoTrueAdminApi) => admin.customProviders.listProviders(),
    ],
    [
      'customProviders.getProvider',
      (admin: GoTrueAdminApi) => admin.customProviders.getProvider('custom:okta'),
    ],
    [
      'customProviders.createProvider',
      (admin: GoTrueAdminApi) =>
        admin.customProviders.createProvider({
          provider_type: 'oidc',
          identifier: 'custom:okta',
          name: 'Okta',
          client_id: 'cid',
          client_secret: 'csec',
          issuer: 'https://okta.example.com',
        }),
    ],
    [
      'customProviders.updateProvider',
      (admin: GoTrueAdminApi) =>
        admin.customProviders.updateProvider('custom:okta', { name: 'Okta 2' }),
    ],
    [
      'customProviders.deleteProvider',
      (admin: GoTrueAdminApi) => admin.customProviders.deleteProvider('custom:okta'),
    ],
    [
      'passkey.listPasskeys',
      (admin: GoTrueAdminApi) => admin.passkey.listPasskeys({ userId: VALID_UUID }),
    ],
    [
      'passkey.deletePasskey',
      (admin: GoTrueAdminApi) =>
        admin.passkey.deletePasskey({ userId: VALID_UUID, passkeyId: SECOND_UUID }),
    ],
  ])('auth.admin.%s throws AuthApiError when throwOnError is true', async (_name, invoke) => {
    const client = new GoTrueClient({
      url: AUTH_URL,
      autoRefreshToken: false,
      persistSession: false,
      throwOnError: true,
      fetch: createErrorFetch(404, 'Not found'),
    })

    await expect(invoke(client.admin)).rejects.toBeInstanceOf(AuthApiError)
  })

  test('standalone GoTrueAdminApi throws when throwOnError is true and returns error by default', async () => {
    const throwingAdmin = new GoTrueAdminApi({
      url: AUTH_URL,
      fetch: createErrorFetch(404, 'User not found'),
      throwOnError: true,
    })
    const defaultAdmin = new GoTrueAdminApi({
      url: AUTH_URL,
      fetch: createErrorFetch(404, 'User not found'),
    })

    await expect(throwingAdmin.getUserById(VALID_UUID)).rejects.toBeInstanceOf(AuthApiError)

    const result = await defaultAdmin.getUserById(VALID_UUID)
    expect(result.data.user).toBeNull()
    expect(result.error).toBeInstanceOf(AuthApiError)
  })

  test('resolves normally on success when throwOnError is true', async () => {
    const mockUser = {
      id: VALID_UUID,
      aud: 'authenticated',
      email: 'ok@example.com',
      created_at: '2026-01-01T00:00:00Z',
      app_metadata: {},
      user_metadata: {},
    }
    const admin = new GoTrueAdminApi({
      url: AUTH_URL,
      fetch: createOkFetch(mockUser),
      throwOnError: true,
    })

    const { data, error } = await admin.getUserById(VALID_UUID)
    expect(error).toBeNull()
    expect(data.user?.id).toBe(VALID_UUID)
  })

  test.each([401, 403, 404])(
    'root client.signOut() still clears session and succeeds on HTTP %i when throwOnError is true',
    async (status) => {
      const storageMap = new Map<string, string>()
      const mockStorage = {
        getItem: (key: string) => storageMap.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storageMap.set(key, value)
        },
        removeItem: (key: string) => {
          storageMap.delete(key)
        },
      }
      const mockUser = {
        id: VALID_UUID,
        aud: 'authenticated',
        email: 'ok@example.com',
        created_at: '2026-01-01T00:00:00Z',
        app_metadata: {},
        user_metadata: {},
      }
      const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString()
        if (url.includes('/logout')) {
          return new Response(JSON.stringify({ message: 'Session not found' }), {
            status,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response(JSON.stringify(mockUser), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      })

      const client = new GoTrueClient({
        url: AUTH_URL,
        autoRefreshToken: false,
        persistSession: true,
        storage: mockStorage,
        throwOnError: true,
        fetch: fetchMock,
      })

      const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
      const payload = Buffer.from(
        JSON.stringify({ sub: VALID_UUID, exp: Math.floor(Date.now() / 1000) + 3600 })
      ).toString('base64url')
      const fakeJwt = `${header}.${payload}.sig`

      await client.setSession({ access_token: fakeJwt, refresh_token: 'refresh-tok' })

      const events: string[] = []
      client.onAuthStateChange((event) => events.push(event))

      const result = await client.signOut()
      expect(result.error).toBeNull()
      expect(events).toContain('SIGNED_OUT')

      const after = await client.getSession()
      expect(after.data.session).toBeNull()
    }
  )

  test('root client.signOut() still throws on 500 errors when throwOnError is true', async () => {
    const storageMap = new Map<string, string>()
    const mockStorage = {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storageMap.set(key, value)
      },
      removeItem: (key: string) => {
        storageMap.delete(key)
      },
    }
    const mockUser = {
      id: VALID_UUID,
      aud: 'authenticated',
      email: 'ok@example.com',
      created_at: '2026-01-01T00:00:00Z',
      app_metadata: {},
      user_metadata: {},
    }
    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/logout')) {
        return new Response(JSON.stringify({ message: 'Internal error' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify(mockUser), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    const client = new GoTrueClient({
      url: AUTH_URL,
      autoRefreshToken: false,
      persistSession: true,
      storage: mockStorage,
      throwOnError: true,
      fetch: fetchMock,
    })

    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
    const payload = Buffer.from(
      JSON.stringify({ sub: VALID_UUID, exp: Math.floor(Date.now() / 1000) + 3600 })
    ).toString('base64url')
    const fakeJwt = `${header}.${payload}.sig`

    await client.setSession({ access_token: fakeJwt, refresh_token: 'refresh-tok' })

    await expect(client.signOut()).rejects.toBeInstanceOf(AuthError)
  })
})
