import { beforeEach, afterEach, expect, describe, test, vi } from 'vitest'
import { type TestSetup, setupRealtimeTest, waitForChannelSubscribed } from './helpers/setup'

import RealtimeChannel from '../src/RealtimeChannel'
let testSetup: TestSetup

beforeEach(() => {
  testSetup = setupRealtimeTest()
})

afterEach(() => {
  testSetup.cleanup()
})

describe('channel', () => {
  test('throws error on replay for a public channel', () => {
    expect(() => {
      testSetup.client.channel('topic', {
        config: { broadcast: { replay: { since: 0 } } },
      })
    }).toThrow(
      "tried to use replay on public channel 'realtime:topic'. It must be a private channel."
    )
  })

  test('returns channel with private channel using replay', () => {
    const channel = testSetup.client.channel('topic', {
      config: { private: true, broadcast: { replay: { since: 0 } } },
    })

    expect(channel.socket).toBe(testSetup.client)
    expect(channel.topic).toBe('realtime:topic')
    expect(channel.params).toStrictEqual({
      config: {
        broadcast: { replay: { since: 0 } },
        presence: { key: '', enabled: false },
        private: true,
      },
    })
  })

  test('returns channel with given topic and params for a private channel', () => {
    const channel = testSetup.client.channel('topic', { config: { private: true } })

    expect(channel.socket).toBe(testSetup.client)
    expect(channel.topic).toBe('realtime:topic')
    expect(channel.params).toStrictEqual({
      config: {
        broadcast: { ack: false, self: false },
        presence: { key: '', enabled: false },
        private: true,
      },
    })
  })

  test('does not repeat channels to sockets channels list', () => {
    expect(testSetup.client.getChannels().length).toBe(0)

    const channel = testSetup.client.channel('topic')
    testSetup.client.channel('topic') // should be ignored

    expect(testSetup.client.getChannels().length).toBe(1)

    const [foundChannel] = testSetup.client.channels
    expect(foundChannel).toBe(channel)
  })

  test('removes channel from phoenix-js socket', async () => {
    const channel = testSetup.client.channel('topic')

    expect(testSetup.client.getChannels().length).toBe(1)
    expect(testSetup.client.socketAdapter.getSocket().channels.length).toBe(1)

    await testSetup.client.removeChannel(channel)

    expect(testSetup.client.getChannels().length).toBe(0)
    expect(testSetup.client.socketAdapter.getSocket().channels.length).toBe(0)
  })

  test('removes all channels', async () => {
    const disconnectStub = vi.spyOn(testSetup.client, 'disconnect')

    testSetup.client.channel('chan1').subscribe()
    testSetup.client.channel('chan2').subscribe()

    expect(testSetup.client.getChannels().length).toBe(2)

    await testSetup.client.removeAllChannels()

    expect(testSetup.client.getChannels().length).toBe(0)
    expect(disconnectStub).toHaveBeenCalled()
  })

  test('removes all channels from phoenix-js socket', async () => {
    testSetup.client.channel('chan1').subscribe()
    testSetup.client.channel('chan2').subscribe()

    expect(testSetup.client.getChannels().length).toBe(2)
    expect(testSetup.client.socketAdapter.getSocket().channels.length).toBe(2)

    await testSetup.client.removeAllChannels()

    expect(testSetup.client.socketAdapter.getSocket().channels.length).toBe(0)
  })

  test('allows to create second channel with given topic after first one unsubscribed', async () => {
    const channel1 = testSetup.client.channel('topic').subscribe()
    await waitForChannelSubscribed(channel1)

    expect(testSetup.client.getChannels().length).toBe(1)
    await channel1.unsubscribe()

    expect(testSetup.client.getChannels().length).toBe(0)

    const channel2 = testSetup.client.channel('topic').subscribe()
    await waitForChannelSubscribed(channel2)

    expect(channel2).not.toBe(channel1)
  })

  test.each([
    ['ok', 'ok', 0],
    ['timeout', 'timed out', 0],
    ['error', 'error', 1],
  ])(
    'channels length should be $2 after unsubscribe returns $1',
    async (stub, status, expected) => {
      const channel = testSetup.client.channel('topic').subscribe()
      expect(testSetup.client.getChannels().length).toBe(1)
      // force channel.trigger to call bindings with custom message
      channel.channelAdapter.getChannel().onMessage = () => ({ status: stub })

      const result = await testSetup.client.removeChannel(channel)

      expect(testSetup.client.getChannels().length).toBe(expected)
      expect(result).toBe(status)
    }
  )
})

describe('removeChannel with lingerMs', () => {
  beforeEach(() => {
    testSetup.cleanup()
    testSetup = setupRealtimeTest({ useFakeTimers: true })
  })

  test('keeps the channel until lingerMs has passed, then leaves', async () => {
    const channel = testSetup.client.channel('topic')
    const unsubscribeSpy = vi.spyOn(channel, 'unsubscribe')

    const removal = testSetup.client.removeChannel(channel, { lingerMs: 200 })

    vi.advanceTimersByTime(199)
    expect(unsubscribeSpy).not.toHaveBeenCalled()
    expect(testSetup.client.getChannels()).toEqual([channel])

    vi.advanceTimersByTime(1)
    expect(await removal).toBe('ok')
    expect(unsubscribeSpy).toHaveBeenCalledOnce()
    expect(testSetup.client.getChannels().length).toBe(0)
  })

  test('channel() for the same topic cancels the removal and returns the same channel', async () => {
    const channel = testSetup.client.channel('topic')
    const unsubscribeSpy = vi.spyOn(channel, 'unsubscribe')

    const removal = testSetup.client.removeChannel(channel, { lingerMs: 200 })
    const reused = testSetup.client.channel('topic')

    expect(reused).toBe(channel)
    expect(await removal).toBe('ok')

    vi.advanceTimersByTime(500)
    expect(unsubscribeSpy).not.toHaveBeenCalled()
    expect(testSetup.client.getChannels()).toEqual([channel])
  })

  test('a remount during the linger replaces the listeners of the previous subscriber', async () => {
    const filter = { event: 'INSERT', schema: 'public', table: 'messages' } as const
    const oldChanges = vi.fn()
    const oldBroadcast = vi.fn()
    const channel = testSetup.client
      .channel('topic')
      .on('postgres_changes', filter, oldChanges)
      .on('broadcast', { event: 'ping' }, oldBroadcast)
      .subscribe()

    const removal = testSetup.client.removeChannel(channel, { lingerMs: 200 })
    const newChanges = vi.fn()
    const newBroadcast = vi.fn()
    const reused = testSetup.client
      .channel('topic')
      .on('postgres_changes', { ...filter }, newChanges)
      .on('broadcast', { event: 'ping' }, newBroadcast)
      .subscribe()

    expect(reused).toBe(channel)
    expect(await removal).toBe('ok')
    expect(channel.bindings.postgres_changes).toHaveLength(1)
    expect(channel.bindings.postgres_changes[0].callback).toBe(newChanges)
    expect(channel.bindings.broadcast).toHaveLength(1)
    expect(channel.bindings.broadcast[0].callback).toBe(newBroadcast)

    channel.channelAdapter.getChannel().trigger('broadcast', { event: 'ping', payload: {} })
    expect(newBroadcast).toHaveBeenCalledTimes(1)
    expect(oldBroadcast).not.toHaveBeenCalled()
  })

  test('a remount during the linger cannot add a new postgres_changes filter', async () => {
    const channel = testSetup.client
      .channel('topic')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'a' }, () => {})
      .subscribe()

    void testSetup.client.removeChannel(channel, { lingerMs: 200 })
    const reused = testSetup.client.channel('topic')

    expect(() =>
      reused.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'b' }, () => {})
    ).toThrow('cannot add `postgres_changes` callbacks for realtime:topic after `subscribe()`.')
  })

  test('only listeners present when the reuse began are handed over', async () => {
    const oldPing = vi.fn()
    const channel = testSetup.client
      .channel('topic')
      .on('broadcast', { event: 'ping' }, oldPing)
      .subscribe()

    void testSetup.client.removeChannel(channel, { lingerMs: 200 })
    const first = vi.fn()
    const second = vi.fn()
    const third = vi.fn()
    testSetup.client
      .channel('topic')
      .on('broadcast', { event: 'ping' }, first)
      .on('broadcast', { event: 'ping' }, second)
      .on('broadcast', { event: 'ping' }, third)
      .subscribe()

    expect(channel.bindings.broadcast).toHaveLength(3)
    channel.channelAdapter.getChannel().trigger('broadcast', { event: 'ping', payload: {} })
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
    expect(third).toHaveBeenCalledTimes(1)
    expect(oldPing).not.toHaveBeenCalled()
  })

  test('a remount can add a presence listener when the channel joined with presence enabled', async () => {
    const channel = testSetup.client
      .channel('topic', { config: { presence: { enabled: true } } })
      .subscribe()

    void testSetup.client.removeChannel(channel, { lingerMs: 200 })
    const reused = testSetup.client.channel('topic')

    expect(() => reused.on('presence', { event: 'sync' }, () => {})).not.toThrow()
    expect(channel.bindings.presence).toHaveLength(1)
  })

  test('a remount cannot add a presence listener when the channel joined without presence', async () => {
    const channel = testSetup.client.channel('topic').subscribe()

    void testSetup.client.removeChannel(channel, { lingerMs: 200 })
    const reused = testSetup.client.channel('topic')

    expect(() => reused.on('presence', { event: 'sync' }, () => {})).toThrow(
      'cannot add `presence` callbacks for realtime:topic after `subscribe()`.'
    )
  })

  test('a remount can add a presence listener after an earlier reuse dropped them all', async () => {
    const channel = testSetup.client
      .channel('topic')
      .on('presence', { event: 'sync' }, () => {})
      .subscribe()

    void testSetup.client.removeChannel(channel, { lingerMs: 200 })
    testSetup.client.channel('topic').subscribe()
    expect(channel.bindings.presence).toHaveLength(0)

    void testSetup.client.removeChannel(channel, { lingerMs: 200 })
    const reused = testSetup.client.channel('topic')

    expect(() => reused.on('presence', { event: 'join' }, () => {})).not.toThrow()
    expect(channel.bindings.presence).toHaveLength(1)
  })

  test('dropping a postgres_changes listener keeps the join reply aligned with the filters', async () => {
    const insert = { event: 'INSERT', schema: 'public', table: 'messages' } as const
    const update = { event: 'UPDATE', schema: 'public', table: 'messages' } as const
    const oldInsert = vi.fn()
    const channel = testSetup.client
      .channel('topic')
      .on('postgres_changes', insert, oldInsert)
      .on('postgres_changes', update, () => {})
    channel.subscribe()
    expect(channel.channelAdapter.isJoining()).toBe(true)

    void testSetup.client.removeChannel(channel, { lingerMs: 200 })
    const newUpdate = vi.fn()
    const status = vi.fn()
    testSetup.client.channel('topic').on('postgres_changes', update, newUpdate).subscribe(status)

    const reply = [
      { ...insert, id: 1 },
      { ...update, id: 2 },
    ]
    // The reply to the pending join, and the one to a rejoin with the same payload.
    ;(channel as any)._updatePostgresBindings(reply, status)
    ;(channel as any)._updatePostgresBindings(reply, status)
    expect(status).toHaveBeenCalledTimes(2)
    expect(status).not.toHaveBeenCalledWith('CHANNEL_ERROR', expect.anything())

    const phoenix = channel.channelAdapter.getChannel()
    const change = (type: string, id: number) => ({
      ids: [id],
      data: { schema: 'public', table: 'messages', commit_timestamp: '', type, errors: null },
    })
    phoenix.trigger('postgres_changes', change('INSERT', 1))
    phoenix.trigger('postgres_changes', change('UPDATE', 2))
    expect(oldInsert).not.toHaveBeenCalled()
    expect(newUpdate).toHaveBeenCalledTimes(1)
  })

  test('a reused channel reports later status changes to the new subscriber only', async () => {
    const oldStatus = vi.fn()
    const channel = testSetup.client.channel('topic').subscribe(oldStatus)
    await vi.waitFor(() => expect(oldStatus).toHaveBeenCalledWith('SUBSCRIBED'))
    oldStatus.mockClear()

    void testSetup.client.removeChannel(channel, { lingerMs: 200 })
    const newStatus = vi.fn()
    const reused = testSetup.client.channel('topic').subscribe(newStatus)
    expect(reused).toBe(channel)

    channel.channelAdapter.getChannel().trigger('phx_error', 'boom')

    expect(newStatus).toHaveBeenCalledWith('CHANNEL_ERROR', expect.any(Error))
    expect(newStatus).not.toHaveBeenCalledWith('SUBSCRIBED')
    expect(oldStatus).not.toHaveBeenCalled()
  })

  test('a join that completes during the reuse reports SUBSCRIBED to the new subscriber', async () => {
    const oldStatus = vi.fn()
    const channel = testSetup.client.channel('topic').subscribe(oldStatus)
    expect(channel.channelAdapter.isJoining()).toBe(true)

    void testSetup.client.removeChannel(channel, { lingerMs: 200 })
    const newStatus = vi.fn()
    testSetup.client.channel('topic').subscribe(newStatus)

    await vi.waitFor(() => expect(newStatus).toHaveBeenCalledWith('SUBSCRIBED'))
    expect(newStatus).toHaveBeenCalledTimes(1)
    expect(oldStatus).not.toHaveBeenCalled()
  })

  test('a join reply that arrives during the reuse keeps the listeners eligible', async () => {
    const filter = { event: 'INSERT', schema: 'public', table: 'messages' } as const
    const oldChanges = vi.fn()
    const channel = testSetup.client.channel('topic').on('postgres_changes', filter, oldChanges)
    channel.subscribe()

    void testSetup.client.removeChannel(channel, { lingerMs: 200 })
    const reused = testSetup.client.channel('topic')
    // The join reply copies each postgres_changes binding to add the server id.
    ;(channel as any)._updatePostgresBindings([{ ...filter, id: 7 }])

    const newChanges = vi.fn()
    expect(() => reused.on('postgres_changes', { ...filter }, newChanges)).not.toThrow()
    expect(channel.bindings.postgres_changes).toHaveLength(1)
    expect(channel.bindings.postgres_changes[0].callback).toBe(newChanges)
    expect(channel.bindings.postgres_changes[0].id).toBe(7)
  })

  test('subscribe() after a reuse drops the listeners the new subscriber did not claim', async () => {
    const oldPing = vi.fn()
    const oldPong = vi.fn()
    const channel = testSetup.client
      .channel('topic')
      .on('broadcast', { event: 'ping' }, oldPing)
      .on('broadcast', { event: 'pong' }, oldPong)
      .subscribe()

    void testSetup.client.removeChannel(channel, { lingerMs: 200 })
    const newPing = vi.fn()
    testSetup.client.channel('topic').on('broadcast', { event: 'ping' }, newPing).subscribe()

    expect(channel.bindings.broadcast).toHaveLength(1)
    const phoenix = channel.channelAdapter.getChannel()
    phoenix.trigger('broadcast', { event: 'ping', payload: {} })
    phoenix.trigger('broadcast', { event: 'pong', payload: {} })
    expect(newPing).toHaveBeenCalledTimes(1)
    expect(oldPing).not.toHaveBeenCalled()
    expect(oldPong).not.toHaveBeenCalled()
  })

  test.each(['errored', 'leaving'] as const)(
    'channel() does not reuse a lingering channel that is %s',
    async (state) => {
      const channel = testSetup.client.channel('topic').subscribe()
      const removal = testSetup.client.removeChannel(channel, { lingerMs: 200 })
      channel.channelAdapter.state = state

      const fresh = testSetup.client.channel('topic')

      expect(fresh).not.toBe(channel)
      expect(testSetup.client.getChannels()).toEqual([fresh])
      expect(['ok', 'timed out', 'error']).toContain(await removal)
      expect(testSetup.client.getChannels()).toEqual([fresh])
    }
  )

  test('channel() does not reuse a lingering channel that closed after a join', async () => {
    const channel = testSetup.client.channel('topic').subscribe()
    void testSetup.client.removeChannel(channel, { lingerMs: 200 })
    channel.channelAdapter.state = 'closed'

    const fresh = testSetup.client.channel('topic')

    expect(fresh).not.toBe(channel)
    expect(testSetup.client.getChannels()).toEqual([fresh])
  })

  test('the handover ends with the next subscribe()', async () => {
    const filter = { event: 'INSERT', schema: 'public', table: 'messages' } as const
    const channel = testSetup.client.channel('topic').on('postgres_changes', filter, () => {})
    channel.subscribe()

    void testSetup.client.removeChannel(channel, { lingerMs: 200 })
    testSetup.client.channel('topic').subscribe()

    expect(() => channel.on('postgres_changes', filter, () => {})).toThrow(
      'cannot add `postgres_changes` callbacks for realtime:topic after `subscribe()`.'
    )
  })

  test('channel() for another topic does not cancel the removal', async () => {
    const channel = testSetup.client.channel('topic')
    const removal = testSetup.client.removeChannel(channel, { lingerMs: 200 })

    testSetup.client.channel('other')
    vi.advanceTimersByTime(200)

    expect(await removal).toBe('ok')
    expect(testSetup.client.getChannels().map((c) => c.topic)).toEqual(['realtime:other'])
  })

  test('a second removeChannel without lingerMs leaves at once', async () => {
    const channel = testSetup.client.channel('topic')
    const unsubscribeSpy = vi.spyOn(channel, 'unsubscribe')

    const lingering = testSetup.client.removeChannel(channel, { lingerMs: 200 })
    const immediate = testSetup.client.removeChannel(channel)

    expect(await immediate).toBe('ok')
    expect(await lingering).toBe('ok')
    expect(unsubscribeSpy).toHaveBeenCalledOnce()
    expect(testSetup.client.getChannels().length).toBe(0)

    vi.advanceTimersByTime(500)
    expect(unsubscribeSpy).toHaveBeenCalledOnce()
  })

  test('a second removeChannel with lingerMs returns the pending removal', async () => {
    const channel = testSetup.client.channel('topic')
    const unsubscribeSpy = vi.spyOn(channel, 'unsubscribe')

    const first = testSetup.client.removeChannel(channel, { lingerMs: 200 })
    const second = testSetup.client.removeChannel(channel, { lingerMs: 1000 })

    vi.advanceTimersByTime(200)
    expect(await first).toBe('ok')
    expect(await second).toBe('ok')
    expect(unsubscribeSpy).toHaveBeenCalledOnce()
  })

  test('removeAllChannels settles a pending removal', async () => {
    const channel = testSetup.client.channel('topic')
    const unsubscribeSpy = vi.spyOn(channel, 'unsubscribe')

    const removal = testSetup.client.removeChannel(channel, { lingerMs: 200 })
    await testSetup.client.removeAllChannels()

    expect(await removal).toBe('ok')
    vi.advanceTimersByTime(500)
    expect(unsubscribeSpy).toHaveBeenCalledOnce()
  })

  test('channel.unsubscribe() during the linger settles the removal', async () => {
    testSetup.connect()
    await testSetup.socketConnected()
    const channel = testSetup.client.channel('topic').subscribe()
    await waitForChannelSubscribed(channel)

    const removal = testSetup.client.removeChannel(channel, { lingerMs: 200 })
    await channel.unsubscribe()

    expect(await removal).toBe('ok')
    expect(testSetup.client.getChannels().length).toBe(0)
  })

  test('the channel does not schedule an empty-channels disconnect while it lingers', async () => {
    testSetup.cleanup()
    testSetup = setupRealtimeTest({ useFakeTimers: true, disconnectOnEmptyChannelsAfterMs: 100 })
    const disconnectSpy = vi.spyOn(testSetup.client, 'disconnect')

    const channel = testSetup.client.channel('topic')
    const removal = testSetup.client.removeChannel(channel, { lingerMs: 200 })

    vi.advanceTimersByTime(150)
    expect(disconnectSpy).not.toHaveBeenCalled()

    vi.advanceTimersByTime(50)
    await removal
    vi.advanceTimersByTime(100)
    expect(disconnectSpy).toHaveBeenCalledOnce()
  })
})

describe('deferred disconnect', () => {
  test('does not disconnect immediately when last channel removed via removeChannel', async () => {
    testSetup.cleanup()
    testSetup = setupRealtimeTest({ useFakeTimers: true })
    const disconnectSpy = vi.spyOn(testSetup.client, 'disconnect')

    const channel = testSetup.client.channel('topic')
    await testSetup.client.removeChannel(channel)

    expect(disconnectSpy).not.toHaveBeenCalled()
  })

  test('disconnects after disconnectOnEmptyChannelsAfterMs when channels stay empty', async () => {
    testSetup.cleanup()
    testSetup = setupRealtimeTest({ useFakeTimers: true, disconnectOnEmptyChannelsAfterMs: 200 })
    const disconnectSpy = vi.spyOn(testSetup.client, 'disconnect')

    const channel = testSetup.client.channel('topic')
    await testSetup.client.removeChannel(channel)

    expect(disconnectSpy).not.toHaveBeenCalled()
    vi.advanceTimersByTime(200)
    expect(disconnectSpy).toHaveBeenCalledOnce()
  })

  test('cancels pending disconnect when a new channel is created before timer fires', async () => {
    testSetup.cleanup()
    testSetup = setupRealtimeTest({ useFakeTimers: true, disconnectOnEmptyChannelsAfterMs: 200 })
    const disconnectSpy = vi.spyOn(testSetup.client, 'disconnect')

    const channel = testSetup.client.channel('topic')
    await testSetup.client.removeChannel(channel)

    // Create new channel before timer fires
    testSetup.client.channel('new-topic')

    vi.advanceTimersByTime(300)
    expect(disconnectSpy).not.toHaveBeenCalled()
  })

  test('direct channel.unsubscribe() also triggers deferred disconnect', async () => {
    testSetup.cleanup()
    testSetup = setupRealtimeTest({ useFakeTimers: true, disconnectOnEmptyChannelsAfterMs: 200 })
    testSetup.connect()
    await testSetup.socketConnected()

    const disconnectSpy = vi.spyOn(testSetup.client, 'disconnect')
    const channel = testSetup.client.channel('topic')
    channel.subscribe()
    await waitForChannelSubscribed(channel)

    await channel.unsubscribe()

    expect(disconnectSpy).not.toHaveBeenCalled()
    vi.advanceTimersByTime(200)
    expect(disconnectSpy).toHaveBeenCalledOnce()
  })

  test('disconnectOnEmptyChannelsAfterMs: 0 disconnects immediately', async () => {
    testSetup.cleanup()
    testSetup = setupRealtimeTest({ disconnectOnEmptyChannelsAfterMs: 0 })
    const disconnectSpy = vi.spyOn(testSetup.client, 'disconnect')

    const channel = testSetup.client.channel('topic')
    await testSetup.client.removeChannel(channel)

    expect(disconnectSpy).toHaveBeenCalledOnce()
  })

  test('removeAllChannels still disconnects immediately', async () => {
    testSetup.cleanup()
    testSetup = setupRealtimeTest({ useFakeTimers: true, disconnectOnEmptyChannelsAfterMs: 200 })
    const disconnectSpy = vi.spyOn(testSetup.client, 'disconnect')

    testSetup.client.channel('chan1').subscribe()
    testSetup.client.channel('chan2').subscribe()

    await testSetup.client.removeAllChannels()

    expect(disconnectSpy).toHaveBeenCalledOnce()
  })
})

describe('leaveOpenTopic', () => {
  test('enforces client to subscribe to unique topics', async () => {
    const logSpy = vi.fn()
    testSetup.cleanup()
    testSetup = setupRealtimeTest({
      logger: logSpy,
    })
    testSetup.connect()
    await testSetup.socketConnected()
    const channel1 = new RealtimeChannel('realtime:topic', { config: {} }, testSetup.client)
    const channel2 = new RealtimeChannel('realtime:topic', { config: {} }, testSetup.client)
    channel1.subscribe()
    channel2.subscribe()

    expect(logSpy).toHaveBeenCalledWith(
      'transport',
      'leaving duplicate topic "realtime:topic"',
      undefined
    )

    expect(testSetup.client.socketAdapter.getSocket().channels.length).toBe(1)
    expect(testSetup.client.socketAdapter.getSocket().channels[0].topic).toBe('realtime:topic')
  })
})
