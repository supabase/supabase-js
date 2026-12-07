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
})
