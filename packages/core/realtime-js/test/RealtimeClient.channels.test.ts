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

describe('channel reuse, conflicting params, and leaving transitions', () => {
  test('logs warning via logger when channel() is called with conflicting options for an existing channel', () => {
    const logSpy = vi.fn()
    testSetup.cleanup()
    testSetup = setupRealtimeTest({ logger: logSpy })

    const ch1 = testSetup.client.channel('topic', { config: { private: true } })
    const ch2 = testSetup.client.channel('topic', { config: { private: false } })

    expect(ch2).toBe(ch1)
    expect(logSpy).toHaveBeenCalledWith(
      'channel',
      "Channel 'realtime:topic' already exists; ignoring new options passed to channel()",
      expect.objectContaining({
        existing: expect.objectContaining({ config: expect.objectContaining({ private: true }) }),
        ignored: { config: { private: false } },
      })
    )
  })

  test('warns via console.warn when no logger is configured and channel() receives conflicting options', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const ch1 = testSetup.client.channel('topic', { config: { broadcast: { self: false } } })
      const ch2 = testSetup.client.channel('topic', { config: { broadcast: { self: true } } })

      expect(ch2).toBe(ch1)
      expect(warnSpy).toHaveBeenCalledWith(
        "Channel 'realtime:topic' already exists; ignoring new options passed to channel()"
      )
    } finally {
      warnSpy.mockRestore()
    }
  })

  test('does not warn when calling channel() with default or matching options', () => {
    const logSpy = vi.fn()
    testSetup.cleanup()
    testSetup = setupRealtimeTest({ logger: logSpy })

    const ch1 = testSetup.client.channel('topic', { config: { broadcast: { self: true } } })
    const ch2 = testSetup.client.channel('topic')
    const ch3 = testSetup.client.channel('topic', { config: {} })
    const ch4 = testSetup.client.channel('topic', { config: { broadcast: { self: true } } })

    expect(ch2).toBe(ch1)
    expect(ch3).toBe(ch1)
    expect(ch4).toBe(ch1)
    expect(logSpy).not.toHaveBeenCalledWith(
      'channel',
      expect.stringContaining('already exists'),
      expect.anything()
    )
  })

  test('creates a new channel with new params while previous channel is leaving and preserves it when old channel closes', async () => {
    testSetup.cleanup()
    testSetup = setupRealtimeTest({ useFakeTimers: true, disconnectOnEmptyChannelsAfterMs: 200 })
    testSetup.connect()
    await testSetup.socketConnected()

    const disconnectSpy = vi.spyOn(testSetup.client, 'disconnect')
    const ch1 = testSetup.client.channel('room', { config: { private: true } })
    ch1.subscribe()
    await waitForChannelSubscribed(ch1)

    // Simulate a pending/unfinished leave leaving ch1 in 'leaving' state
    ch1.channelAdapter.getChannel().onMessage = () => ({ status: 'error' })
    await testSetup.client.removeChannel(ch1)
    expect(ch1.channelAdapter.isLeaving()).toBe(true)

    // Calling channel() for the same topic with new params while ch1 is leaving
    // should create a new channel instance rather than reusing the leaving one.
    const ch2 = testSetup.client.channel('room', { config: { broadcast: { self: true } } })
    expect(ch2).not.toBe(ch1)
    expect(ch2.params.config.broadcast?.self).toBe(true)
    expect(testSetup.client.getChannels()).toContain(ch1)
    expect(testSetup.client.getChannels()).toContain(ch2)

    // When ch1 subsequently completes close and runs _remove(ch1), ch2 must remain intact
    // and no deferred disconnect should be scheduled.
    testSetup.client._remove(ch1)

    expect(testSetup.client.getChannels()).toEqual([ch2])
    vi.advanceTimersByTime(300)
    expect(disconnectSpy).not.toHaveBeenCalled()
  })
})
