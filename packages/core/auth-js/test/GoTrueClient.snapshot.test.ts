import { GoTrueClient } from '../src'
import type { AuthSnapshot, JwtPayload, Session } from '../src'
import { memoryLocalStorageAdapter } from '../src/lib/local-storage'

const STORAGE_KEY = 'test-auth-snapshot'
const claims: JwtPayload = {
  iss: 'https://example.test/auth/v1',
  sub: 'user-1',
  aud: 'authenticated',
  exp: 3600,
  iat: 0,
  role: 'authenticated',
  aal: 'aal1',
  session_id: 'session-1',
  permissions: { roles: ['reader', 'writer'], flags: { enabled: true, label: null } },
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const jwt = (payload: unknown) => [encode({ alg: 'HS256' }), encode(payload), 'c2ln'].join('.')

const session = (payload = claims): Session => ({
  access_token: jwt(payload),
  refresh_token: 'test-refresh-token',
  token_type: 'bearer',
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: {
    id: payload.sub,
    aud: 'authenticated',
    app_metadata: {},
    user_metadata: {},
    created_at: new Date(0).toISOString(),
  },
})

function setup(initialSession?: Session) {
  const storage = memoryLocalStorageAdapter(
    initialSession ? { [STORAGE_KEY]: JSON.stringify(initialSession) } : {}
  )
  const fetch = jest.fn()
  const client = new GoTrueClient({
    url: 'https://example.test/auth/v1',
    storage,
    storageKey: STORAGE_KEY,
    autoRefreshToken: false,
    skipAutoInitialize: true,
    fetch,
  })
  const replyWithSession = (next: Session) =>
    fetch.mockResolvedValueOnce(new Response(JSON.stringify(next), { status: 200 }))

  return { client, fetch, replyWithSession }
}

describe('GoTrueClient synchronous auth store', () => {
  test('stays loading until initial session and exposes a bound, synchronous getter', async () => {
    const { client, fetch } = setup()
    const { client: server } = setup()
    const { getSnapshot, subscribe } = client
    const loading: AuthSnapshot = getSnapshot()
    const listener = jest.fn(() => getSnapshot())
    const unsubscribe = subscribe(listener)

    expect(loading).toEqual({ status: 'loading' })
    expect(Object.is(getSnapshot(), loading)).toBe(true)
    expect(server.getSnapshot()).toBe(loading)
    expect(listener).not.toHaveBeenCalled()

    const initialized = client.initialize()
    expect(getSnapshot()).toBe(loading)
    await initialized

    expect(getSnapshot()).toEqual({ status: 'signed-out' })
    expect(getSnapshot()).not.toBe(loading)
    expect(listener.mock.calls).toEqual([[]])
    expect(listener.mock.results[0].value).toBe(getSnapshot())
    expect(fetch).not.toHaveBeenCalled()
    unsubscribe()
  })

  test('reads a stored signed-in session when no store subscriber is registered', async () => {
    const { client, fetch } = setup(session())
    expect(client.getSnapshot()).toEqual({ status: 'loading' })
    await client.initialize()

    const snapshot = client.getSnapshot()
    expect(snapshot).toEqual({ status: 'signed-in', userId: claims.sub, claims })
    expect(Object.is(client.getSnapshot(), snapshot)).toBe(true)
    expect(fetch).not.toHaveBeenCalled()
  })

  test('publishes the latest startup event before INITIAL_SESSION listeners read the store', async () => {
    const { client } = setup(session())
    const loading = client.getSnapshot()
    const otherClaims = { ...claims, sub: 'user-2' }
    const changes = jest.fn(() => client.getSnapshot())
    client.subscribe(changes)

    // Deliver a cross-tab sign-in after recovery has queued its own event.
    const recover = client['_recoverAndRefresh'].bind(client)
    let startupSnapshot: AuthSnapshot | undefined
    client['_recoverAndRefresh'] = async () => {
      await recover()
      await client['_notifyAllSubscribers']('SIGNED_IN', session(otherClaims), false)
      startupSnapshot = client.getSnapshot()
    }

    let initialSnapshot: AuthSnapshot | undefined
    const initialized = client.initialize()
    const initialEvent = new Promise<void>((resolve) => {
      client.onAuthStateChange((event) => {
        if (event === 'INITIAL_SESSION') {
          initialSnapshot = client.getSnapshot()
          resolve()
        }
      })
    })

    await initialized
    await initialEvent
    expect(startupSnapshot).toBe(loading)
    expect(initialSnapshot).toBe(client.getSnapshot())
    expect(client.getSnapshot()).toMatchObject({ status: 'signed-in', userId: otherClaims.sub })
    expect(changes.mock.calls).toEqual([[]])
  })

  test('keeps the exact reference across time-only refreshes and SIGNED_IN re-emits', async () => {
    const { client, replyWithSession } = setup(session())
    await client.initialize()
    const original = client.getSnapshot()
    const listener = jest.fn()
    client.subscribe(listener)

    const refreshes: JwtPayload[] = [
      { ...claims, exp: 7200 },
      { ...claims, exp: 7200, iat: 3600 },
      { ...claims, exp: 7200, iat: 3600, nbf: 3600 },
      { ...claims, exp: 7200, iat: 3600, nbf: 3600, jti: 'new-token' },
    ]
    for (const payload of refreshes) {
      replyWithSession(session(payload))
      const { error } = await client.refreshSession()
      expect(error).toBeNull()
      expect(Object.is(client.getSnapshot(), original)).toBe(true)
    }

    await client['_recoverAndRefresh']()
    expect(Object.is(client.getSnapshot(), original)).toBe(true)
    expect(listener).not.toHaveBeenCalled()
  })

  test('ignores object key order and notifies for nested object and array changes', async () => {
    const { client, replyWithSession } = setup(session())
    await client.initialize()
    const original = client.getSnapshot()
    const listener = jest.fn()
    client.subscribe(listener)

    const reordered = { flags: { label: null, enabled: true }, roles: ['reader', 'writer'] }
    replyWithSession(session({ ...claims, permissions: reordered }))
    expect((await client.refreshSession()).error).toBeNull()
    expect(client.getSnapshot()).toBe(original)

    const changedObject = { ...reordered, flags: { ...reordered.flags, exp: 1 } }
    replyWithSession(session({ ...claims, permissions: changedObject }))
    expect((await client.refreshSession()).error).toBeNull()
    const next = client.getSnapshot()
    expect(next).not.toBe(original)
    expect(next).toMatchObject({ claims: { permissions: changedObject } })
    expect(listener.mock.calls).toEqual([[]])

    const changedArray = { ...changedObject, roles: ['writer', 'reader'] }
    replyWithSession(session({ ...claims, permissions: changedArray }))
    expect((await client.refreshSession()).error).toBeNull()
    expect(client.getSnapshot()).not.toBe(next)
    expect(client.getSnapshot()).toMatchObject({ claims: { permissions: changedArray } })
    expect(listener.mock.calls).toEqual([[], []])
  })

  test('notifies each subscriber on sign-in, user switch and sign-out', async () => {
    const { client, fetch, replyWithSession } = setup()
    await client.initialize()
    const signedOut = client.getSnapshot()
    const first = jest.fn()
    const second = jest.fn()
    const unsubscribe = client.subscribe(first)
    client.subscribe(second)
    const credentials = { email: 'user@example.test', password: 'test-password' }

    replyWithSession(session())
    expect((await client.signInWithPassword(credentials)).error).toBeNull()
    const signedIn = client.getSnapshot()
    expect(signedIn).toEqual({ status: 'signed-in', userId: claims.sub, claims })
    expect(signedIn).not.toBe(signedOut)

    const otherClaims = { ...claims, sub: 'user-2' }
    replyWithSession(session(otherClaims))
    expect((await client.signInWithPassword(credentials)).error).toBeNull()
    expect(client.getSnapshot()).toEqual({
      status: 'signed-in',
      userId: otherClaims.sub,
      claims: otherClaims,
    })
    expect(client.getSnapshot()).not.toBe(signedIn)
    expect(first.mock.calls).toEqual([[], []])
    expect(second.mock.calls).toEqual([[], []])

    unsubscribe()
    unsubscribe()
    fetch.mockResolvedValueOnce(new Response(null, { status: 204 }))
    expect((await client.signOut({ scope: 'local' })).error).toBeNull()
    expect(client.getSnapshot()).toEqual({ status: 'signed-out' })
    expect(first.mock.calls).toEqual([[], []])
    expect(second.mock.calls).toEqual([[], [], []])
  })

  test('supports re-entrant subscription changes and isolates listener errors', async () => {
    const { client, replyWithSession } = setup(session())
    const failure = new Error('listener failed')
    const log = jest.spyOn(console, 'error').mockImplementation(() => {})
    const removed = jest.fn()
    const added = jest.fn()
    const remaining = jest.fn()
    const unsubscribeFirst = client.subscribe(() => {
      unsubscribeFirst()
      unsubscribeRemoved()
      client.subscribe(added)
      throw failure
    })
    const unsubscribeRemoved = client.subscribe(removed)
    client.subscribe(remaining)

    try {
      await client.initialize()
      expect(removed).not.toHaveBeenCalled()
      expect(added).not.toHaveBeenCalled()
      expect(remaining.mock.calls).toEqual([[]])
      expect(log).toHaveBeenCalledWith(failure)

      replyWithSession(session({ ...claims, role: 'changed' }))
      expect((await client.refreshSession()).error).toBeNull()
      expect(removed).not.toHaveBeenCalled()
      expect(added.mock.calls).toEqual([[]])
      expect(remaining.mock.calls).toEqual([[], []])
    } finally {
      log.mockRestore()
    }
  })

  test.each(['opaque-access-token', jwt(null), jwt([]), jwt({ sub: 42 })])(
    'represents an undecodable token or missing subject as signed-out (%s)',
    async (access_token) => {
      const { client, replyWithSession } = setup({ ...session(), access_token })
      const listener = jest.fn()
      client.subscribe(listener)
      await client.initialize()

      const snapshot = client.getSnapshot()
      expect(snapshot).toEqual({ status: 'signed-out' })
      expect(listener.mock.calls).toEqual([[]])

      replyWithSession({ ...session(), access_token })
      expect((await client.refreshSession()).error).toBeNull()
      expect(client.getSnapshot()).toBe(snapshot)
      expect(listener.mock.calls).toEqual([[]])

      replyWithSession(session())
      expect((await client.refreshSession()).error).toBeNull()
      expect(client.getSnapshot()).toMatchObject({ status: 'signed-in', userId: claims.sub })
      expect(listener.mock.calls).toEqual([[], []])

      replyWithSession({ ...session(), access_token })
      expect((await client.refreshSession()).error).toBeNull()
      expect(client.getSnapshot()).toEqual({ status: 'signed-out' })
      expect(listener.mock.calls).toEqual([[], [], []])
    }
  )
})
