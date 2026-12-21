import { afterEach, describe, expect, test, vi } from 'vitest'
import { setupRealtimeTest, type TestSetup } from './helpers/setup'

type ConnectivityStatus = 'online' | 'offline'

function createConnectivityStore(initial: ConnectivityStatus = 'online') {
  let state: ConnectivityStatus = initial
  const listeners = new Set<() => void>()

  return {
    store: {
      subscribe(listener: () => void) {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
      getSnapshot() {
        return state
      },
    },
    set(next: ConnectivityStatus) {
      if (state === next) return
      state = next
      for (const listener of Array.from(listeners)) {
        listener()
      }
    },
    listenerCount() {
      return listeners.size
    },
  }
}

describe('RealtimeClient connectivity signal', () => {
  let setup: TestSetup | null = null

  afterEach(async () => {
    if (setup) {
      await setup.disconnect()
      setup.cleanup()
      setup = null
    }
    vi.restoreAllMocks()
  })

  test('defers initial connect while offline and connects immediately on online', async () => {
    const connectivity = createConnectivityStore('offline')
    setup = setupRealtimeTest({
      connectivity: connectivity.store,
    })

    setup.client.connect()
    expect(setup.client.isConnected()).toBe(false)
    expect(setup.client.isConnecting()).toBe(false)
    expect(connectivity.listenerCount()).toBe(1)

    connectivity.set('online')
    await setup.socketConnected()
    await vi.waitFor(() => expect(setup.client.isConnected()).toBe(true))
  })

  test('pauses reconnectTimer when connection closes offline and reconnects immediately on online', async () => {
    const connectivity = createConnectivityStore('online')
    setup = setupRealtimeTest({
      connectivity: connectivity.store,
    })

    const onCloseSpy = vi.fn()
    setup.client.socketAdapter.onClose(onCloseSpy)

    setup.client.connect()
    await setup.socketConnected()
    await vi.waitFor(() => expect(setup.client.isConnected()).toBe(true))

    // Go offline before dropping the client socket uncleanly.
    connectivity.set('offline')
    setup.mockServer.clients()[0].close({ code: 1006, reason: 'Network lost', wasClean: false })
    await vi.waitFor(() => expect(onCloseSpy).toHaveBeenCalled())

    // Reconnect timer must be paused rather than backing off while offline.
    const socket = setup.client.socketAdapter.getSocket()
    expect(socket.reconnectTimer.timer).toBeUndefined()

    setup.emitters.connected.mockClear()
    connectivity.set('online')

    await setup.socketConnected()
    await vi.waitFor(() => expect(setup.client.isConnected()).toBe(true))
  })

  test('clears already-scheduled reconnect backoff when going offline and resets tries on online', async () => {
    const connectivity = createConnectivityStore('online')
    setup = setupRealtimeTest({
      connectivity: connectivity.store,
      reconnectAfterMs: () => 10_000,
    })

    setup.client.connect()
    await setup.socketConnected()
    await vi.waitFor(() => expect(setup.client.isConnected()).toBe(true))

    setup.mockServer.clients()[0].close({ code: 1006, reason: 'Drop', wasClean: false })
    const socket = setup.client.socketAdapter.getSocket()
    await vi.waitFor(() => expect(socket.reconnectTimer.timer).toBeDefined())

    // Switching offline clears the active timer without waiting 10s.
    connectivity.set('offline')
    expect(socket.reconnectTimer.timer).toBeUndefined()

    setup.emitters.connected.mockClear()
    connectivity.set('online')

    expect(socket.reconnectTimer.tries).toBe(0)
    await setup.socketConnected()
    await vi.waitFor(() => expect(setup.client.isConnected()).toBe(true))
  })

  test('manual disconnect cancels online reconnect and removes subscription', async () => {
    const connectivity = createConnectivityStore('offline')
    setup = setupRealtimeTest({
      connectivity: connectivity.store,
    })

    setup.client.connect()
    expect(connectivity.listenerCount()).toBe(1)

    await setup.client.disconnect()
    expect(connectivity.listenerCount()).toBe(0)

    const connectSpy = vi.spyOn(setup.client, 'connect')
    connectivity.set('online')
    expect(connectSpy).not.toHaveBeenCalled()
  })

  test('schedules reconnectTimer retry when transport throws during async reconnect dial', async () => {
    const connectivity = createConnectivityStore('online')
    setup = setupRealtimeTest({
      connectivity: connectivity.store,
      reconnectAfterMs: () => 50,
    })

    setup.client.connect()
    await setup.socketConnected()
    await vi.waitFor(() => expect(setup.client.isConnected()).toBe(true))

    const socket = setup.client.socketAdapter.getSocket()
    const scheduleSpy = vi.spyOn(socket.reconnectTimer, 'scheduleTimeout')
    let calls = 0
    const transportSpy = vi.spyOn(socket, 'transportConnect').mockImplementation(() => {
      calls += 1
      if (calls === 1) {
        throw new Error('transport dial failed')
      }
    })

    setup.mockServer.clients()[0].close({ code: 1006, reason: 'Drop', wasClean: false })
    await vi.waitFor(() => expect(transportSpy.mock.calls.length).toBeGreaterThanOrEqual(2))
    expect(scheduleSpy.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect((setup.client as any)._pendingOnlineReconnect).toBe(true)

    transportSpy.mockRestore()
    scheduleSpy.mockRestore()
  })
})
