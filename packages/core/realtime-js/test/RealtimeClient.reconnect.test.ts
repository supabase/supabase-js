import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import RealtimeClient from '../src/RealtimeClient'
import { SOCKET_STATES } from '../src/lib/constants'
import { setupRealtimeTest, TestSetup, waitForChannelSubscribed } from './helpers/setup'

describe('socket error without close', () => {
  const conns: MockWebSocket[] = []

  /** Never fires `close` by itself. See websocket-handshake.test.ts for the real one. */
  class MockWebSocket {
    readyState: number = SOCKET_STATES.connecting
    onerror?: () => void
    close() {
      this.readyState = SOCKET_STATES.closed
    }
    constructor() {
      conns.push(this)
    }
  }

  beforeEach(() => {
    vi.useFakeTimers()
    conns.length = 0
    new RealtimeClient('wss://example.test/realtime', {
      params: { apikey: 'k' },
      transport: MockWebSocket as any,
      reconnectAfterMs: () => 100,
    }).connect()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('keeps reconnecting across failed handshakes', async () => {
    for (let i = 1; i <= 3; i++) {
      conns[i - 1].onerror?.()
      await vi.advanceTimersByTimeAsync(150)
      expect(conns).toHaveLength(i + 1)
    }
  })

  test.each(['open', 'closing'] as const)('leaves a connection that is %s alone', async (state) => {
    conns[0].readyState = SOCKET_STATES[state]
    conns[0].onerror?.()
    await vi.advanceTimersByTimeAsync(150)

    expect(conns).toHaveLength(1)
  })
})

describe('join before the first access token', () => {
  let testSetup: TestSetup
  let resolveToken: (token: string) => void

  const setup = (accessToken: () => Promise<string | null>) => {
    testSetup = setupRealtimeTest({ accessToken, reconnectAfterMs: () => 20 })
    return testSetup.client.channel('room', { config: { private: true } })
  }
  const pendingToken = () => {
    const token = new Promise<string>((resolve) => (resolveToken = resolve))
    return () => token
  }
  const sent = (name: string) =>
    testSetup.emitters.message.mock.calls.filter(([, event]) => event === name)
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

  afterEach(() => testSetup.cleanup())

  test('holds the join, and buffers pushes, until the token arrives', async () => {
    const channel = setup(pendingToken()).subscribe()
    channel.track({ user: 'a' })
    await testSetup.socketConnected()
    await settle()
    expect(sent('phx_join')).toHaveLength(0)

    resolveToken('first-token')
    await waitForChannelSubscribed(channel)

    expect(sent('phx_join')).toHaveLength(1)
    expect(sent('phx_join')[0][2]).toMatchObject({ access_token: 'first-token' })
    await vi.waitFor(() => expect(sent('presence')).toHaveLength(1))
  })

  test('joins as soon as setAuth() provides a token', async () => {
    const channel = setup(pendingToken()).subscribe()
    await testSetup.client.setAuth('explicit-token')
    await waitForChannelSubscribed(channel)

    expect(sent('phx_join')[0][2]).toMatchObject({ access_token: 'explicit-token' })
  })

  test.each([
    ['hangs past the join timeout', () => new Promise<null>(() => {})],
    ['returns null', () => Promise.resolve(null)],
    ['rejects', () => Promise.reject(new Error('no session'))],
  ])('joins without a token when the callback %s', async (_name, accessToken) => {
    const channel = setup(accessToken).subscribe(undefined, 100)
    await waitForChannelSubscribed(channel)

    expect(sent('phx_join')).toHaveLength(1)
  })

  test('never joins a channel removed while waiting', async () => {
    const channel = setup(pendingToken()).subscribe()
    await testSetup.socketConnected()
    await testSetup.client.removeChannel(channel)

    resolveToken('first-token')
    await settle()

    expect(sent('phx_join')).toHaveLength(0)
  })

  test('sends one join when the socket reconnects while waiting', async () => {
    const channel = setup(pendingToken()).subscribe()
    await testSetup.socketConnected()
    testSetup.client.socketAdapter.getSocket().conn!.close()
    await vi.waitFor(() => {
      testSetup.client.connect()
      expect(testSetup.emitters.connected).toHaveBeenCalledTimes(2)
    })

    resolveToken('first-token')
    await waitForChannelSubscribed(channel)
    await settle()

    expect(sent('phx_join')).toHaveLength(1)
  })
})
