import GoTrueClient from '../src/GoTrueClient'
import { _sessionResponse } from '../src/lib/fetch'
import { memoryLocalStorageAdapter } from '../src/lib/local-storage'

const HOUR_MS = 60 * 60 * 1000
const STORAGE_KEY = 'test-clock-offset'

// Server time is the real clock; the device clock runs an hour ahead of it.
const serverNow = () => Date.now() - HOUR_MS

const makeSession = (suffix: string, expiresInSeconds = 3600) => ({
  access_token: `test-access-token-${suffix}`,
  refresh_token: `test-refresh-token-${suffix}`,
  token_type: 'bearer',
  expires_in: expiresInSeconds,
  expires_at: Math.floor(serverNow() / 1000) + expiresInSeconds,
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

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

function makeClient(
  fetch: jest.Mock,
  stored: object = makeSession('stored'),
  options: { autoRefreshToken?: boolean; clockOffsetMs?: number } = {}
) {
  return new GoTrueClient({
    url: 'http://localhost:9999',
    autoRefreshToken: false,
    ...options,
    persistSession: true,
    storage: memoryLocalStorageAdapter({ [STORAGE_KEY]: JSON.stringify(stored) }),
    storageKey: STORAGE_KEY,
    fetch,
  })
}

describe('setClockOffset', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: Date.now() + HOUR_MS, doNotFake: ['nextTick', 'setImmediate'] })
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('without an offset, a device clock an hour ahead refreshes a session the server just issued', async () => {
    const fetch = jest.fn().mockResolvedValue(jsonResponse(makeSession('refreshed')))
    const client = makeClient(fetch)
    await client.initialize()
    fetch.mockClear()

    await client.getSession()

    expect(fetch).toHaveBeenCalled()
    await client.dispose()
  })

  it('with the offset, getSession returns the stored session without refreshing', async () => {
    const fetch = jest.fn().mockResolvedValue(jsonResponse(makeSession('refreshed')))
    const client = makeClient(fetch)
    client.setClockOffset(HOUR_MS)
    await client.initialize()

    const { data } = await client.getSession()

    expect(fetch).not.toHaveBeenCalled()
    expect(data.session?.access_token).toBe('test-access-token-stored')
    await client.dispose()
  })

  it('with the offset, a failed refresh keeps a session that is still valid by server time', async () => {
    const fetch = jest
      .fn()
      .mockResolvedValue(
        jsonResponse({ code: 'over_request_rate_limit', msg: 'rate limited' }, 429)
      )
    const client = makeClient(fetch)
    client.setClockOffset(HOUR_MS)
    await client.initialize()
    const events: string[] = []
    const {
      data: { subscription },
    } = client.onAuthStateChange((event) => {
      events.push(event)
    })

    const { error } = await client.refreshSession()
    const { data } = await client.getSession()

    expect(error).not.toBeNull()
    expect(events).not.toContain('SIGNED_OUT')
    expect(data.session?.access_token).toBe('test-access-token-stored')
    subscription.unsubscribe()
    await client.dispose()
  })

  it('ignores a non-finite offset', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const fetch = jest.fn().mockResolvedValue(jsonResponse(makeSession('refreshed')))
    const client = makeClient(fetch)
    client.setClockOffset(HOUR_MS)
    client.setClockOffset(Number.NaN)
    await client.initialize()

    await client.getSession()

    expect(fetch).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
    await client.dispose()
  })

  it('without the option, initialize refreshes a fresh session on a device clock an hour ahead', async () => {
    const fetch = jest.fn().mockImplementation(async () => jsonResponse(makeSession('refreshed')))
    const client = makeClient(fetch, makeSession('stored'), { autoRefreshToken: true })

    await client.initialize()

    expect(fetch).toHaveBeenCalled()
    await client.dispose()
  })

  it('the clockOffsetMs option applies before initialize restores the stored session', async () => {
    const fetch = jest.fn().mockImplementation(async () => jsonResponse(makeSession('refreshed')))
    const client = makeClient(fetch, makeSession('stored'), {
      autoRefreshToken: true,
      clockOffsetMs: HOUR_MS,
    })

    await client.initialize()
    const { data } = await client.getSession()

    expect(fetch).not.toHaveBeenCalled()
    expect(data.session?.access_token).toBe('test-access-token-stored')
    await client.dispose()
  })

  it('a negative offset refreshes a session the server considers expired on a device clock behind', async () => {
    // Device clock an hour behind the server: the session expired a minute ago by
    // server time, but has 59 minutes left by the device clock.
    const serverNowSeconds = Math.floor(Date.now() / 1000) + 3600
    const stored = { ...makeSession('stored'), expires_at: serverNowSeconds - 60 }
    const fetch = jest.fn().mockImplementation(async () => jsonResponse(makeSession('refreshed')))
    const client = makeClient(fetch, stored, { clockOffsetMs: -HOUR_MS })
    await client.initialize()

    await client.getSession()

    expect(fetch).toHaveBeenCalled()
    await client.dispose()
  })

  it('setting the offset back to 0 returns to the device clock', async () => {
    const fetch = jest.fn().mockImplementation(async () => jsonResponse(makeSession('refreshed')))
    const client = makeClient(fetch, makeSession('stored'), { clockOffsetMs: HOUR_MS })
    await client.initialize()
    client.setClockOffset(0)

    await client.getSession()

    expect(fetch).toHaveBeenCalled()
    await client.dispose()
  })
})

describe('setClockOffset limits', () => {
  it('ignores an offset over 24 hours with a warning and keeps the previous one', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const client = makeClient(jest.fn(), makeSession('stored'), { clockOffsetMs: HOUR_MS })
      client.setClockOffset(25 * HOUR_MS)
      client.setClockOffset(-25 * HOUR_MS)

      expect((client as unknown as { clockOffsetMs: number }).clockOffsetMs).toBe(HOUR_MS)
      expect(warn).toHaveBeenCalledTimes(2)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('clock helpers', () => {
  it('_sessionResponse computes a missing expires_at from the given time', () => {
    const now = 1_800_000_000_000
    const { expires_at: _omitted, ...withoutExpiresAt } = makeSession('response')
    const { data } = _sessionResponse({ ...withoutExpiresAt, expires_in: 3600 } as never, now)
    expect(data.session?.expires_at).toBe(now / 1000 + 3600)
  })
})
