import { afterEach, describe, expect, test, vi } from 'vitest'
import RealtimeClient from '../src/RealtimeClient'

class FakeSocket {
  static made: FakeSocket[] = []
  readyState = 0
  bufferedAmount = 0
  joins = 0
  onopen: ((event: unknown) => void) | null = null
  onclose: ((event: unknown) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null

  constructor() {
    FakeSocket.made.push(this)
  }

  open() {
    this.readyState = 1
    this.onopen?.({})
  }

  send(data: string) {
    const [joinRef, ref, topic, event] = JSON.parse(data)
    if (event === 'phx_join') {
      this.joins += 1
    }
    const reply = [joinRef, ref, topic, 'phx_reply', { status: 'ok', response: {} }]
    this.onmessage?.({ data: JSON.stringify(reply) })
  }

  close() {
    if (this.readyState < 2) {
      this.readyState = 2
    }
  }

  deliverClose() {
    this.onclose?.({ code: 1006, reason: '', wasClean: false })
  }
}

describe('RealtimeClient late close after visibilitychange (#3117)', () => {
  afterEach(() => {
    FakeSocket.made = []
    vi.useRealTimers()
  })

  test('marks joined channels errored and rejoins on replacement socket when close arrives after teardown', async () => {
    FakeSocket.made = []
    const client = new RealtimeClient('wss://example.supabase.co/realtime/v1', {
      params: { apikey: 'test-key' },
      transport: FakeSocket as unknown as typeof WebSocket,
      rejoinAfterMs: () => 20,
    })

    const statuses: string[] = []
    const channel = client.channel('room')
    channel.subscribe((status) => statuses.push(status))

    await vi.waitFor(() => expect(FakeSocket.made.length).toBe(1))
    const first = FakeSocket.made[0]
    first.open()
    await vi.waitFor(() => expect(channel.state).toBe('joined'))
    expect(first.joins).toBe(1)

    // Simulate a frozen tab whose socket is already CLOSED before the close event is delivered.
    first.readyState = 3
    const socket = client.socketAdapter.getSocket() as unknown as {
      teardown: (cb?: () => void) => void
      connect: () => void
    }
    socket.teardown(() => socket.connect())
    // Late close event arrives after teardown replaced first.onclose with a no-op.
    first.deliverClose()

    await vi.waitFor(() => expect(FakeSocket.made.length).toBe(2))
    const second = FakeSocket.made[1]
    second.open()

    await vi.waitFor(() => expect(second.joins).toBe(1))
    expect(channel.state).toBe('joined')
    expect(statuses).toEqual(['SUBSCRIBED', 'CHANNEL_ERROR', 'SUBSCRIBED'])

    await client.disconnect()
  })

  test('does not emit duplicate CHANNEL_ERROR when close arrives before teardown', async () => {
    FakeSocket.made = []
    const client = new RealtimeClient('wss://example.supabase.co/realtime/v1', {
      params: { apikey: 'test-key' },
      transport: FakeSocket as unknown as typeof WebSocket,
      rejoinAfterMs: () => 20,
    })

    const statuses: string[] = []
    const channel = client.channel('room')
    channel.subscribe((status) => statuses.push(status))

    await vi.waitFor(() => expect(FakeSocket.made.length).toBe(1))
    const first = FakeSocket.made[0]
    first.open()
    await vi.waitFor(() => expect(channel.state).toBe('joined'))

    first.readyState = 3
    first.deliverClose()

    const socket = client.socketAdapter.getSocket() as unknown as {
      teardown: (cb?: () => void) => void
      connect: () => void
    }
    socket.teardown(() => socket.connect())

    await vi.waitFor(() => expect(FakeSocket.made.length).toBe(2))
    const second = FakeSocket.made[1]
    second.open()

    await vi.waitFor(() => expect(second.joins).toBe(1))
    expect(channel.state).toBe('joined')
    expect(statuses).toEqual(['SUBSCRIBED', 'CHANNEL_ERROR', 'SUBSCRIBED'])

    await client.disconnect()
  })

  test('does not emit CHANNEL_ERROR on clean disconnect', async () => {
    FakeSocket.made = []
    const client = new RealtimeClient('wss://example.supabase.co/realtime/v1', {
      params: { apikey: 'test-key' },
      transport: FakeSocket as unknown as typeof WebSocket,
      rejoinAfterMs: () => 20,
    })

    const statuses: string[] = []
    const channel = client.channel('room')
    channel.subscribe((status) => statuses.push(status))

    await vi.waitFor(() => expect(FakeSocket.made.length).toBe(1))
    const first = FakeSocket.made[0]
    first.open()
    await vi.waitFor(() => expect(channel.state).toBe('joined'))

    first.readyState = 3
    await client.disconnect()

    expect(statuses).toEqual(['SUBSCRIBED'])
    expect(statuses).not.toContain('CHANNEL_ERROR')
  })

  test('notifies all channels and runs teardown callback even when first CHANNEL_ERROR handler throws', async () => {
    FakeSocket.made = []
    const client = new RealtimeClient('wss://example.supabase.co/realtime/v1', {
      params: { apikey: 'test-key' },
      transport: FakeSocket as unknown as typeof WebSocket,
      rejoinAfterMs: () => 20,
    })

    const channel1 = client.channel('room-1')
    const channel2 = client.channel('room-2')
    const channel2Statuses: string[] = []
    let shouldThrow = true
    channel1.subscribe((status) => {
      if (status === 'CHANNEL_ERROR' && shouldThrow) {
        shouldThrow = false
        throw new Error('handler boom')
      }
    })
    channel2.subscribe((status) => {
      channel2Statuses.push(status)
    })

    await vi.waitFor(() => expect(FakeSocket.made.length).toBe(1))
    const first = FakeSocket.made[0]
    first.open()
    await vi.waitFor(() => {
      expect(channel1.state).toBe('joined')
      expect(channel2.state).toBe('joined')
    })

    first.readyState = 3
    const socket = client.socketAdapter.getSocket() as unknown as {
      teardown: (cb?: () => void) => void
      connect: () => void
    }
    const reconnectCallback = vi.fn(() => socket.connect())
    expect(() => socket.teardown(reconnectCallback)).toThrow('handler boom')
    expect(reconnectCallback).toHaveBeenCalledTimes(1)
    expect(FakeSocket.made.length).toBe(2)

    const second = FakeSocket.made[1]
    second.open()
    await vi.waitFor(() => expect(second.joins).toBe(2))
    expect(channel1.state).toBe('joined')
    expect(channel2.state).toBe('joined')
    expect(channel2Statuses).toEqual(['SUBSCRIBED', 'CHANNEL_ERROR', 'SUBSCRIBED'])

    await client.disconnect()
  })

  test('skips pending reconnect callback when CHANNEL_ERROR handler disconnects manually', async () => {
    FakeSocket.made = []
    const client = new RealtimeClient('wss://example.supabase.co/realtime/v1', {
      params: { apikey: 'test-key' },
      transport: FakeSocket as unknown as typeof WebSocket,
      rejoinAfterMs: () => 20,
    })

    const channel = client.channel('room')
    channel.subscribe((status) => {
      if (status === 'CHANNEL_ERROR') {
        void client.disconnect()
      }
    })

    await vi.waitFor(() => expect(FakeSocket.made.length).toBe(1))
    const first = FakeSocket.made[0]
    first.open()
    await vi.waitFor(() => expect(channel.state).toBe('joined'))

    first.readyState = 3
    const socket = client.socketAdapter.getSocket() as unknown as {
      teardown: (cb?: () => void) => void
      connect: () => void
    }
    const reconnectCallback = vi.fn(() => socket.connect())
    socket.teardown(reconnectCallback)

    expect(reconnectCallback).not.toHaveBeenCalled()
    expect(FakeSocket.made.length).toBe(1)
  })
})
