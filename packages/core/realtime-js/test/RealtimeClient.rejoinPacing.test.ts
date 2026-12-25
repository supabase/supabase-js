import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { phxReply, setupRealtimeTest, type TestSetup } from './helpers/setup'
import { CHANNEL_STATES } from '../src/lib/constants'

let testClient: TestSetup | null = null

beforeEach(() => {
  vi.restoreAllMocks()
})

afterEach(async () => {
  vi.useRealTimers()
  if (testClient) {
    await testClient.cleanup()
    testClient = null
  }
})

describe('RealtimeClient rejoin pacing', () => {
  test('paces errored channel rejoins in batches after socket reconnect', async () => {
    const joinEvents: Array<{ topic: string; time: number }> = []
    testClient = setupRealtimeTest({
      rejoinBatchSize: 2,
      rejoinIntervalMs: 80,
      socketHandlers: {
        phx_join: (socket, raw) => {
          const msg = JSON.parse(raw as string)
          joinEvents.push({ topic: msg.topic, time: Date.now() })
          socket.send(phxReply(raw as string, { status: 'ok', response: {} }))
        },
      },
    })

    const channels = ['room-1', 'room-2', 'room-3', 'room-4', 'room-5'].map((name) =>
      testClient!.client.channel(name)
    )
    channels.forEach((ch) => ch.subscribe())

    await Promise.all(
      channels.map((ch) => vi.waitFor(() => expect(ch.state).toBe(CHANNEL_STATES.joined)))
    )
    joinEvents.length = 0

    // Simulate unclean drop on live client socket without tearing down mockServer
    const serverSockets = testClient.mockServer.clients()
    expect(serverSockets.length).toBeGreaterThan(0)
    serverSockets[0].close({ code: 1006, reason: 'drop', wasClean: false })

    await vi.waitFor(() => channels.forEach((ch) => expect(ch.state).toBe(CHANNEL_STATES.errored)))

    // Spy random so step 0 starts at 40ms jitter and intervals are 80ms
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5)
    testClient.client.reconnectTimer!.callback()

    await testClient.socketConnected()
    randomSpy.mockRestore()

    // Immediately after open, no joins should have burst synchronously
    expect(joinEvents.length).toBe(0)

    await vi.waitFor(() => expect(joinEvents.length).toBe(5), { timeout: 2000 })

    // Verify 2 + 2 + 1 pacing intervals (~80ms gap between batches)
    const batch1Time = joinEvents[0].time
    expect(joinEvents[1].time - batch1Time).toBeLessThan(25)
    expect(joinEvents[2].time - batch1Time).toBeGreaterThanOrEqual(60)
    const batch2Time = joinEvents[2].time
    expect(joinEvents[3].time - batch2Time).toBeLessThan(25)
    expect(joinEvents[4].time - batch2Time).toBeGreaterThanOrEqual(60)
  })

  test('rejoins immediately when errored count is within rejoinBatchSize or interval is 0', async () => {
    const joins: string[] = []
    testClient = setupRealtimeTest({
      rejoinBatchSize: 5,
      rejoinIntervalMs: 0,
      socketHandlers: {
        phx_join: (socket, raw) => {
          const msg = JSON.parse(raw as string)
          joins.push(msg.topic)
          socket.send(phxReply(raw as string, { status: 'ok', response: {} }))
        },
        phx_leave: (socket, raw) => {
          socket.send(phxReply(raw as string, { status: 'ok', response: {} }))
        },
      },
    })

    const ch1 = testClient.client.channel('fast-1')
    const ch2 = testClient.client.channel('fast-2')
    ch1.subscribe()
    ch2.subscribe()
    await vi.waitFor(() => {
      expect(ch1.state).toBe(CHANNEL_STATES.joined)
      expect(ch2.state).toBe(CHANNEL_STATES.joined)
    })
    joins.length = 0

    testClient.mockServer.clients()[0].close({ code: 1006, reason: 'drop', wasClean: false })
    await vi.waitFor(() => {
      expect(ch1.state).toBe(CHANNEL_STATES.errored)
      expect(ch2.state).toBe(CHANNEL_STATES.errored)
    })

    testClient.client.reconnectTimer!.callback()
    await testClient.socketConnected()

    await vi.waitFor(() => expect(joins.length).toBe(2))
  })

  test('skips removed channels and cancels queued rejoins on disconnect', async () => {
    const joins: string[] = []
    testClient = setupRealtimeTest({
      rejoinBatchSize: 1,
      rejoinIntervalMs: 120,
      socketHandlers: {
        phx_join: (socket, raw) => {
          const msg = JSON.parse(raw as string)
          joins.push(msg.topic)
          socket.send(phxReply(raw as string, { status: 'ok', response: {} }))
        },
        phx_leave: (socket, raw) => {
          socket.send(phxReply(raw as string, { status: 'ok', response: {} }))
        },
      },
    })

    const ch1 = testClient.client.channel('keep-1')
    const ch2 = testClient.client.channel('drop-2')
    const ch3 = testClient.client.channel('later-3')
    ;[ch1, ch2, ch3].forEach((c) => c.subscribe())

    await vi.waitFor(() => {
      expect(ch1.state).toBe(CHANNEL_STATES.joined)
      expect(ch2.state).toBe(CHANNEL_STATES.joined)
      expect(ch3.state).toBe(CHANNEL_STATES.joined)
    })
    joins.length = 0

    testClient.mockServer.clients()[0].close({ code: 1006, reason: 'drop', wasClean: false })
    await vi.waitFor(() => expect(ch1.state).toBe(CHANNEL_STATES.errored))

    vi.spyOn(Math, 'random').mockReturnValue(0.8)
    testClient.client.reconnectTimer!.callback()
    await testClient.socketConnected()

    // Remove ch2 before its batch fires
    await testClient.client.removeChannel(ch2)

    // Let batch 1 fire (`keep-1`), skipping `drop-2`, then disconnect before `later-3`
    await vi.waitFor(() => expect(joins).toEqual(['realtime:keep-1']))
    await testClient.client.disconnect()

    await new Promise((r) => setTimeout(r, 200))
    expect(joins).toEqual(['realtime:keep-1'])
  })

  test('clamps fractional rejoinBatchSize, disables pacing on Infinity interval, ignores untracked channels, and continues after throw', async () => {
    const joins: string[] = []
    testClient = setupRealtimeTest({
      rejoinBatchSize: 0.5,
      rejoinIntervalMs: 30,
      socketHandlers: {
        phx_join: (socket, raw) => {
          const msg = JSON.parse(raw as string)
          joins.push(msg.topic)
          socket.send(phxReply(raw as string, { status: 'ok', response: {} }))
        },
      },
    })

    const ch1 = testClient.client.channel('t1')
    const ch2 = testClient.client.channel('t2')
    const ch3 = testClient.client.channel('t3')
    ;[ch1, ch2, ch3].forEach((c) => c.subscribe())
    await vi.waitFor(() => {
      expect(ch1.state).toBe(CHANNEL_STATES.joined)
      expect(ch2.state).toBe(CHANNEL_STATES.joined)
      expect(ch3.state).toBe(CHANNEL_STATES.joined)
    })
    joins.length = 0

    // Untracked channel (direct constructor) is never in client.channels
    const { default: RealtimeChannel } = await import('../src/RealtimeChannel')
    const directChannel = new RealtimeChannel('realtime:direct', { config: {} }, testClient.client)
    directChannel.subscribe()
    await vi.waitFor(() => expect(directChannel.state).toBe(CHANNEL_STATES.joined))
    joins.length = 0

    // Force throw on ch1's open rejoin so we verify ch2 & ch3 still recover
    vi.spyOn(ch1.channelAdapter, 'triggerOpenRejoin').mockImplementationOnce(() => {
      throw new Error('encode failure')
    })

    testClient.mockServer.clients()[0].close({ code: 1006, reason: 'drop', wasClean: false })
    await vi.waitFor(() => {
      expect(ch1.state).toBe(CHANNEL_STATES.errored)
      expect(directChannel.state).toBe(CHANNEL_STATES.errored)
    })

    testClient.client.reconnectTimer!.callback()
    await testClient.socketConnected()

    await vi.waitFor(() => {
      expect(joins).toContain('realtime:direct')
      expect(joins).toContain('realtime:t2')
      expect(joins).toContain('realtime:t3')
    })

    // Infinity rejoinIntervalMs disables pacing cleanly without timer warnings
    const infSetup = setupRealtimeTest({
      rejoinBatchSize: 1,
      rejoinIntervalMs: Infinity,
    })
    expect((infSetup.client as any)._rejoinIntervalMs).toBe(0)
    await infSetup.cleanup()
  })
})
