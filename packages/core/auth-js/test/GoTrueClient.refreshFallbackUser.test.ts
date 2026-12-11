import GoTrueClient from '../src/GoTrueClient'
import { memoryLocalStorageAdapter } from '../src/lib/local-storage'

const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')

const makeSession = (userId: string, refreshToken: string, expiresInSeconds: number) => {
  const expiresAt = Math.floor(Date.now() / 1000) + expiresInSeconds
  return {
    access_token: `${base64url({ alg: 'HS256', typ: 'JWT' })}.${base64url({
      sub: userId,
      role: 'authenticated',
      exp: expiresAt,
    })}.c2lnbmF0dXJl`,
    refresh_token: refreshToken,
    token_type: 'bearer',
    expires_in: expiresInSeconds,
    expires_at: expiresAt,
    user: {
      id: userId,
      aud: 'authenticated',
      role: 'authenticated',
      app_metadata: {},
      user_metadata: {},
      created_at: new Date(0).toISOString(),
    },
  }
}

const json = (value: object) =>
  new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })

describe('fallback after a discarded refresh', () => {
  const storageKey = 'test-refresh-fallback-user'
  const clients: GoTrueClient[] = []

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.dispose()))
  })

  // Session A is inside the expiry margin, so reading it refreshes. While that refresh is in
  // flight, `storeDuringRefresh` writes another session, so the refresh is discarded.
  const setup = (
    storeDuringRefresh: (
      client: GoTrueClient,
      storage: ReturnType<typeof memoryLocalStorageAdapter>
    ) => Promise<void>
  ) => {
    const sessionA = makeSession('user-a', 'refresh-a', 30)
    const storage = memoryLocalStorageAdapter({ [storageKey]: JSON.stringify(sessionA) })
    const holder: { client?: GoTrueClient } = {}
    const fetch = jest.fn(async (url: string) => {
      if (String(url).includes('grant_type=refresh_token')) {
        await storeDuringRefresh(holder.client as GoTrueClient, storage)
        return json(makeSession('user-a', 'refresh-a-rotated-here', 3600))
      }
      if (String(url).includes('grant_type=password')) {
        return json(makeSession('user-b', 'refresh-b', 3600))
      }
      return new Response(null, { status: 204 })
    })
    const client = new GoTrueClient({
      url: 'http://localhost:9999',
      autoRefreshToken: false,
      persistSession: true,
      storage,
      storageKey,
      fetch: fetch as unknown as typeof globalThis.fetch,
    })
    holder.client = client
    clients.push(client)
    const logoutCall = () => fetch.mock.calls.find((call) => String(call[0]).includes('/logout'))
    return { client, storage, fetch, logoutCall }
  }

  it('does not hand a global signOut the session of another user who signed in meanwhile', async () => {
    const { client, storage, logoutCall } = setup(async (c) => {
      await c.signInWithPassword({ email: 'b@example.com', password: 'password' })
    })

    const { error } = await client.signOut({ scope: 'global' })

    expect(error?.name).toBe('AuthRefreshDiscardedError')
    expect(logoutCall()).toBeUndefined()
    const stored = JSON.parse((await storage.getItem(storageKey)) as string)
    expect(stored.user.id).toBe('user-b')
  })

  it('still returns a session of the same user rotated by another tab', async () => {
    const rotated = makeSession('user-a', 'refresh-a-rotated-elsewhere', 3600)
    const { client } = setup(async (_client, storage) => {
      await storage.setItem(storageKey, JSON.stringify(rotated))
    })

    const { data, error } = await client.getSession()

    expect(error).toBeNull()
    expect(data.session?.refresh_token).toBe('refresh-a-rotated-elsewhere')
  })

  // Session A has expired, so reading it refreshes, and that refresh answers that the session is
  // gone. When `switchUser` is set, user B signs in while that refresh is in flight.
  const setupMissingSession = (switchUser: boolean, throwOnError: boolean) => {
    const sessionA = makeSession('user-a', 'refresh-a', -60)
    const storage = memoryLocalStorageAdapter({ [storageKey]: JSON.stringify(sessionA) })
    const holder: { client?: GoTrueClient } = {}
    const fetch = jest.fn(async (url: string) => {
      if (String(url).includes('grant_type=refresh_token')) {
        if (switchUser) {
          await (holder.client as GoTrueClient).signInWithPassword({
            email: 'b@example.com',
            password: 'password',
          })
        }
        return new Response(
          JSON.stringify({ error_code: 'session_not_found', msg: 'Session not found' }),
          { status: 403, headers: { 'content-type': 'application/json' } }
        )
      }
      if (String(url).includes('grant_type=password')) {
        return json(makeSession('user-b', 'refresh-b', 3600))
      }
      return new Response(null, { status: 204 })
    })
    const client = new GoTrueClient({
      url: 'http://localhost:9999',
      autoRefreshToken: false,
      persistSession: true,
      storage,
      storageKey,
      throwOnError,
      fetch: fetch as unknown as typeof globalThis.fetch,
    })
    holder.client = client
    clients.push(client)
    const userCall = () => fetch.mock.calls.find((call) => String(call[0]).endsWith('/user'))
    const readUser = async () => {
      try {
        return await client.getUser()
      } catch (error) {
        return { data: { user: null }, error }
      }
    }
    const logoutCall = () => fetch.mock.calls.find((call) => String(call[0]).includes('/logout'))
    return { client, storage, userCall, readUser, logoutCall }
  }

  it.each([false, true])(
    'does not let getUser remove the session of another user after a failed refresh (throwOnError %s)',
    async (throwOnError) => {
      const { storage, userCall, readUser } = setupMissingSession(true, throwOnError)

      const { data, error } = await readUser()

      expect(data.user).toBeNull()
      expect((error as Error | null)?.name).toBe('AuthSessionMissingError')
      expect(userCall()).toBeUndefined()
      const stored = JSON.parse((await storage.getItem(storageKey)) as string)
      expect(stored.user.id).toBe('user-b')
    }
  )

  it('still removes the expired session when its refresh answers that it is gone', async () => {
    const { storage, readUser } = setupMissingSession(false, false)

    const { data, error } = await readUser()

    expect(data.user).toBeNull()
    expect((error as Error | null)?.name).toBe('AuthSessionMissingError')
    expect(await storage.getItem(storageKey)).toBeNull()
  })

  it('still removes the session when the user request answers that it is gone', async () => {
    const storage = memoryLocalStorageAdapter({
      [storageKey]: JSON.stringify(makeSession('user-a', 'refresh-a', 3600)),
    })
    const fetch = jest.fn(async (url: string) =>
      String(url).endsWith('/user')
        ? new Response(
            JSON.stringify({ error_code: 'session_not_found', msg: 'Session not found' }),
            { status: 403, headers: { 'content-type': 'application/json' } }
          )
        : new Response(null, { status: 204 })
    )
    const client = new GoTrueClient({
      url: 'http://localhost:9999',
      autoRefreshToken: false,
      persistSession: true,
      storage,
      storageKey,
      fetch: fetch as unknown as typeof globalThis.fetch,
    })
    clients.push(client)

    const { error } = await client.getUser()

    expect(error?.name).toBe('AuthSessionMissingError')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(await storage.getItem(storageKey)).toBeNull()
  })

  it.each(['global', 'local', 'others'] as const)(
    'does not let a %s signOut remove the session of another user after a failed refresh',
    async (scope) => {
      const { client, storage, logoutCall } = setupMissingSession(true, false)

      const { error } = await client.signOut({ scope })

      expect(error?.name).toBe('AuthSessionMissingError')
      expect(logoutCall()).toBeUndefined()
      const stored = JSON.parse((await storage.getItem(storageKey)) as string)
      expect(stored.user.id).toBe('user-b')
    }
  )

  it.each(['global', 'local', 'others'] as const)(
    'still signs out (%s) after a failed refresh when nobody else signed in',
    async (scope) => {
      const { client, storage, logoutCall } = setupMissingSession(false, false)

      const { error } = await client.signOut({ scope })

      expect(error).toBeNull()
      expect(logoutCall()).toBeUndefined()
      expect(await storage.getItem(storageKey)).toBeNull()
    }
  )

  it.each(['global', 'local', 'others'] as const)(
    'still signs out (%s) without error when no session is stored',
    async (scope) => {
      const fetch = jest.fn(async () => new Response(null, { status: 204 }))
      const client = new GoTrueClient({
        url: 'http://localhost:9999',
        autoRefreshToken: false,
        persistSession: true,
        storage: memoryLocalStorageAdapter(),
        storageKey,
        fetch: fetch as unknown as typeof globalThis.fetch,
      })
      clients.push(client)

      const { error } = await client.signOut({ scope })

      expect(error).toBeNull()
      expect(fetch).not.toHaveBeenCalled()
    }
  )
})
