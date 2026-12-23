import GoTrueClient from '../src/GoTrueClient'
import { AuthInvalidJwtError } from '../src/lib/errors'
import { memoryLocalStorageAdapter } from '../src/lib/local-storage'

const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')

/** An unsigned JWT whose `exp` matches the session, enough for `decodeJWT` and `validateExp`. */
const makeAccessToken = (exp: number, sub: string) =>
  `${base64url({ alg: 'HS256', typ: 'JWT' })}.${base64url({
    sub,
    role: 'authenticated',
    exp,
  })}.${Buffer.from('signature').toString('base64url')}`

const makeSession = (suffix: string, expiresInSeconds: number, userId = 'test-user-id') => {
  const expiresAt = Math.floor(Date.now() / 1000) + expiresInSeconds
  return {
    access_token: makeAccessToken(expiresAt, userId),
    refresh_token: `test-refresh-token-${suffix}`,
    token_type: 'bearer',
    expires_in: expiresInSeconds,
    expires_at: expiresAt,
    user: {
      id: userId,
      aud: 'authenticated',
      role: 'authenticated',
      email: 'user@example.com',
      app_metadata: {},
      user_metadata: {},
      created_at: new Date(0).toISOString(),
    },
  }
}

const isRefreshCall = (call: unknown[]) => String(call[0]).includes('grant_type=refresh_token')

describe('refreshOnRead', () => {
  const storageKey = 'test-refresh-on-read'
  const clients: GoTrueClient[] = []

  const setup = (
    stored: ReturnType<typeof makeSession>,
    options: { refreshOnRead?: boolean } = {}
  ) => {
    const storage = memoryLocalStorageAdapter({ [storageKey]: JSON.stringify(stored) })
    const fetch = jest.fn().mockImplementation(
      async () =>
        new Response(JSON.stringify(makeSession('refreshed', 3600)), {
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
      fetch,
      ...options,
    })
    clients.push(client)
    return { client, fetch, storage }
  }

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.dispose()))
  })

  it('refreshes a session inside the expiry margin by default', async () => {
    const { client, fetch } = setup(makeSession('stored', 30))

    const { data, error } = await client.getSession()

    expect(error).toBeNull()
    expect(data.session?.refresh_token).toBe('test-refresh-token-refreshed')
    expect(fetch.mock.calls.filter(isRefreshCall)).toHaveLength(1)
  })

  it('treats refreshOnRead: undefined as the default', async () => {
    const { client, fetch } = setup(makeSession('stored', 30), { refreshOnRead: undefined })

    const { data } = await client.getSession()

    expect(data.session?.refresh_token).toBe('test-refresh-token-refreshed')
    expect(fetch.mock.calls.filter(isRefreshCall)).toHaveLength(1)
  })

  it('returns a session inside the expiry margin without refreshing it', async () => {
    const stored = makeSession('stored', 30)
    const { client, fetch } = setup(stored, { refreshOnRead: false })

    const { data, error } = await client.getSession()

    expect(error).toBeNull()
    expect(data.session?.access_token).toBe(stored.access_token)
    expect(data.session?.refresh_token).toBe('test-refresh-token-stored')
    expect(fetch.mock.calls.filter(isRefreshCall)).toHaveLength(0)
  })

  it('returns an expired session as it is, so the caller can see expires_at', async () => {
    const stored = makeSession('stored', -60)
    const { client, fetch } = setup(stored, { refreshOnRead: false })

    const { data, error } = await client.getSession()

    expect(error).toBeNull()
    expect(data.session?.expires_at).toBe(stored.expires_at)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('makes getClaims() reject an expired stored session without refreshing', async () => {
    const { client, fetch } = setup(makeSession('stored', -60), { refreshOnRead: false })

    const { data, error } = await client.getClaims()

    expect(data).toBeNull()
    expect(error).toBeInstanceOf(AuthInvalidJwtError)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('still refreshes when refreshSession() is called', async () => {
    const { client, fetch } = setup(makeSession('stored', 30), { refreshOnRead: false })

    const { data, error } = await client.refreshSession()

    expect(error).toBeNull()
    expect(data.session?.refresh_token).toBe('test-refresh-token-refreshed')
    expect(fetch.mock.calls.filter(isRefreshCall)).toHaveLength(1)
  })

  it('refreshes an expired session before signOut() revokes it', async () => {
    const { client, fetch } = setup(makeSession('stored', -60), { refreshOnRead: false })
    const refreshed = makeSession('refreshed', 3600)

    const { error } = await client.signOut()

    expect(error).toBeNull()
    expect(fetch.mock.calls.filter(isRefreshCall)).toHaveLength(1)
    const logout = fetch.mock.calls.find((call) => String(call[0]).includes('/logout'))
    expect(logout).toBeDefined()
    expect(new Headers(logout?.[1]?.headers).get('Authorization')).toBe(
      `Bearer ${refreshed.access_token}`
    )
  })

  it('returns the refresh error from signOut() instead of reporting success', async () => {
    const { client, fetch } = setup(makeSession('stored', -60), { refreshOnRead: false })
    fetch.mockImplementation(
      async () =>
        new Response(JSON.stringify({ error_code: 'refresh_token_not_found', msg: 'not found' }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        })
    )

    const { error } = await client.signOut()

    expect(error).not.toBeNull()
    expect(fetch.mock.calls.some((call) => String(call[0]).includes('/logout'))).toBe(false)
  })

  describe('signOut() when the refresh before it fails', () => {
    const failRefresh = (fetch: jest.Mock) =>
      fetch.mockImplementation(async (url: string) =>
        String(url).includes('grant_type=refresh_token')
          ? new Response(
              JSON.stringify({ error_code: 'refresh_token_not_found', msg: 'not found' }),
              { status: 400, headers: { 'content-type': 'application/json' } }
            )
          : new Response(null, { status: 204 })
      )
    const logoutCall = (fetch: jest.Mock) =>
      fetch.mock.calls.find((call) => String(call[0]).includes('/logout'))

    it.each([true, false])(
      'local: clears a session that is still valid (refreshOnRead: %s)',
      async (refreshOnRead) => {
        const stored = makeSession('stored', 30)
        const { client, fetch } = setup(stored, { refreshOnRead })
        failRefresh(fetch)
        const events: string[] = []
        client.onAuthStateChange((event) => {
          events.push(event)
        })

        const { error } = await client.signOut({ scope: 'local' })

        expect(error).toBeNull()
        expect((await client.getSession()).data.session).toBeNull()
        expect(events).toContain('SIGNED_OUT')
        expect(new Headers(logoutCall(fetch)?.[1]?.headers).get('Authorization')).toBe(
          `Bearer ${stored.access_token}`
        )
      }
    )

    it.each([true, false])(
      'global: revokes with the stored token while it is still valid (refreshOnRead: %s)',
      async (refreshOnRead) => {
        const stored = makeSession('stored', 30)
        const { client, fetch } = setup(stored, { refreshOnRead })
        failRefresh(fetch)

        const { error } = await client.signOut({ scope: 'global' })

        expect(error).toBeNull()
        expect(new Headers(logoutCall(fetch)?.[1]?.headers).get('Authorization')).toBe(
          `Bearer ${stored.access_token}`
        )
        expect((await client.getSession()).data.session).toBeNull()
      }
    )

    it.each(['global', 'local'] as const)(
      '%s: keeps the session of another user who signed in during the refresh',
      async (scope) => {
        const { client, fetch, storage } = setup(makeSession('stored', 30), {
          refreshOnRead: false,
        })
        const other = makeSession('other', 3600, 'other-user-id')
        fetch.mockImplementation(async (url: string) => {
          if (String(url).includes('grant_type=refresh_token')) {
            await storage.setItem(storageKey, JSON.stringify(other))
            return new Response(JSON.stringify(makeSession('refreshed', 3600)), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
          }
          return new Response(null, { status: 204 })
        })

        const { error } = await client.signOut({ scope })

        expect(error).not.toBeNull()
        expect(logoutCall(fetch)).toBeUndefined()
        expect((await client.getSession()).data.session?.refresh_token).toBe(other.refresh_token)
      }
    )

    it('global: signs out with a session of the same user that another tab stored', async () => {
      const { client, fetch, storage } = setup(makeSession('stored', 30), { refreshOnRead: false })
      const rotated = makeSession('rotated', 3600)
      fetch.mockImplementation(async (url: string) => {
        if (String(url).includes('grant_type=refresh_token')) {
          await storage.setItem(storageKey, JSON.stringify(rotated))
          return new Response(JSON.stringify(makeSession('refreshed', 3600)), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        return new Response(null, { status: 204 })
      })

      const { error } = await client.signOut({ scope: 'global' })

      expect(error).toBeNull()
      expect(new Headers(logoutCall(fetch)?.[1]?.headers).get('Authorization')).toBe(
        `Bearer ${rotated.access_token}`
      )
    })

    it('local: returns the refresh error and clears an expired session', async () => {
      const { client, fetch } = setup(makeSession('stored', -60), { refreshOnRead: false })
      failRefresh(fetch)
      const events: string[] = []
      client.onAuthStateChange((event) => {
        events.push(event)
      })

      const { error } = await client.signOut({ scope: 'local' })

      expect(error?.code).toBe('refresh_token_not_found')
      expect(events).toContain('SIGNED_OUT')
      expect(logoutCall(fetch)).toBeUndefined()
      expect((await client.getSession()).data.session).toBeNull()
    })
  })
})
