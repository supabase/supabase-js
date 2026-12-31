import { runInNewContext } from 'node:vm'
import assert from 'assert'
import { describe, test, beforeEach, afterEach, vi, expect } from 'vitest'
import RealtimeChannel from '../src/RealtimeChannel'
import {
  DEFAULT_API_KEY,
  setupRealtimeTest,
  waitForChannelSubscribed,
  type TestSetup,
} from './helpers/setup'
import { VSN_1_0_0 } from '../src/lib/constants'
let testSetup: TestSetup

describe('on', () => {
  let channel: RealtimeChannel

  beforeEach(() => {
    testSetup = setupRealtimeTest()
    channel = testSetup.client.channel('some-channel')
  })

  afterEach(() => {
    channel.unsubscribe()
    testSetup.cleanup()
  })

  describe('Broadcast event filtering', () => {
    test('sets up callback for broadcast', () => {
      const spy = vi.fn()

      channel.channelAdapter.getChannel().trigger('broadcast', '*')
      expect(spy).not.toHaveBeenCalled()
      channel.on('broadcast', { event: '*' }, spy)

      channel.channelAdapter.getChannel().trigger('broadcast', '*')

      expect(spy).toHaveBeenCalled()
    })

    test('should filter broadcast events by exact event name', () => {
      let testEventCount = 0
      let otherEventCount = 0
      let wildcardEventCount = 0

      channel.on('broadcast', { event: 'test-event' }, () => {
        testEventCount++
      })

      channel.on('broadcast', { event: 'other-event' }, () => {
        otherEventCount++
      })

      channel.on('broadcast', { event: '*' }, () => {
        wildcardEventCount++
      })

      // Trigger exact match
      channel.channelAdapter.getChannel().trigger('broadcast', {
        type: 'broadcast',
        event: 'test-event',
        payload: { data: 'test' },
      })

      // Trigger non-match
      channel.channelAdapter.getChannel().trigger('broadcast', {
        type: 'broadcast',
        event: 'other-event',
        payload: { data: 'test' },
      })

      assert.equal(testEventCount, 1)
      assert.equal(otherEventCount, 1)
      assert.equal(wildcardEventCount, 2)
    })

    test('should handle wildcard broadcast events', () => {
      let wildcardEventCount = 0

      channel.on('broadcast', { event: '*' }, () => {
        wildcardEventCount++
      })

      // Trigger various broadcast events
      channel.channelAdapter.getChannel().trigger('broadcast', {
        type: 'broadcast',
        event: 'event-1',
        payload: { data: 'test' },
      })

      channel.channelAdapter.getChannel().trigger('broadcast', {
        type: 'broadcast',
        event: 'event-2',
        payload: { data: 'test' },
      })

      assert.equal(wildcardEventCount, 2)
    })

    test('should handle multiple listeners for same event', () => {
      let listener1Count = 0
      let listener2Count = 0

      channel.on('broadcast', { event: 'shared-event' }, () => {
        listener1Count++
      })

      channel.on('broadcast', { event: 'shared-event' }, () => {
        listener2Count++
      })

      channel.channelAdapter.getChannel().trigger('broadcast', {
        type: 'broadcast',
        event: 'shared-event',
        payload: { data: 'test' },
      })

      assert.equal(listener1Count, 1)
      assert.equal(listener2Count, 1)
    })

    test('other event callbacks are ignored', () => {
      const spy = vi.fn()
      const ignoredSpy = vi.fn()

      channel.channelAdapter.getChannel().trigger('broadcast', { event: 'test' })

      expect(ignoredSpy).not.toHaveBeenCalled()
      channel.on('broadcast', { event: 'test' }, spy)
      channel.on('broadcast', { event: 'ignore' }, ignoredSpy)

      channel.channelAdapter.getChannel().trigger('broadcast', { event: 'test' })

      expect(ignoredSpy).not.toHaveBeenCalled()
    })
  })

  describe('System event filtering', () => {
    test('should handle system events', () => {
      let systemEventCount = 0

      channel.on('system', {}, (payload) => {
        systemEventCount++
        expect(payload)
      })

      channel.channelAdapter.getChannel().trigger('system', {
        type: 'system',
        event: 'status',
        payload: { status: 'connected' },
      })

      assert.equal(systemEventCount, 1)
    })
  })
})

describe('copyBindings', () => {
  let firstChannel: RealtimeChannel
  let secondChannel: RealtimeChannel

  beforeEach(() => {
    testSetup = setupRealtimeTest()
    firstChannel = testSetup.client.channel('test')
    secondChannel = testSetup.client.channel('test-copy')
  })

  afterEach(() => {
    firstChannel.unsubscribe()
    secondChannel.unsubscribe()
    testSetup.cleanup()
  })

  test('throws if channel is subscribed', () => {
    secondChannel.subscribe()
    waitForChannelSubscribed(secondChannel)
    expect(() => secondChannel.copyBindings(firstChannel)).toThrow(
      /cannot copy bindings into joined channel/
    )
  })

  test('copies broadcast bindings', () => {
    const callback = vi.fn()
    firstChannel.on('broadcast', { event: 'test' }, callback)

    secondChannel.copyBindings(firstChannel)

    expect(secondChannel.bindings.broadcast.length).toBe(1)
    expect(secondChannel.bindings.broadcast[0].filter).toEqual({ event: 'test' })

    secondChannel.channelAdapter.getChannel().trigger('broadcast', { event: 'test' })
    expect(callback).toHaveBeenCalled()
  })

  test('copies presence bindings', () => {
    const callback = vi.fn()
    firstChannel.on('presence', { event: 'sync' }, callback)

    secondChannel.copyBindings(firstChannel)

    expect(secondChannel.bindings.presence.length).toBe(1)
    expect(secondChannel.bindings.presence[0].filter).toEqual({ event: 'sync' })

    secondChannel.channelAdapter.getChannel().trigger('presence', { event: 'sync' })
    expect(callback).toHaveBeenCalled()
  })

  test('copies postgres_changes bindings', () => {
    const callback = vi.fn()
    const filter = { event: 'INSERT' as const, schema: 'public' }
    firstChannel.on('postgres_changes', filter, callback)

    secondChannel.copyBindings(firstChannel)

    expect(secondChannel.bindings.postgres_changes.length).toBe(1)
    expect(secondChannel.bindings.postgres_changes[0].filter).toEqual(filter)

    secondChannel.channelAdapter.getChannel().trigger('postgres_changes', { event: 'INSERT' })
    expect(callback).toHaveBeenCalled()
  })

  test('copies system bindings', () => {
    const callback = vi.fn()
    firstChannel.on('system', {}, callback)

    secondChannel.copyBindings(firstChannel)

    expect(secondChannel.bindings.system.length).toBe(1)
    expect(secondChannel.bindings.system[0].filter).toEqual({})

    secondChannel.channelAdapter.getChannel().trigger('system', { status: 'ok' })
    expect(callback).toHaveBeenCalled()
  })

  test('copies bindings from unsubscribed channel to new channel with same topic', async () => {
    secondChannel.unsubscribe()

    const callback = vi.fn()
    firstChannel.on('broadcast', { event: 'test' }, callback)

    firstChannel.subscribe()
    await waitForChannelSubscribed(firstChannel)
    await firstChannel.unsubscribe()

    secondChannel = testSetup.client.channel('test')
    secondChannel.copyBindings(firstChannel)

    secondChannel.subscribe()
    await waitForChannelSubscribed(secondChannel)

    secondChannel.channelAdapter.getChannel().trigger('broadcast', { event: 'test' })
    expect(callback).toHaveBeenCalled()
  })
})

describe('trigger', () => {
  let channel: RealtimeChannel

  beforeEach(() => {
    testSetup = setupRealtimeTest()
    channel = testSetup.client.channel('some-channel')
  })

  afterEach(() => {
    channel.unsubscribe()
    testSetup.cleanup()
  })

  test('triggers when type is broadcast', () => {
    const spy = vi.fn()

    channel.on('broadcast', { event: '*' }, spy)
    channel.on('broadcast', { event: 'test' }, spy)

    channel.channelAdapter.getChannel().trigger('broadcast', { event: 'test', id: '123' }, '1')

    expect(spy).toHaveBeenCalledTimes(2)
    expect(spy).toHaveBeenCalledWith({ event: 'test', id: '123' }, '1', undefined)
  })

  test('triggers when type is presence', () => {
    const spy = vi.fn()

    channel.on('presence', { event: 'sync' }, spy)
    channel.on('presence', { event: 'join' }, spy)
    channel.on('presence', { event: 'leave' }, spy)

    channel.channelAdapter.getChannel().trigger('presence', { event: 'sync' }, '1')
    channel.channelAdapter.getChannel().trigger('presence', { event: 'join' }, '2')
    channel.channelAdapter.getChannel().trigger('presence', { event: 'leave' }, '3')

    expect(spy).toHaveBeenCalledTimes(3)
  })
})

describe('send', () => {
  describe('WebSocket connection scenarios', () => {
    beforeEach(async () => {
      const fetchStub = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        body: { cancel: vi.fn() },
      })

      testSetup = setupRealtimeTest({ fetch: fetchStub as unknown as typeof fetch })
      testSetup.connect()
      await testSetup.socketConnected()
    })

    afterEach(() => {
      testSetup.cleanup()
    })

    test('sends message via ws conn when subscribed to channel', () => {
      const new_channel = testSetup.client.channel('topic', {
        config: { private: true },
      })
      const pushStub = vi.spyOn(new_channel.channelAdapter.getChannel(), 'push')

      // Set up channel as successfully subscribed by directly setting state
      new_channel.subscribe()
      new_channel.state = 'joined' // Mock joined state

      // Now test send functionality
      new_channel.send({ type: 'broadcast', event: 'test' })

      expect(pushStub).toHaveBeenCalledTimes(1)
      expect(pushStub).toHaveBeenCalledWith(
        'broadcast',
        { type: 'broadcast', event: 'test' },
        10000
      )
    })

    test('cannot send via ws conn when subscription times out', () => {
      const new_channel = testSetup.client.channel('topic', {
        config: { private: true },
      })
      const pushStub = vi.spyOn(new_channel.channelAdapter.getChannel(), 'push')

      // Set up channel as not subscribed (closed state)
      new_channel.subscribe()
      new_channel.state = 'closed' // Mock failed/timeout state

      // Try to send - should fallback to HTTP or fail
      new_channel.send({ type: 'broadcast', event: 'test' })

      // Should not use _push for WebSocket when not connected/joined
      expect(pushStub).toHaveBeenCalledTimes(0)
    })

    describe('persist', () => {
      const joinedChannel = (config: { private: boolean }) => {
        const channel = testSetup.client.channel('topic', { config })
        const pushStub = vi.spyOn(channel.channelAdapter.getChannel(), 'push')
        channel.subscribe()
        channel.state = 'joined'
        return { channel, pushStub }
      }

      test.each([true, { ttl: 1 }, { ttl: 259200 }])(
        'pushes persist %o on a private channel',
        async (persist) => {
          const { channel, pushStub } = joinedChannel({ private: true })

          const result = await channel.send({ type: 'broadcast', event: 'test', persist })

          expect(result).toBe('ok')
          expect(pushStub).toHaveBeenCalledTimes(1)
        }
      )

      test('returns error without pushing on a public channel', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
        const { channel, pushStub } = joinedChannel({ private: false })

        const result = await channel.send({ type: 'broadcast', event: 'test', persist: true })

        expect(result).toBe('error')
        expect(pushStub).not.toHaveBeenCalled()
        expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('on a public channel'))
        errorSpy.mockRestore()
      })

      test('pushes persist: false on a public channel', async () => {
        const { channel, pushStub } = joinedChannel({ private: false })

        const result = await channel.send({ type: 'broadcast', event: 'test', persist: false })

        expect(result).toBe('ok')
        expect(pushStub).toHaveBeenCalledTimes(1)
      })

      test.each([0, 259201, 1.5])('pushes ttl %s for the server to check', async (ttl) => {
        const { channel, pushStub } = joinedChannel({ private: true })

        await channel.send({ type: 'broadcast', event: 'test', persist: { ttl } })

        expect(pushStub).toHaveBeenCalledTimes(1)
      })

      describe('with ack', () => {
        // A push that answers `status` with `response`, like the server's phx_reply.
        const ackedChannel = (status: string, response: Record<string, any> = {}) => {
          const channel = testSetup.client.channel('topic', {
            config: { private: true, broadcast: { ack: true } },
          })
          const push: any = {
            receive: (s: string, callback: (response: any) => void) => {
              if (s === status) callback(response)
              return push
            },
          }
          vi.spyOn(channel.channelAdapter.getChannel(), 'push').mockReturnValue(push)
          channel.subscribe()
          channel.state = 'joined'
          return channel
        }

        test.each(['persistence_unauthorized', 'persistence_failed', 'persistence_invalid_ttl'])(
          'returns the server error code %s',
          async (code) => {
            const channel = ackedChannel('error', { error: code })

            const result = await channel.send({ type: 'broadcast', event: 'test', persist: true })

            expect(result).toBe(code)
          }
        )

        test('returns error for an error reply without persist', async () => {
          const channel = ackedChannel('error', { error: 'unauthorized' })

          const result = await channel.send({ type: 'broadcast', event: 'test' })

          expect(result).toBe('error')
        })

        test('returns error for an error reply without a code', async () => {
          const channel = ackedChannel('error')

          const result = await channel.send({ type: 'broadcast', event: 'test', persist: true })

          expect(result).toBe('error')
        })

        test('returns ok when the message is stored', async () => {
          const channel = ackedChannel('ok', { id: crypto.randomUUID() })

          const result = await channel.send({ type: 'broadcast', event: 'test', persist: true })

          expect(result).toBe('ok')
        })
      })

      test('returns error without pushing on protocol 1.0.0', async () => {
        testSetup.cleanup()
        testSetup = setupRealtimeTest({ vsn: VSN_1_0_0 })
        testSetup.connect()
        await testSetup.socketConnected()
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
        const { channel, pushStub } = joinedChannel({ private: true })

        const result = await channel.send({ type: 'broadcast', event: 'test', persist: true })

        expect(result).toBe('error')
        expect(pushStub).not.toHaveBeenCalled()
        expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('protocol 1.0.0'))
        errorSpy.mockRestore()
      })
    })
  })

  describe('HTTP fallback scenarios', () => {
    afterEach(() => {
      testSetup.cleanup()
    })

    test.each([
      {
        description: 'without access token',
        accessToken: undefined,
        expectedAuth: undefined,
      },
      {
        description: 'with access token',
        accessToken: () => Promise.resolve('access_token_123'),
        expectedAuth: 'Bearer access_token_123',
      },
    ])(
      'sends message via HTTP when not subscribed ($description)',
      async ({ accessToken, expectedAuth }) => {
        const fetchStub = vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          body: { cancel: vi.fn() },
        })

        testSetup = setupRealtimeTest({
          fetch: fetchStub as unknown as typeof fetch,
          ...(accessToken && { accessToken }),
        })

        await testSetup.client.setAuth()

        const channel = testSetup.client.channel('topic', {
          config: { private: true },
        })

        const expectedHeaders: Record<string, string> = {
          apikey: DEFAULT_API_KEY,
          'Content-Type': 'application/json',
        }
        if (expectedAuth) {
          expectedHeaders['Authorization'] = expectedAuth
        }

        const expectedBody = {
          method: 'POST',
          headers: expectedHeaders,
          body: '{"messages":[{"topic":"topic","event":"test","private":true}]}',
          signal: expect.any(AbortSignal),
        }

        const expectedUrl = testSetup.realtimeUrl.replace('wss', 'https').concat('/api/broadcast')

        const res = await channel.send({
          type: 'broadcast',
          event: 'test',
        })

        assert.equal(res, 'ok')
        expect(fetchStub).toHaveBeenCalledTimes(1)
        expect(fetchStub).toHaveBeenCalledWith(expectedUrl, expectedBody)
        const response = await fetchStub.mock.results[0].value
        expect(response.body.cancel).toHaveBeenCalledTimes(1)
      }
    )

    test.each([
      { description: 'ArrayBuffer', payload: new Uint8Array([1, 2, 3]).buffer },
      {
        description: 'ArrayBuffer from another realm',
        payload: runInNewContext('new Uint8Array([1, 2, 3]).buffer'),
      },
    ])('sends the bytes when not subscribed: $description', async ({ payload }) => {
      const fetchStub = vi.fn().mockResolvedValue({ status: 202 })
      testSetup = setupRealtimeTest({ fetch: fetchStub as unknown as typeof fetch })
      const channel = testSetup.client.channel('topic')

      const res = await channel.send({ type: 'broadcast', event: 'test', payload })

      expect(res).toBe('ok')
      expect(fetchStub).toHaveBeenCalledTimes(1)
      const [url, options] = fetchStub.mock.calls[0]
      expect(url).toBe(
        testSetup.realtimeUrl.replace('wss', 'https').concat('/api/broadcast/topic/events/test')
      )
      expect(options.headers['Content-Type']).toBe('application/octet-stream')
      expect(options.body).toEqual(new Uint8Array([1, 2, 3]))
    })

    // The WebSocket sends a view as JSON, and subscribers need the same payload from both.
    test.each([
      { description: 'Uint8Array', payload: new Uint8Array([1, 2]), expected: { 0: 1, 1: 2 } },
      { description: 'DataView', payload: new DataView(new ArrayBuffer(2)), expected: {} },
    ])('sends a $description as JSON when not subscribed', async ({ payload, expected }) => {
      const fetchStub = vi.fn().mockResolvedValue({ ok: true, status: 202 })
      testSetup = setupRealtimeTest({ fetch: fetchStub as unknown as typeof fetch })
      const channel = testSetup.client.channel('topic')

      const res = await channel.send({ type: 'broadcast', event: 'test', payload })

      expect(res).toBe('ok')
      expect(fetchStub).toHaveBeenCalledTimes(1)
      const [url, options] = fetchStub.mock.calls[0]
      expect(url).toBe(testSetup.realtimeUrl.replace('wss', 'https').concat('/api/broadcast'))
      expect(options.headers['Content-Type']).toBe('application/json')
      expect(JSON.parse(options.body).messages[0].payload).toEqual(expected)
    })

    test('sends the bytes as they were when send() was called', async () => {
      const fetchStub = vi.fn().mockResolvedValue({ status: 202 })
      testSetup = setupRealtimeTest({ fetch: fetchStub as unknown as typeof fetch })
      const channel = testSetup.client.channel('topic')
      const bytes = new Uint8Array([1, 2, 3])

      const sent = channel.send({ type: 'broadcast', event: 'test', payload: bytes.buffer })
      bytes.fill(9)
      await sent

      expect(fetchStub.mock.calls[0][1].body).toEqual(new Uint8Array([1, 2, 3]))
    })

    test('keeps a binary payload on the private channel', async () => {
      const fetchStub = vi.fn().mockResolvedValue({ status: 202 })
      testSetup = setupRealtimeTest({ fetch: fetchStub as unknown as typeof fetch })
      const channel = testSetup.client.channel('topic', { config: { private: true } })

      await channel.send({ type: 'broadcast', event: 'test', payload: new ArrayBuffer(1) })

      expect(new URL(fetchStub.mock.calls[0][0]).searchParams.get('private')).toBe('true')
    })

    test('leaves the socket connection params out of the request URL', async () => {
      const fetchStub = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        body: { cancel: vi.fn() },
      })
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      testSetup = setupRealtimeTest({
        fetch: fetchStub as unknown as typeof fetch,
        logLevel: 'info',
        params: { apikey: 'secret-key', eventsPerSecond: 10 },
      })
      const channel = testSetup.client.channel('topic')

      await channel.send({ type: 'broadcast', event: 'test' })

      const [url, options] = fetchStub.mock.calls[0]
      expect(url).toBe(`https://${testSetup.projectRef}/api/broadcast`)
      expect(options.headers.apikey).toBe('secret-key')

      warnSpy.mockRestore()
    })

    test('warns via console.warn when no custom logger is configured', async () => {
      const fetchStub = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        body: { cancel: vi.fn() },
      })
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      testSetup = setupRealtimeTest({ fetch: fetchStub as unknown as typeof fetch })
      const channel = testSetup.client.channel('topic', { config: { private: true } })

      await channel.send({ type: 'broadcast', event: 'test' })

      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('httpSend()'))

      warnSpy.mockRestore()
    })

    test('routes the fallback warning through a custom logger instead of console.warn', async () => {
      const fetchStub = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        body: { cancel: vi.fn() },
      })
      const loggerStub = vi.fn()
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      testSetup = setupRealtimeTest({
        fetch: fetchStub as unknown as typeof fetch,
        logger: loggerStub,
      })
      const channel = testSetup.client.channel('topic', { config: { private: true } })

      await channel.send({ type: 'broadcast', event: 'test' })

      expect(loggerStub).toHaveBeenCalledTimes(1)
      const [kind, message] = loggerStub.mock.calls[0]
      expect(kind).toBe('channel')
      expect(message).toContain('httpSend()')
      expect(warnSpy).not.toHaveBeenCalled()

      warnSpy.mockRestore()
    })
  })

  describe('Error handling scenarios', () => {
    test('handles HTTP request AbortError', async () => {
      const fetchStub = vi.fn().mockRejectedValue(new Error('AbortError'))
      fetchStub.mockRejectedValue(
        Object.assign(new Error('Request aborted'), { name: 'AbortError' })
      )

      testSetup = setupRealtimeTest({
        fetch: fetchStub as unknown as typeof fetch,
        params: { apikey: 'abc123' },
      })
      const channel = testSetup.client.channel('topic')

      const result = await channel.send({
        type: 'broadcast',
        event: 'test',
      })

      expect(result).toBe('timed out')
    })

    test('handles HTTP request general error', async () => {
      const fetchStub = vi.fn().mockRejectedValue(new Error('Network error'))

      testSetup = setupRealtimeTest({
        fetch: fetchStub as unknown as typeof fetch,
        params: { apikey: 'abc123' },
      })
      const channel = testSetup.client.channel('topic')

      const result = await channel.send({
        type: 'broadcast',
        event: 'test',
      })

      expect(result).toBe('error')
    })

    test('handles HTTP response not ok', async () => {
      const fetchStub = vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        body: { cancel: vi.fn() },
      })

      testSetup = setupRealtimeTest({
        fetch: fetchStub as unknown as typeof fetch,
        params: { apikey: 'abc123' },
      })
      const channel = testSetup.client.channel('topic')

      const result = await channel.send({
        type: 'broadcast',
        event: 'test',
      })

      expect(result).toBe('error')
    })

    test.each([404, 413])('returns error for a binary payload refused with %s', async (status) => {
      const fetchStub = vi.fn().mockResolvedValue(new Response('{}', { status }))
      testSetup = setupRealtimeTest({ fetch: fetchStub as unknown as typeof fetch })
      const channel = testSetup.client.channel('topic')

      const result = await channel.send({
        type: 'broadcast',
        event: 'test',
        payload: new ArrayBuffer(1),
      })

      expect(result).toBe('error')
    })

    test('returns error for a detached ArrayBuffer', async () => {
      const fetchStub = vi.fn()
      testSetup = setupRealtimeTest({ fetch: fetchStub as unknown as typeof fetch })
      const channel = testSetup.client.channel('topic')
      const buffer = new ArrayBuffer(1)
      structuredClone(buffer, { transfer: [buffer] })

      const result = await channel.send({ type: 'broadcast', event: 'test', payload: buffer })

      expect(result).toBe('error')
      expect(fetchStub).not.toHaveBeenCalled()
    })

    test.each([
      { description: 'JSON', payload: { data: 'test' } },
      { description: 'binary', payload: new ArrayBuffer(1) },
    ])(
      'returns timed out for a $description payload past the timeout option',
      async ({ payload }) => {
        const fetchStub = vi.fn(
          (_url: string, { signal }: RequestInit) =>
            new Promise((_resolve, reject) => {
              signal!.addEventListener('abort', () => reject(signal!.reason))
            })
        )
        testSetup = setupRealtimeTest({ fetch: fetchStub as unknown as typeof fetch })
        const channel = testSetup.client.channel('topic')

        const result = await channel.send(
          { type: 'broadcast', event: 'test', payload },
          { timeout: 10 }
        )

        expect(result).toBe('timed out')
      }
    )

    test.each([
      {
        description: 'accepted',
        fetchResult: () => Promise.resolve(new Response(null, { status: 202 })),
      },
      { description: 'failed', fetchResult: () => Promise.reject(new Error('Network error')) },
    ])('clears the timer when the request is $description', async ({ fetchResult }) => {
      vi.useFakeTimers()
      try {
        const fetchStub = vi.fn((_url: string, _options: RequestInit) => fetchResult())
        testSetup = setupRealtimeTest({ fetch: fetchStub as unknown as typeof fetch })
        const channel = testSetup.client.channel('topic')
        const message = { type: 'broadcast' as const, event: 'test' }

        await channel.send({ ...message, payload: {} }, { timeout: 10 })
        await channel.send({ ...message, payload: new ArrayBuffer(1) }, { timeout: 10 })
        vi.advanceTimersByTime(10)

        expect(fetchStub.mock.calls.map(([, { signal }]) => signal!.aborted)).toEqual([
          false,
          false,
        ])
      } finally {
        vi.useRealTimers()
      }
    })

    test.each([
      { description: 'console.error', logger: undefined },
      { description: 'a custom logger', logger: vi.fn() },
    ])('logs why a binary payload was not sent with $description', async ({ logger }) => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
      const fetchStub = vi.fn().mockResolvedValue({ status: 404 })
      testSetup = setupRealtimeTest({ fetch: fetchStub as unknown as typeof fetch, logger })
      const channel = testSetup.client.channel('topic')

      const result = await channel.send({
        type: 'broadcast',
        event: 'test',
        payload: new ArrayBuffer(1),
      })

      expect(result).toBe('error')
      const reason = expect.stringContaining('requires Realtime server v2.97.0')
      if (logger) {
        expect(logger).toHaveBeenCalledWith('channel', reason, undefined)
        expect(consoleError).not.toHaveBeenCalled()
      } else {
        expect(consoleError).toHaveBeenCalledWith(reason)
      }
      consoleError.mockRestore()
    })

    test('stops reading a stalled error body at the timeout', async () => {
      const fetchStub = vi.fn(async (_url: string, { signal }: RequestInit) => {
        const body = new ReadableStream({
          start(controller) {
            signal!.addEventListener('abort', () => controller.error(signal!.reason))
          },
        })
        return new Response(body, { status: 413 })
      })
      testSetup = setupRealtimeTest({ fetch: fetchStub as unknown as typeof fetch })
      const channel = testSetup.client.channel('topic')

      const result = await channel.send(
        { type: 'broadcast', event: 'test', payload: new ArrayBuffer(1) },
        { timeout: 10 }
      )

      expect(result).toBe('error')
    })

    test('handles fetch timeout scenarios', async () => {
      // Test different timeout-related error scenarios
      const timeoutError = new Error('Request timeout')
      timeoutError.name = 'AbortError'

      const fetchStub = vi.fn().mockRejectedValue(timeoutError)

      testSetup = setupRealtimeTest({
        fetch: fetchStub as unknown as typeof fetch,
        params: { apikey: 'abc123' },
      })
      const channel = testSetup.client.channel('topic')

      const result = await channel.send({
        type: 'broadcast',
        event: 'test',
      })

      expect(result).toBe('timed out')
      expect(fetchStub).toHaveBeenCalled()
    })
  })
})

describe('httpSend', () => {
  const createMockResponse = (status: number, statusText?: string, body?: any) => ({
    status,
    statusText: statusText || 'OK',
    headers: new Headers(),
    body: null,
    json: vi.fn().mockResolvedValue(body || {}),
  })

  const createSocket = (hasToken = false, fetchMock?: any) => {
    const config: any = {
      fetch: fetchMock,
      params: { apikey: '123456789' },
    }
    if (hasToken) {
      config.accessToken = () => Promise.resolve('token123')
    }
    return setupRealtimeTest(config)
  }

  const testCases = [
    {
      name: 'without access token',
      hasToken: false,
      expectedAuth: undefined as string | undefined,
    },
    {
      name: 'with access token',
      hasToken: true,
      expectedAuth: 'Bearer token123' as string | undefined,
    },
  ]

  describe('persist', () => {
    test('sets persist=true on the URL when asked', async () => {
      const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
      const testSetup = createSocket(false, fetchStub)
      const channel = testSetup.client.channel('topic', { config: { private: true } })

      await channel.httpSend('test', { data: 'test' }, { persist: true })

      const [url] = fetchStub.mock.calls[0]
      expect(new URL(url).searchParams.get('persist')).toBe('true')
      expect(new URL(url).searchParams.get('private')).toBe('true')
    })

    test('omits persist when not asked', async () => {
      const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
      const testSetup = createSocket(false, fetchStub)
      const channel = testSetup.client.channel('topic', { config: { private: true } })

      await channel.httpSend('test', { data: 'test' })

      const [url] = fetchStub.mock.calls[0]
      expect(new URL(url).searchParams.has('persist')).toBe(false)
    })

    test('omits persist when explicitly false', async () => {
      const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
      const testSetup = createSocket(false, fetchStub)
      const channel = testSetup.client.channel('topic', { config: { private: true } })

      await channel.httpSend('test', { data: 'test' }, { persist: false })

      const [url] = fetchStub.mock.calls[0]
      expect(new URL(url).searchParams.has('persist')).toBe(false)
    })

    test.each([
      { description: 'JSON', payload: { data: 'test' } },
      { description: 'binary', payload: new ArrayBuffer(1) },
    ])('refuses to persist a $description payload over the REST fallback', async ({ payload }) => {
      const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
      const testSetup = createSocket(false, fetchStub)
      const channel = testSetup.client.channel('topic', { config: { private: true } })

      // Not subscribed, so send() takes the REST fallback, which posts to the batch endpoint.
      const result = await channel.send({
        type: 'broadcast',
        event: 'test',
        payload,
        persist: true,
      })

      expect(result).toBe('error')
      expect(fetchStub).not.toHaveBeenCalled()
    })

    test('sends a ttl as persist[ttl]', async () => {
      const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
      const testSetup = createSocket(false, fetchStub)
      const channel = testSetup.client.channel('topic', { config: { private: true } })

      await channel.httpSend('test', { data: 'test' }, { persist: { ttl: 3600 } })

      const params = new URL(fetchStub.mock.calls[0][0]).searchParams
      expect(params.get('persist[ttl]')).toBe('3600')
      expect(params.has('persist')).toBe(false)
    })

    test('an empty object means the defaults, same as true', async () => {
      const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
      const testSetup = createSocket(false, fetchStub)
      const channel = testSetup.client.channel('topic', { config: { private: true } })

      await channel.httpSend('test', { data: 'test' }, { persist: {} })

      const params = new URL(fetchStub.mock.calls[0][0]).searchParams
      expect(params.get('persist')).toBe('true')
      expect(params.has('persist[ttl]')).toBe(false)
    })

    test('an object without a ttl means the defaults', async () => {
      const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
      const testSetup = createSocket(false, fetchStub)
      const channel = testSetup.client.channel('topic', { config: { private: true } })

      await channel.httpSend('test', { data: 'test' }, { persist: { ttl: undefined } })

      const params = new URL(fetchStub.mock.calls[0][0]).searchParams
      expect(params.get('persist')).toBe('true')
    })

    test('rejects persist on a public channel without calling fetch', async () => {
      const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
      const testSetup = createSocket(false, fetchStub)
      const channel = testSetup.client.channel('topic')

      await expect(channel.httpSend('test', { data: 'test' }, { persist: true })).rejects.toThrow(
        'on a public channel'
      )
      expect(fetchStub).not.toHaveBeenCalled()
    })

    test('rejects with the server message for a ttl it refuses', async () => {
      const message = 'persist ttl must be a positive integer of seconds from 1 to 259200'
      const fetchStub = vi
        .fn()
        .mockResolvedValue(createMockResponse(422, 'Unprocessable Entity', { message }))
      const testSetup = createSocket(false, fetchStub)
      const channel = testSetup.client.channel('topic', { config: { private: true } })

      await expect(
        channel.httpSend('test', { data: 'test' }, { persist: { ttl: 0 } })
      ).rejects.toThrow(message)
    })

    test.each([1, 0, 1.5])('sends ttl %s to the server', async (ttl) => {
      const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
      const testSetup = createSocket(false, fetchStub)
      const channel = testSetup.client.channel('topic', { config: { private: true } })

      await channel.httpSend('test', { data: 'test' }, { persist: { ttl } })

      const params = new URL(fetchStub.mock.calls[0][0]).searchParams
      expect(params.get('persist[ttl]')).toBe(String(ttl))
    })
  })

  testCases.forEach(({ name, hasToken, expectedAuth }) => {
    describe(name, () => {
      test('sends with correct Authorization header', async () => {
        const mockResponse = createMockResponse(202)
        const fetchStub = vi.fn().mockResolvedValue(mockResponse)

        const testSetup = createSocket(hasToken, fetchStub)

        if (hasToken) await testSetup.client.setAuth()
        const channel = testSetup.client.channel('topic')

        const result = await channel.httpSend('test', { data: 'test' })

        expect(result).toEqual({ success: true })
        expect(fetchStub).toHaveBeenCalledTimes(1)
        const [, options] = fetchStub.mock.calls[0]
        expect(options.headers.Authorization).toBe(expectedAuth)
        expect(options.headers.apikey).toBe(DEFAULT_API_KEY)
      })

      test('rejects when payload is not provided', async () => {
        const testSetup = createSocket(hasToken)
        if (hasToken) await testSetup.client.setAuth()
        const channel = testSetup.client.channel('topic')

        await expect(channel.httpSend('test', undefined as any)).rejects.toThrow(
          'Payload is required for httpSend()'
        )
      })

      test('rejects when payload is null', async () => {
        const testSetup = createSocket(hasToken)
        if (hasToken) await testSetup.client.setAuth()
        const channel = testSetup.client.channel('topic')

        await expect(channel.httpSend('test', null as any)).rejects.toThrow(
          'Payload is required for httpSend()'
        )
      })

      test('handles timeout error', async () => {
        const timeoutError = new Error('Request timeout')
        timeoutError.name = 'AbortError'
        const fetchStub = vi.fn().mockRejectedValue(timeoutError)
        const testSetup = createSocket(hasToken, fetchStub)

        if (hasToken) await testSetup.client.setAuth()
        const channel = testSetup.client.channel('topic')

        await expect(channel.httpSend('test', { data: 'test' })).rejects.toThrow('Request timeout')
      })

      test('handles non-202 status', async () => {
        const mockResponse = createMockResponse(500, 'Internal Server Error', {
          error: 'Server error',
        })
        const fetchStub = vi.fn().mockResolvedValue(mockResponse)
        const testSetup = createSocket(hasToken, fetchStub)
        if (hasToken) await testSetup.client.setAuth()
        const channel = testSetup.client.channel('topic')

        await expect(channel.httpSend('test', { data: 'test' })).rejects.toThrow('Server error')
      })

      test('respects custom timeout option', async () => {
        const mockResponse = createMockResponse(202)
        const fetchStub = vi.fn().mockResolvedValue(mockResponse)
        const testSetup = createSocket(hasToken, fetchStub)
        if (hasToken) await testSetup.client.setAuth()
        const channel = testSetup.client.channel('topic')

        const result = await channel.httpSend('test', { data: 'test' }, { timeout: 3000 })

        expect(result).toEqual({ success: true })
        expect(fetchStub).toHaveBeenCalledTimes(1)
        const [, options] = fetchStub.mock.calls[0]
        expect(options.headers.Authorization).toBe(expectedAuth)
      })

      test('sends correct payload', async () => {
        const mockResponse = createMockResponse(202)
        const fetchStub = vi.fn().mockResolvedValue(mockResponse)
        const testSetup = createSocket(hasToken, fetchStub)
        if (hasToken) await testSetup.client.setAuth()
        const channel = testSetup.client.channel('topic')

        const result = await channel.httpSend('test-payload', { data: 'value' })

        expect(result).toEqual({ success: true })
        expect(fetchStub).toHaveBeenCalledTimes(1)
        const [url, options] = fetchStub.mock.calls[0]
        expect(options.headers.Authorization).toBe(expectedAuth)
        expect(options.headers['Content-Type']).toBe('application/json')
        expect(url).toContain('/api/broadcast/topic/events/test-payload')
        expect(url).not.toContain('private=true')
        expect(options.body).toBe('{"data":"value"}')
      })
    })
  })

  describe('with access token - additional scenarios', () => {
    test('returns success true on 202 status with private channel', async () => {
      const mockResponse = createMockResponse(202, 'Accepted')
      const fetchStub = vi.fn().mockResolvedValue(mockResponse)
      const testSetup = createSocket(true, fetchStub)
      await testSetup.client.setAuth()
      const channel = testSetup.client.channel('topic', { config: { private: true } })

      const result = await channel.httpSend('test-explicit', { data: 'explicit' })
      const expectedApiKey = '123456789'

      expect(result).toEqual({ success: true })
      const expectedUrl = testSetup.wssUrl
        .replace('/websocket', '')
        .replace('wss', 'https')
        .concat('/api/broadcast/topic/events/test-explicit?private=true')

      expect(fetchStub).toHaveBeenCalledTimes(1)
      const [url, options] = fetchStub.mock.calls[0]
      expect(url).toBe(expectedUrl)
      expect(options.method).toBe('POST')
      expect(options.headers.Authorization).toBe('Bearer token123')
      expect(options.headers.apikey).toBe(expectedApiKey)
      expect(options.headers['Content-Type']).toBe('application/json')
      expect(options.body).toBe('{"data":"explicit"}')
    })

    test('aborts at the client timeout when no timeout is given', async () => {
      const fetchStub = vi.fn(
        (_url: string, { signal }: RequestInit) =>
          new Promise((_resolve, reject) => {
            signal!.addEventListener('abort', () => reject(signal!.reason))
          })
      )
      const testSetup = setupRealtimeTest({
        fetch: fetchStub as unknown as typeof fetch,
        timeout: 50,
      })
      const channel = testSetup.client.channel('topic')
      const start = performance.now()

      await expect(channel.httpSend('test', {})).rejects.toMatchObject({ name: 'AbortError' })
      expect(performance.now() - start).toBeGreaterThan(40)
    })

    test('uses default timeout when not specified', async () => {
      const mockResponse = createMockResponse(202)
      const fetchStub = vi.fn().mockResolvedValue(mockResponse)
      const testSetup = setupRealtimeTest({
        fetch: fetchStub,
        timeout: 5000,
        params: { apikey: 'abc123' },
        accessToken: () => Promise.resolve('token123'),
      })
      await testSetup.client.setAuth()
      const channel = testSetup.client.channel('topic')

      const result = await channel.httpSend('test', { data: 'test' })

      expect(result).toEqual({ success: true })
      expect(fetchStub).toHaveBeenCalledTimes(1)
      const [, options] = fetchStub.mock.calls[0]
      expect(options.signal).toBeDefined()
    })

    test('uses statusText when error body has no error field', async () => {
      const mockResponse = {
        status: 400,
        statusText: 'Bad Request',
        headers: new Headers(),
        body: null,
        json: vi.fn().mockResolvedValue({ message: 'Invalid request' }),
      }
      const fetchStub = vi.fn().mockResolvedValue(mockResponse)
      const testSetup = createSocket(true, fetchStub)
      await testSetup.client.setAuth()
      const channel = testSetup.client.channel('topic')

      await expect(channel.httpSend('test', { data: 'test' })).rejects.toThrow('Invalid request')
    })

    test('gives the status when there is no status text', async () => {
      const fetchStub = vi.fn().mockResolvedValue(new Response('too large', { status: 413 }))
      const channel = createSocket(false, fetchStub).client.channel('topic')

      await expect(channel.httpSend('test', {})).rejects.toThrow('HTTP 413')
    })

    test('falls back to statusText when json parsing fails', async () => {
      const mockResponse = {
        status: 503,
        statusText: 'Service Unavailable',
        headers: new Headers(),
        body: null,
        json: vi.fn().mockRejectedValue(new Error('Invalid JSON')),
      }
      const fetchStub = vi.fn().mockResolvedValue(mockResponse)
      const testSetup = createSocket(true, fetchStub)
      await testSetup.client.setAuth()
      const channel = testSetup.client.channel('topic')

      await expect(channel.httpSend('test', { data: 'test' })).rejects.toThrow(
        'Service Unavailable'
      )
    })
  })

  describe('unread response body', () => {
    test.each([202, 404])('cancels the body of a %i', async (status) => {
      const cancel = vi.fn(() => Promise.reject(new Error('cancel failed')))
      const fetchStub = vi.fn().mockResolvedValue({ status, body: { cancel } })
      const channel = createSocket(false, fetchStub).client.channel('topic')

      const result = await channel.httpSend('test', {}).catch((error) => error.message)

      expect(cancel).toHaveBeenCalledTimes(1)
      expect(result).toEqual(status === 202 ? { success: true } : expect.stringContaining('404'))
    })
  })

  describe('server version errors', () => {
    test('rejects with an actionable message when the endpoint returns 404', async () => {
      const mockResponse = createMockResponse(404, 'Not Found')
      const fetchStub = vi.fn().mockResolvedValue(mockResponse)
      const testSetup = createSocket(false, fetchStub)
      const channel = testSetup.client.channel('topic')

      await expect(channel.httpSend('test', { data: 'test' })).rejects.toThrow(
        /requires Realtime server v2\.97\.0 or newer/
      )
    })
  })

  describe('binary payloads', () => {
    test('sends ArrayBuffer payload as application/octet-stream', async () => {
      const mockResponse = createMockResponse(202)
      const fetchStub = vi.fn().mockResolvedValue(mockResponse)
      const testSetup = createSocket(false, fetchStub)
      const channel = testSetup.client.channel('topic')

      const buffer = new ArrayBuffer(4)
      new Uint8Array(buffer).set([1, 2, 3, 4])

      const result = await channel.httpSend('bin', buffer)

      expect(result).toEqual({ success: true })
      expect(fetchStub).toHaveBeenCalledTimes(1)
      const [url, options] = fetchStub.mock.calls[0]
      expect(url).toContain('/api/broadcast/topic/events/bin')
      expect(options.headers['Content-Type']).toBe('application/octet-stream')
      expect(options.body).toEqual(new Uint8Array([1, 2, 3, 4]))
    })

    test('sends an ArrayBuffer from another realm as application/octet-stream', async () => {
      const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
      const testSetup = createSocket(false, fetchStub)
      const channel = testSetup.client.channel('topic')
      const buffer = runInNewContext('new Uint8Array([1, 2, 3]).buffer')

      const result = await channel.httpSend('bin', buffer)

      expect(result).toEqual({ success: true })
      const [, options] = fetchStub.mock.calls[0]
      expect(options.headers['Content-Type']).toBe('application/octet-stream')
      expect(options.body).toEqual(new Uint8Array([1, 2, 3]))
    })

    test('sends an object tagged as an ArrayBuffer as JSON', async () => {
      const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
      const testSetup = createSocket(false, fetchStub)
      const channel = testSetup.client.channel('topic')

      await channel.httpSend('test', { a: 1, [Symbol.toStringTag]: 'ArrayBuffer' })

      const [, options] = fetchStub.mock.calls[0]
      expect(options.headers['Content-Type']).toBe('application/json')
      expect(options.body).toBe('{"a":1}')
    })

    test('sends the bytes of the view as they were when httpSend() was called', async () => {
      const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
      const testSetup = createSocket(false, fetchStub)
      const channel = testSetup.client.channel('topic')
      const bytes = new Uint8Array([0, 1, 2, 3, 0])

      const sent = channel.httpSend('bin', bytes.subarray(1, 4))
      bytes.fill(9)
      await sent

      expect(fetchStub.mock.calls[0][1].body).toEqual(new Uint8Array([1, 2, 3]))
    })

    test('rejects a detached buffer without calling fetch', async () => {
      const fetchStub = vi.fn()
      const testSetup = createSocket(false, fetchStub)
      const channel = testSetup.client.channel('topic')
      const buffer = new ArrayBuffer(1)
      structuredClone(buffer, { transfer: [buffer] })

      await expect(channel.httpSend('bin', buffer)).rejects.toThrow()
      expect(fetchStub).not.toHaveBeenCalled()
    })

    test('sends Uint8Array payload as application/octet-stream', async () => {
      const mockResponse = createMockResponse(202)
      const fetchStub = vi.fn().mockResolvedValue(mockResponse)
      const testSetup = createSocket(false, fetchStub)
      const channel = testSetup.client.channel('topic')

      const bytes = new Uint8Array([10, 20, 30])

      const result = await channel.httpSend('bin', bytes)

      expect(result).toEqual({ success: true })
      expect(fetchStub).toHaveBeenCalledTimes(1)
      const [, options] = fetchStub.mock.calls[0]
      expect(options.headers['Content-Type']).toBe('application/octet-stream')
      expect(options.body).toEqual(bytes)
    })
  })

  describe('topic and event names', () => {
    const payloads = [
      { type: 'JSON', payload: { a: 1 } },
      { type: 'binary', payload: new ArrayBuffer(1) },
    ]

    describe.each(payloads)('$type payload', ({ payload }) => {
      test.each([
        ['topic', undefined],
        ['topic', null],
        ['topic', ''],
        ['topic', '.'],
        ['topic', '..'],
        ['', 'test'],
        ['.', 'test'],
        ['..', 'test'],
      ])('rejects topic %j with event %j without calling fetch', async (topic, event) => {
        const fetchStub = vi.fn()
        const channel = createSocket(false, fetchStub).client.channel(topic)

        await expect(channel.httpSend(event as string, payload)).rejects.toThrow(
          'needs a topic and an event'
        )
        expect(fetchStub).not.toHaveBeenCalled()
      })

      test.each(['.a', 'a.b', '...', 'a/..'])('sends the event %j', async (event) => {
        const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
        const channel = createSocket(false, fetchStub).client.channel('topic')

        await channel.httpSend(event, payload)

        expect(new URL(fetchStub.mock.calls[0][0]).pathname).toMatch(
          `/topic/events/${encodeURIComponent(event)}`
        )
      })
    })

    // The server counts the `realtime:` prefix in the topic.
    test.each([
      { name: 'event', topic: 'topic', event: 'e'.repeat(256) },
      { name: 'multibyte event', topic: 'topic', event: 'é'.repeat(128) },
      { name: 'topic', topic: 't'.repeat(247), event: 'test' },
    ])('refuses a binary message when the $name is over 255 bytes', async ({ topic, event }) => {
      const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
      const channel = createSocket(false, fetchStub).client.channel(topic)

      await expect(channel.httpSend(event, new ArrayBuffer(1))).rejects.toThrow('255 bytes')
      expect(await channel.send({ type: 'broadcast', event, payload: new ArrayBuffer(1) })).toBe(
        'error'
      )
      expect(fetchStub).not.toHaveBeenCalled()

      await channel.httpSend(event, { a: 1 })
      expect(fetchStub).toHaveBeenCalledTimes(1)
    })

    test('counts the prefix when the channel was created without it', async () => {
      const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
      const { client } = createSocket(false, fetchStub)
      const createChannel = (topic: string) => new RealtimeChannel(topic, { config: {} }, client)

      await expect(
        createChannel('t'.repeat(247)).httpSend('test', new ArrayBuffer(1))
      ).rejects.toThrow('255 bytes')
      expect(fetchStub).not.toHaveBeenCalled()

      await createChannel('t'.repeat(246)).httpSend('test', new ArrayBuffer(1))
      expect(fetchStub).toHaveBeenCalledTimes(1)
    })

    test('sends a binary message with names of 255 bytes', async () => {
      const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
      const channel = createSocket(false, fetchStub).client.channel('t'.repeat(246))

      await channel.httpSend('e'.repeat(255), new ArrayBuffer(1))

      expect(fetchStub).toHaveBeenCalledTimes(1)
    })
  })

  describe('request URL', () => {
    const createSocketWithParams = (fetchMock: any) =>
      setupRealtimeTest({
        fetch: fetchMock,
        logLevel: 'info',
        params: { apikey: 'secret-key', eventsPerSecond: 10 },
      })

    test('leaves the socket connection params out of the URL', async () => {
      const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
      const testSetup = createSocketWithParams(fetchStub)
      const channel = testSetup.client.channel('topic')

      await channel.httpSend('test', { data: 'test' })

      const [url, options] = fetchStub.mock.calls[0]
      expect(url).toBe(`https://${testSetup.projectRef}/api/broadcast/topic/events/test`)
      // The key still authenticates the request, as a header.
      expect(options.headers.apikey).toBe('secret-key')
    })

    test('carries only private and persist in the query', async () => {
      const fetchStub = vi.fn().mockResolvedValue(createMockResponse(202))
      const testSetup = createSocketWithParams(fetchStub)
      const channel = testSetup.client.channel('topic', { config: { private: true } })

      await channel.httpSend('test', { data: 'test' }, { persist: true })

      const [url] = fetchStub.mock.calls[0]
      expect(url).toBe(
        `https://${testSetup.projectRef}/api/broadcast/topic/events/test?private=true&persist=true`
      )
    })

    test('keeps sending the connection params to the websocket', () => {
      const testSetup = createSocketWithParams(vi.fn())
      const socketParams = new URL(testSetup.client.endpointURL()).searchParams

      expect(socketParams.get('apikey')).toBe('secret-key')
      expect(socketParams.get('eventsPerSecond')).toBe('10')
      expect(socketParams.get('log_level')).toBe('info')
      expect(socketParams.get('vsn')).toBe('2.0.0')
    })

    test('uses the HTTP endpoint of the client', () => {
      const testSetup = createSocketWithParams(vi.fn())
      const channel = testSetup.client.channel('topic')

      expect(channel.broadcastEndpointURL).toBe(testSetup.client.httpEndpoint)
      expect(channel.broadcastEndpointURL).toBe(`https://${testSetup.projectRef}/api/broadcast`)
    })
  })

  describe('URL encoding', () => {
    test('URL-encodes topic and event names with special characters', async () => {
      const mockResponse = createMockResponse(202)
      const fetchStub = vi.fn().mockResolvedValue(mockResponse)
      const testSetup = createSocket(false, fetchStub)
      const channel = testSetup.client.channel('room:42')

      const result = await channel.httpSend('user/joined', { id: 1 })

      expect(result).toEqual({ success: true })
      const [url] = fetchStub.mock.calls[0]
      expect(url).toContain('/api/broadcast/room%3A42/events/user%2Fjoined')
    })
  })
})
