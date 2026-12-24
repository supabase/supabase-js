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

  test.each(['unsubscribe', 'removeChannel'])('keeps a replacement after %s', async (method) => {
    testSetup.cleanup()
    testSetup = setupRealtimeTest({ useFakeTimers: true, disconnectOnEmptyChannelsAfterMs: 200 })

    const oldChannel = testSetup.client.channel('topic').subscribe()
    await waitForChannelSubscribed(oldChannel)
    await oldChannel.unsubscribe()

    const onBroadcast = vi.fn()
    const replacement = testSetup.client
      .channel('topic')
      .on('broadcast', { event: 'test' }, onBroadcast)
      .subscribe()
    await waitForChannelSubscribed(replacement)
    expect(replacement.joinPush.ref).not.toBe(oldChannel.joinPush.ref)
    const disconnectSpy = vi.spyOn(testSetup.client, 'disconnect')

    if (method === 'unsubscribe') {
      await oldChannel.unsubscribe()
    } else {
      await testSetup.client.removeChannel(oldChannel)
    }

    expect(testSetup.client.getChannels()).toHaveLength(1)
    expect(testSetup.client.getChannels()[0]).toBe(replacement)
    expect(testSetup.client.socketAdapter.getSocket().channels).toEqual([
      replacement.channelAdapter.getChannel(),
    ])
    vi.advanceTimersByTime(200)
    expect(disconnectSpy).not.toHaveBeenCalled()
    expect(testSetup.client.isConnected()).toBe(true)

    const message = JSON.stringify({
      topic: replacement.topic,
      event: 'broadcast',
      payload: { event: 'test', payload: { message: 'still subscribed' } },
      join_ref: replacement.joinPush.ref,
    })
    testSetup.mockServer.emit('message', message)
    expect(onBroadcast).toHaveBeenCalledOnce()
    expect(onBroadcast.mock.calls[0][0].payload).toEqual({ message: 'still subscribed' })

    await testSetup.client.removeChannel(replacement)
    expect(testSetup.client.getChannels()).toHaveLength(0)
    vi.advanceTimersByTime(200)
    expect(disconnectSpy).toHaveBeenCalledOnce()
  })

  test('creates a fresh channel while the previous one is still leaving', async () => {
    const channel1 = testSetup.client.channel('topic').subscribe()
    await waitForChannelSubscribed(channel1)

    const removal = testSetup.client.removeChannel(channel1)
    const channel2 = testSetup.client.channel('topic')

    expect(channel2).not.toBe(channel1)
    expect(testSetup.client.getChannels()).toEqual([channel2])

    await removal

    // channel1 closing must not remove channel2, which shares its topic
    expect(testSetup.client.getChannels()).toEqual([channel2])
  })

  test('tears down a failed leave when a replacement channel exists', async () => {
    const channel1 = testSetup.client.channel('topic').subscribe()
    await waitForChannelSubscribed(channel1)
    channel1.channelAdapter.getChannel().onMessage = () => ({ status: 'error' })
    const teardown = vi.spyOn(channel1, 'teardown')

    const removal = testSetup.client.removeChannel(channel1)
    const channel2 = testSetup.client.channel('topic')

    expect(await removal).toBe('error')
    expect(teardown).toHaveBeenCalledOnce()
    expect(channel1.state).toBe('closed')
    expect(testSetup.client.socketAdapter.getSocket().channels).toEqual([
      channel2.channelAdapter.getChannel(),
    ])
    expect(testSetup.client.getChannels()).toEqual([channel2])
  })

  test('refreshes the join payload of a channel restored after a failed leave', async () => {
    const channel = testSetup.client.channel('topic').subscribe()
    await waitForChannelSubscribed(channel)
    channel.channelAdapter.getChannel().onMessage = () => ({ status: 'error' })

    const removal = testSetup.client.removeChannel(channel)
    // setAuth runs while the channel is out of the list
    await testSetup.client.setAuth('rotated-token')

    expect(await removal).toBe('error')
    expect(testSetup.client.getChannels()).toEqual([channel])
    expect(channel.channelAdapter.getChannel().joinPush.payload().access_token).toBe(
      'rotated-token'
    )
  })

  test.each([
    { private: undefined },
    { broadcast: undefined },
    { presence: undefined },
    { broadcast: { ack: undefined, self: undefined } },
    { presence: { key: undefined, enabled: undefined } },
  ])('does not warn for undefined default config values: %j', (config) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const channel = testSetup.client.channel('topic')
    expect(testSetup.client.channel('topic', { config })).toBe(channel)

    const other = testSetup.client.channel('other', { config })
    expect(testSetup.client.channel('other', { config: { private: false } })).toBe(other)
    expect(warn).not.toHaveBeenCalled()

    warn.mockRestore()
  })

  test('warns when an existing channel is requested with different params', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const channel = testSetup.client.channel('topic', { config: { private: true } })
    const again = testSetup.client.channel('topic', { config: { private: false } })

    expect(again).toBe(channel)
    expect(again.params.config.private).toBe(true)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toContain("channel('topic')")

    warn.mockRestore()
  })

  test('does not warn when an existing channel is requested with the same or no params', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    testSetup.client.channel('topic', { config: { private: true, broadcast: { self: true } } })
    testSetup.client.channel('topic', { config: { private: true, broadcast: { self: true } } })
    testSetup.client.channel('topic', {
      config: { private: true, broadcast: { self: true, ack: false } },
    })
    testSetup.client.channel('topic')
    // supabase-js passes `{ config: {} }` when the caller gives no params
    testSetup.client.channel('topic', { config: {} })

    testSetup.client.channel('other')
    testSetup.client.channel('other', { config: { broadcast: { self: false } } })
    testSetup.client.channel('other', { config: { presence: { key: '' } } })

    expect(warn).not.toHaveBeenCalled()

    warn.mockRestore()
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
