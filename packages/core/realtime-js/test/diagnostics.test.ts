import { tracingChannel } from 'node:diagnostics_channel'
import { describe, beforeEach, afterEach, test, expect, vi } from 'vitest'
import { REALTIME_SUBSCRIBE_STATES } from '../src/RealtimeChannel'
import type { RealtimeTracingContext } from '../src/lib/diagnostics'
import { phxReply, setupRealtimeTest, TestSetup } from './helpers/setup'

interface CapturedEvent {
  phase: 'start' | 'end' | 'asyncStart' | 'asyncEnd' | 'error'
  context: RealtimeTracingContext & { error?: unknown; result?: unknown }
}

describe('supabase:realtime diagnostics_channel', () => {
  const channel = tracingChannel('supabase:realtime')
  let events: CapturedEvent[]
  let testSetup: TestSetup | undefined
  let subscribers: {
    start: (ctx: unknown) => void
    end: (ctx: unknown) => void
    asyncStart: (ctx: unknown) => void
    asyncEnd: (ctx: unknown) => void
    error: (ctx: unknown) => void
  }

  beforeEach(() => {
    events = []
    subscribers = {
      start: (ctx) => events.push({ phase: 'start', context: { ...(ctx as any) } }),
      end: (ctx) => events.push({ phase: 'end', context: { ...(ctx as any) } }),
      asyncStart: (ctx) => events.push({ phase: 'asyncStart', context: { ...(ctx as any) } }),
      asyncEnd: (ctx) => events.push({ phase: 'asyncEnd', context: { ...(ctx as any) } }),
      error: (ctx) => events.push({ phase: 'error', context: { ...(ctx as any) } }),
    }
    channel.subscribe(subscribers)
  })

  afterEach(() => {
    channel.unsubscribe(subscribers)
    testSetup?.cleanup()
    testSetup = undefined
  })

  test('publishes join and leave lifecycle events on channel subscribe and unsubscribe', async () => {
    testSetup = setupRealtimeTest({
      socketHandlers: {
        phx_join: (socket, message) => {
          socket.send(phxReply(message as string, { status: 'ok', response: {} }))
        },
        phx_leave: (socket, message) => {
          socket.send(phxReply(message as string, { status: 'ok', response: {} }))
        },
      },
    })

    const rtChannel = testSetup.client.channel('room-1', { config: { private: true } })

    await new Promise<void>((resolve, reject) => {
      rtChannel.subscribe((status, err) => {
        if (status === REALTIME_SUBSCRIBE_STATES.SUBSCRIBED) resolve()
        else if (err) reject(err)
      })
    })
    await Promise.resolve()

    const joinEvents = events.filter((e) => e.context.operation === 'join')
    expect(joinEvents.map((e) => e.phase)).toEqual(['start', 'end', 'asyncStart', 'asyncEnd'])
    expect(joinEvents[0].context).toEqual({
      operation: 'join',
      topic: 'realtime:room-1',
      private: true,
    })
    expect(joinEvents[3].context.status).toBe('SUBSCRIBED')
    expect(joinEvents[3].context.result).toBeUndefined()

    events = []
    const leaveStatus = await rtChannel.unsubscribe()
    expect(leaveStatus).toBe('ok')

    const leaveEvents = events.filter((e) => e.context.operation === 'leave')
    expect(leaveEvents.map((e) => e.phase)).toEqual(['start', 'end', 'asyncStart', 'asyncEnd'])
    expect(leaveEvents[0].context).toEqual({
      operation: 'leave',
      topic: 'realtime:room-1',
      private: true,
    })
    expect(leaveEvents[3].context.status).toBe('ok')
    expect(leaveEvents[3].context.result).toBeUndefined()
  })

  test('publishes error event on join CHANNEL_ERROR without unhandled rejection', async () => {
    testSetup = setupRealtimeTest({
      socketHandlers: {
        phx_join: (socket, message) => {
          socket.send(
            phxReply(message as string, { status: 'error', response: { reason: 'unauthorized' } })
          )
        },
      },
    })

    const rtChannel = testSetup.client.channel('private-room')

    const status = await new Promise<REALTIME_SUBSCRIBE_STATES>((resolve) => {
      rtChannel.subscribe((s) => resolve(s))
    })
    await Promise.resolve()

    expect(status).toBe(REALTIME_SUBSCRIBE_STATES.CHANNEL_ERROR)
    const joinEvents = events.filter((e) => e.context.operation === 'join')
    expect(joinEvents.map((e) => e.phase)).toEqual([
      'start',
      'end',
      'error',
      'asyncStart',
      'asyncEnd',
    ])
    const errEvent = joinEvents.find((e) => e.phase === 'error')!
    expect(errEvent.context.status).toBe('CHANNEL_ERROR')
    expect(errEvent.context.error).toBeInstanceOf(Error)
  })

  test('publishes join TIMED_OUT when join reply times out', async () => {
    testSetup = setupRealtimeTest({
      useFakeTimers: true,
      timeout: 50,
      socketHandlers: {
        phx_join: () => {
          // Intentionally do not reply so join times out
        },
      },
    })

    const rtChannel = testSetup.client.channel('slow-room')
    const statusPromise = new Promise<REALTIME_SUBSCRIBE_STATES>((resolve) => {
      rtChannel.subscribe((s) => resolve(s), 50)
    })

    await vi.advanceTimersByTimeAsync(100)
    const status = await statusPromise
    await Promise.resolve()

    expect(status).toBe(REALTIME_SUBSCRIBE_STATES.TIMED_OUT)
    const joinEnd = events.find((e) => e.context.operation === 'join' && e.phase === 'asyncEnd')
    expect(joinEnd?.context.status).toBe('TIMED_OUT')
  })

  test('publishes auth_refresh without leaking JWT tokens', async () => {
    testSetup = setupRealtimeTest({
      accessToken: async () => 'callback-secret-jwt',
    })
    testSetup.client.channel('room-a')

    await testSetup.client.setAuth('manual-secret-jwt')

    const authEvents = events.filter((e) => e.context.operation === 'auth_refresh')
    expect(authEvents.map((e) => e.phase)).toEqual(['start', 'end', 'asyncStart', 'asyncEnd'])
    expect(authEvents[0].context).toEqual({
      operation: 'auth_refresh',
      channels: 1,
    })
    expect(JSON.stringify(authEvents)).not.toContain('manual-secret-jwt')
    expect(JSON.stringify(authEvents)).not.toContain('callback-secret-jwt')
  })

  test('publishes reconnect events when socket reconnects', async () => {
    testSetup = setupRealtimeTest()
    testSetup.client.channel('room-a')

    await (testSetup.client as any)._reconnectAuth()

    const reconnectEvents = events.filter((e) => e.context.operation === 'reconnect')
    expect(reconnectEvents.map((e) => e.phase)).toEqual(['start', 'end', 'asyncStart', 'asyncEnd'])
    expect(reconnectEvents[0].context).toEqual({
      operation: 'reconnect',
      tries: testSetup.client.reconnectTimer.tries,
      channels: 1,
    })
  })

  test('no-ops cleanly when process.getBuiltinModule is unavailable', async () => {
    const original = (process as any).getBuiltinModule
    testSetup = setupRealtimeTest()

    try {
      Object.defineProperty(process, 'getBuiltinModule', {
        value: undefined,
        configurable: true,
        writable: true,
      })
      await testSetup.client.setAuth('token-1')
      expect(events).toHaveLength(0)
    } finally {
      Object.defineProperty(process, 'getBuiltinModule', {
        value: original,
        configurable: true,
        writable: true,
      })
    }

    await testSetup.client.setAuth('token-2')
    expect(events.some((e) => e.context.operation === 'auth_refresh')).toBe(true)
  })
})
