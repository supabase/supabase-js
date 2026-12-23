import GoTrueClient from '../src/GoTrueClient'
import { memoryLocalStorageAdapter } from '../src/lib/local-storage'

const STORAGE_KEY = 'test-recover-signed-in'

const createStoredSession = (accessToken = 'access-token-a', userId = 'user-a') => ({
  access_token: accessToken,
  refresh_token: `refresh-${accessToken}`,
  token_type: 'bearer',
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: {
    id: userId,
    aud: 'authenticated',
    role: 'authenticated',
    email: `${userId}@example.com`,
    app_metadata: {},
    user_metadata: {},
    created_at: new Date(0).toISOString(),
  },
})

const setup = async () => {
  const storage = memoryLocalStorageAdapter({
    [STORAGE_KEY]: JSON.stringify(createStoredSession()),
  })
  const client = new GoTrueClient({
    url: 'http://localhost:9999',
    autoRefreshToken: false,
    persistSession: true,
    storage,
    storageKey: STORAGE_KEY,
    fetch: jest.fn().mockRejectedValue(new Error('no network in this test')),
  })
  await client.initialize()
  const onAuthStateChange = jest.fn()
  client.onAuthStateChange(onAuthStateChange)
  // let the INITIAL_SESSION event flush before clearing the mock
  await Promise.resolve()
  onAuthStateChange.mockClear()
  return { client, storage, onAuthStateChange }
}

const recover = (client: GoTrueClient): Promise<void> =>
  // @ts-expect-error access private for test
  client._recoverAndRefresh()

const signedInEvents = (onAuthStateChange: jest.Mock) =>
  onAuthStateChange.mock.calls.filter(([event]) => event === 'SIGNED_IN')

describe('GoTrueClient _recoverAndRefresh SIGNED_IN', () => {
  test('does not re-emit SIGNED_IN for the session it already notified', async () => {
    const { client, onAuthStateChange } = await setup()

    // What a hidden tab becoming visible again runs.
    await recover(client)
    await recover(client)

    expect(signedInEvents(onAuthStateChange)).toHaveLength(0)
  })

  test('emits SIGNED_IN when storage holds a session this client has not notified', async () => {
    const { client, storage, onAuthStateChange } = await setup()

    // Another client sharing the storage signed in as someone else, and no
    // BroadcastChannel delivered its event.
    const next = createStoredSession('access-token-b', 'user-b')
    await storage.setItem(STORAGE_KEY, JSON.stringify(next))

    await recover(client)

    const events = signedInEvents(onAuthStateChange)
    expect(events).toHaveLength(1)
    expect(events[0][1]?.access_token).toBe('access-token-b')

    await recover(client)
    expect(signedInEvents(onAuthStateChange)).toHaveLength(1)
  })

  test('emits SIGNED_IN again after a sign-out cleared the notified session', async () => {
    const { client, storage, onAuthStateChange } = await setup()

    await client.signOut({ scope: 'local' })
    // The same session comes back in storage, for example written by another
    // client that shares it.
    await storage.setItem(STORAGE_KEY, JSON.stringify(createStoredSession()))

    await recover(client)

    expect(signedInEvents(onAuthStateChange)).toHaveLength(1)
  })
})
