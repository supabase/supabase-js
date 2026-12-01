import assert from 'assert'
import { randomUUID } from 'crypto'
import { describe, beforeEach, afterEach, test, vi, expect } from 'vitest'
import RealtimeClient from '../src/RealtimeClient'
import RealtimeChannel, {
  REALTIME_LISTEN_TYPES,
  REALTIME_SUBSCRIBE_STATES,
} from '../src/RealtimeChannel'
import { WebSocket } from 'mock-socket'
import { CHANNEL_STATES, CONNECTION_STATE } from '../src/lib/constants'
import {
  DEFAULT_API_KEY,
  phxReply,
  setupRealtimeTest,
  TestSetup,
  waitForChannelSubscribed,
} from './helpers/setup'

const defaultRef = '1'
const defaultTimeout = 1000

let channel: RealtimeChannel
let testSetup: TestSetup

beforeEach(() => {
  testSetup = setupRealtimeTest({
    useFakeTimers: true,
    timeout: defaultTimeout,
  })
})

afterEach(() => testSetup.cleanup())

describe('Channel Lifecycle Management', () => {
  describe('constructor', () => {
    test('sets defaults', () => {
      channel = new RealtimeChannel('topic', { config: {} }, testSetup.client)

      const expectedParams = {
        config: {
          broadcast: { ack: false, self: false },
          presence: { key: '', enabled: false },
          private: false,
        },
      }

      const expectedJoinPayload = {
        config: {
          broadcast: { ack: false, self: false },
          presence: { key: '', enabled: false },
          private: false,
        },
      }

      assert.equal(channel.state, 'closed')
      assert.equal(channel.topic, 'topic')
      assert.deepEqual(channel.socket, testSetup.client)
      assert.equal(channel.timeout, defaultTimeout)
      assert.equal(channel.joinedOnce, false)
      expect(channel.joinPush).toBeTruthy()

      assert.deepEqual(channel.params, expectedParams)

      const joinPush = channel.joinPush
      assert.deepEqual(joinPush.channel, channel.channelAdapter.getChannel())
      assert.deepEqual(joinPush.payload(), expectedJoinPayload)
      assert.equal(joinPush.event, 'phx_join')
      assert.equal(joinPush.timeout, defaultTimeout)
    })

    test.each([
      {
        name: 'sets up joinPush object',
        config: {},
        setup: () => {},
        expectedParams: {
          config: {
            broadcast: { ack: false, self: false },
            presence: { key: '', enabled: false },
            private: false,
          },
        },
        expectedJoinPayload: {
          config: {
            broadcast: { ack: false, self: false },
            presence: { key: '', enabled: false },
            private: false,
          },
        },
      },
      {
        name: 'sets up joinPush object with private defined',
        config: { private: true },
        setup: () => {},
        expectedParams: {
          config: {
            broadcast: { ack: false, self: false },
            presence: { key: '', enabled: false },
            private: true,
          },
        },
        expectedJoinPayload: {
          config: {
            broadcast: { ack: false, self: false },
            presence: { key: '', enabled: false },
            private: true,
          },
        },
      },
      {
        name: 'sets up joinPush object with presence disabled if no on with type presence is defined',
        config: { private: true },
        setup: (channel: RealtimeChannel) => {
          channel.subscribe()
        },
        expectedParams: {
          config: {
            broadcast: { ack: false, self: false },
            presence: { key: '', enabled: false },
            private: true,
          },
        },
        expectedJoinPayload: {
          config: {
            broadcast: { ack: false, self: false },
            presence: { key: '', enabled: false },
            postgres_changes: [],
            private: true,
          },
        },
      },
      {
        name: 'sets up joinPush object with presence enabled if on with type presence is defined',
        config: { private: true },
        setup: (channel: RealtimeChannel) => {
          channel.on('presence', { event: 'join' }, ({}) => {})
          channel.subscribe()
        },
        expectedParams: {
          config: {
            broadcast: { ack: false, self: false },
            presence: { key: '', enabled: false },
            private: true,
          },
        },
        expectedJoinPayload: {
          config: {
            broadcast: { ack: false, self: false },
            presence: { key: '', enabled: true },
            postgres_changes: [],
            private: true,
          },
        },
      },
      {
        name: 'sets up joinPush object with presence enabled when config.presence.enabled is true even without bindings',
        config: {
          private: true,
          presence: { key: '', enabled: true },
        },
        setup: (channel: RealtimeChannel) => {
          // No presence bindings added
          channel.subscribe()
        },
        expectedParams: {
          config: {
            broadcast: { ack: false, self: false },
            presence: { key: '', enabled: true },
            private: true,
          },
        },
        expectedJoinPayload: {
          config: {
            broadcast: { ack: false, self: false },
            presence: { key: '', enabled: true },
            postgres_changes: [],
            private: true,
          },
        },
      },
      {
        name: 'sets up joinPush object with broadcast.replication_ready opt-in forwarded to the server',
        config: { broadcast: { replication_ready: true } },
        setup: (channel: RealtimeChannel) => {
          channel.subscribe()
        },
        expectedParams: {
          config: {
            broadcast: { replication_ready: true },
            presence: { key: '', enabled: false },
            private: false,
          },
        },
        expectedJoinPayload: {
          config: {
            broadcast: { replication_ready: true },
            presence: { key: '', enabled: false },
            postgres_changes: [],
            private: false,
          },
        },
      },
    ])('$name', ({ config, setup, expectedParams, expectedJoinPayload }) => {
      channel = new RealtimeChannel('topic', { config }, testSetup.client)

      setup(channel)

      expect(channel.params).toStrictEqual(expectedParams)

      const joinPush = channel.joinPush
      expect(joinPush.channel).toBe(channel.channelAdapter.getChannel())
      expect(joinPush.payload()).toStrictEqual(expectedJoinPayload)
      expect(joinPush.event).toStrictEqual('phx_join')
      expect(joinPush.timeout).toStrictEqual(defaultTimeout)
    })
  })

  describe('subscribe', () => {
    beforeEach(() => {
      channel = testSetup.client.channel('topic')
    })

    afterEach(() => {
      channel.unsubscribe()
    })

    test('sets state to joining', () => {
      channel.subscribe()
      assert.equal(channel.state, CHANNEL_STATES.joining)
    })

    test('sets joinedOnce to true', () => {
      expect(channel.joinedOnce).toBeFalsy()
      channel.subscribe()
      expect(channel.joinedOnce).toBeTruthy()
    })

    test('if attempting to join multiple times, ignores calls', async () => {
      channel.subscribe()
      await waitForChannelSubscribed(channel)

      for (let i = 0; i < 10; ++i) channel.subscribe()

      await vi.waitFor(() =>
        expect(testSetup.emitters.message).toHaveBeenCalledWith(
          'realtime:topic',
          'phx_join',
          expect.any(Object)
        )
      )

      expect(testSetup.emitters.message).toBeCalledTimes(1) // only one join

      assert.equal(channel.state, CHANNEL_STATES.joined)
    })

    test('if subscription closed and then subscribe, it will throw error', async () => {
      const subscribeSpy = vi.fn()

      channel.subscribe(subscribeSpy)
      await vi.waitFor(() => expect(subscribeSpy).toBeCalledWith('SUBSCRIBED'))
      await vi.waitFor(() => expect(channel.state).toBe(CHANNEL_STATES.joined))
      channel.unsubscribe()
      await vi.waitFor(() => expect(channel.state).toBe(CHANNEL_STATES.closed))
      expect(() => channel.subscribe()).toThrowError()
    })

    test('updates join push payload access token', async () => {
      testSetup.client.accessTokenValue = 'token123'

      channel.subscribe()
      await waitForChannelSubscribed(channel)

      expect(channel.joinPush.payload()).toStrictEqual({
        access_token: 'token123',
        config: expect.any(Object),
      })
    })

    test('triggers setAuth when socket is disconnected', async () => {
      vi.useRealTimers() // Use real timers for this test
      const tokens = [randomUUID(), randomUUID(), randomUUID()]
      let callCount = 0
      const accessToken = async () => tokens[callCount++]

      const testSocket = new RealtimeClient(testSetup.realtimeUrl, {
        accessToken: accessToken,
        transport: WebSocket,
        timeout: 1000,
        decode: (msg, callback) => callback(JSON.parse(msg as string)),
        encode: (msg, callback) => callback(JSON.stringify(msg)),
        params: { apikey: DEFAULT_API_KEY },
      })

      testSocket.connect()
      await testSetup.socketConnected()
      expect(testSocket.accessTokenValue).toStrictEqual(tokens[0])

      const channel = testSocket.channel('topic')

      testSocket.disconnect()
      // Wait for disconnect to complete (including fallback timer)
      await vi.waitFor(() => expect(testSocket.connectionState()).toBe(CONNECTION_STATE.closed))

      channel.subscribe()
      await waitForChannelSubscribed(channel)
      expect(channel.socket.accessTokenValue).toStrictEqual(tokens[2]) // Token set during connect and during subscribe
    })

    describe('socket push operations', () => {
      test('triggers socket push with default channel params', async () => {
        const joinSpy = vi.fn()
        testSetup.cleanup()
        testSetup = setupRealtimeTest({
          useFakeTimers: true,
          timeout: defaultTimeout,
          socketHandlers: {
            phx_join: (socket, message) => {
              const msg = JSON.parse(message)
              joinSpy(msg.topic, msg.event, msg.payload, msg.ref, msg.join_ref)
              socket.send(
                JSON.stringify({
                  topic: msg.topic,
                  event: 'phx_reply',
                  payload: { status: 'ok', response: {} },
                  ref: msg.ref,
                })
              )
            },
          },
        })

        vi.spyOn(testSetup.client.socketAdapter.getSocket(), 'makeRef').mockImplementation(
          () => defaultRef
        )

        channel = testSetup.client.channel('topic')
        const cbSpy = vi.fn()
        channel.subscribe(cbSpy)

        await vi.waitFor(() => {
          expect(joinSpy).toHaveBeenCalledTimes(1)
          expect(joinSpy).toHaveBeenCalledWith(
            'realtime:topic',
            'phx_join',
            {
              config: {
                broadcast: { ack: false, self: false },
                presence: { key: '', enabled: false },
                postgres_changes: [],
                private: false,
              },
            },
            defaultRef,
            defaultRef
          )
        })

        expect(cbSpy).toHaveBeenCalledWith('SUBSCRIBED')
      })

      test('triggers socket push with postgres_changes channel params with correct server resp', async () => {
        const joinSpy = vi.fn()
        testSetup.cleanup()
        testSetup = setupRealtimeTest({
          useFakeTimers: true,
          timeout: defaultTimeout,
          socketHandlers: {
            phx_join: (socket, message) => {
              const msg = JSON.parse(message)
              joinSpy(msg.topic, msg.event, msg.payload, msg.ref, msg.join_ref)
              socket.send(
                JSON.stringify({
                  topic: msg.topic,
                  event: 'phx_reply',
                  payload: {
                    status: 'ok',
                    response: {
                      postgres_changes: [
                        { id: 'abc', event: '*', schema: '*' },
                        { id: 'def', event: 'INSERT', schema: 'public', table: 'test' },
                        {
                          id: 'ghi',
                          event: 'UPDATE',
                          schema: 'public',
                          table: 'test',
                          filter: 'id=eq.1',
                        },
                      ],
                    },
                  },
                  ref: msg.ref,
                })
              )
            },
          },
        })

        vi.spyOn(testSetup.client.socketAdapter.getSocket(), 'makeRef').mockImplementation(
          () => defaultRef
        )

        channel = testSetup.client.channel('topic')
        const cbSpy = vi.fn()
        const func = () => {}

        channel.on('postgres_changes', { event: '*', schema: '*' }, func)
        channel.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'test' }, func)
        channel.on(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'test',
            filter: 'id=eq.1',
          },
          func
        )

        channel.subscribe(cbSpy)

        await vi.waitFor(() => {
          expect(joinSpy).toHaveBeenCalledTimes(1)
          expect(joinSpy).toHaveBeenCalledWith(
            'realtime:topic',
            'phx_join',
            {
              config: {
                broadcast: { ack: false, self: false },
                presence: { key: '', enabled: false },
                postgres_changes: [
                  { event: '*', schema: '*' },
                  { event: 'INSERT', schema: 'public', table: 'test' },
                  {
                    event: 'UPDATE',
                    schema: 'public',
                    table: 'test',
                    filter: 'id=eq.1',
                  },
                ],
                private: false,
              },
            },
            defaultRef,
            defaultRef
          )
        })
        expect(cbSpy).toHaveBeenCalledWith('SUBSCRIBED')

        expect(channel.bindings.postgres_changes).toStrictEqual([
          {
            id: 'abc',
            type: 'postgres_changes',
            filter: { event: '*', schema: '*' },
            ref: expect.any(Number),
            callback: func,
          },
          {
            id: 'def',
            type: 'postgres_changes',
            filter: { event: 'INSERT', schema: 'public', table: 'test' },
            ref: expect.any(Number),
            callback: func,
          },
          {
            id: 'ghi',
            type: 'postgres_changes',
            filter: {
              event: 'UPDATE',
              schema: 'public',
              table: 'test',
              filter: 'id=eq.1',
            },
            ref: expect.any(Number),
            callback: func,
          },
        ])
      })
    })

    test('unsubscribes to channel with incorrect server postgres_changes resp', async () => {
      testSetup.cleanup()
      testSetup = setupRealtimeTest({
        useFakeTimers: true,
        timeout: defaultTimeout,
        socketHandlers: {
          phx_join: (socket, message) => {
            const msg = JSON.parse(message)
            socket.send(
              JSON.stringify({
                topic: msg.topic,
                event: 'phx_reply',
                payload: {
                  status: 'ok',
                  response: {
                    postgres_changes: [{ id: 'abc', event: '*', schema: '*' }],
                  },
                },
                ref: msg.ref,
              })
            )
          },
        },
      })

      channel = testSetup.client.channel('topic')
      const dummyCallback = () => {}

      channel.on('postgres_changes', { event: '*', schema: '*' }, dummyCallback)
      channel.on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'test' },
        dummyCallback
      )
      channel.on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'test',
          filter: 'id=eq.1',
        },
        dummyCallback
      )

      const callbackSpy = vi.fn()

      channel.subscribe(callbackSpy)

      await vi.waitFor(() => {
        expect(callbackSpy).toHaveBeenCalledTimes(2)
        expect(callbackSpy).toHaveBeenCalledWith('CLOSED')
        expect(callbackSpy).toHaveBeenCalledWith(
          'CHANNEL_ERROR',
          expect.objectContaining({
            message: 'mismatch between server and client bindings for postgres changes',
          })
        )
      })

      assert.equal(channel.state, CHANNEL_STATES.errored)
    })

    test('can set timeout on joinPush', () => {
      const newTimeout = 2000
      const joinPush = channel.joinPush

      assert.equal(joinPush.timeout, defaultTimeout)

      channel.subscribe(() => {}, newTimeout)

      assert.equal(joinPush.timeout, newTimeout)
    })

    test('timeout behavior succeeds before timeout', async () => {
      testSetup.client.connect()
      channel.subscribe()

      await vi.waitFor(() =>
        expect(testSetup.emitters.message).toBeCalledWith(
          'realtime:topic',
          'phx_join',
          expect.any(Object)
        )
      )

      testSetup.emitters.message.mockClear()

      vi.advanceTimersByTime(defaultTimeout / 2)

      assert.equal(channel.state, CHANNEL_STATES.joined)

      vi.advanceTimersByTime(defaultTimeout / 2)

      expect(testSetup.emitters.message).toBeCalledTimes(0)
    })

    test('awaits pending async accessToken before sending initial phx_join', async () => {
      testSetup.cleanup()
      const accessToken = vi.fn(() => Promise.resolve('callback-jwt'))
      testSetup = setupRealtimeTest({
        useFakeTimers: true,
        timeout: defaultTimeout,
        accessToken,
      })

      const joinChannel = testSetup.client.channel('private-topic', {
        config: { private: true },
      })
      joinChannel.subscribe()

      await waitForChannelSubscribed(joinChannel)

      expect(testSetup.emitters.message).toHaveBeenCalledWith(
        'realtime:private-topic',
        'phx_join',
        expect.objectContaining({
          access_token: 'callback-jwt',
        })
      )
    })

    test('defers initial phx_join until slow accessToken resolves after socket connects', async () => {
      testSetup.cleanup()
      let resolveToken!: (token: string | null) => void
      const accessToken = vi.fn(
        () =>
          new Promise<string | null>((resolve) => {
            resolveToken = resolve
          })
      )
      testSetup = setupRealtimeTest({
        useFakeTimers: true,
        timeout: defaultTimeout,
        accessToken,
      })

      const joinChannel = testSetup.client.channel('delayed-topic', {
        config: { private: true },
      })
      joinChannel.subscribe()

      await testSetup.socketConnected()
      expect(accessToken).toHaveBeenCalledTimes(1)
      expect(testSetup.emitters.message).not.toHaveBeenCalledWith(
        'realtime:delayed-topic',
        'phx_join',
        expect.anything()
      )

      resolveToken('delayed-jwt')
      await waitForChannelSubscribed(joinChannel)

      expect(testSetup.emitters.message).toHaveBeenCalledWith(
        'realtime:delayed-topic',
        'phx_join',
        expect.objectContaining({
          access_token: 'delayed-jwt',
        })
      )
    })

    test('does not send phx_join if unsubscribed before pending accessToken resolves', async () => {
      testSetup.cleanup()
      let resolveToken!: (token: string | null) => void
      const accessToken = vi.fn(
        () =>
          new Promise<string | null>((resolve) => {
            resolveToken = resolve
          })
      )
      testSetup = setupRealtimeTest({
        useFakeTimers: true,
        timeout: defaultTimeout,
        accessToken,
      })

      const joinChannel = testSetup.client.channel('cancelled-topic', {
        config: { private: true },
      })
      joinChannel.subscribe()

      await testSetup.socketConnected()
      await joinChannel.unsubscribe()

      resolveToken('late-jwt')
      await vi.advanceTimersByTimeAsync(20)

      expect(testSetup.emitters.message).not.toHaveBeenCalledWith(
        'realtime:cancelled-topic',
        'phx_join',
        expect.anything()
      )
    })

    test('queues track() and untrack() called after subscribe() while pending auth resolves', async () => {
      testSetup.cleanup()
      let resolveToken!: (token: string | null) => void
      const accessToken = vi.fn(
        () =>
          new Promise<string | null>((resolve) => {
            resolveToken = resolve
          })
      )
      testSetup = setupRealtimeTest({
        useFakeTimers: true,
        timeout: defaultTimeout,
        accessToken,
        socketHandlers: {
          presence: (socket, message) => {
            socket.send(phxReply(message as string, { status: 'ok', response: {} }))
          },
        },
      })

      const joinChannel = testSetup.client.channel('presence-topic', {
        config: { private: true },
      })
      joinChannel.subscribe()

      const trackPromise = joinChannel.track({ user: 'alice' })
      const untrackPromise = joinChannel.untrack()

      await testSetup.socketConnected()
      expect(testSetup.emitters.message).not.toHaveBeenCalled()

      resolveToken('presence-jwt')

      await expect(trackPromise).resolves.toBe('ok')
      await expect(untrackPromise).resolves.toBe('ok')

      expect(testSetup.emitters.message.mock.calls.map((call) => call[1])).toEqual([
        'phx_join',
        'presence',
        'presence',
      ])
      expect(testSetup.emitters.message).toHaveBeenNthCalledWith(
        1,
        'realtime:presence-topic',
        'phx_join',
        expect.objectContaining({ access_token: 'presence-jwt' })
      )
      expect(testSetup.emitters.message).toHaveBeenNthCalledWith(
        2,
        'realtime:presence-topic',
        'presence',
        expect.objectContaining({
          type: 'presence',
          event: 'track',
          payload: { user: 'alice' },
        })
      )
      expect(testSetup.emitters.message).toHaveBeenNthCalledWith(
        3,
        'realtime:presence-topic',
        'presence',
        expect.objectContaining({
          type: 'presence',
          event: 'untrack',
        })
      )
    })

    test('resolves queued track() with error if unsubscribed before pending auth resolves', async () => {
      testSetup.cleanup()
      let resolveToken!: (token: string | null) => void
      const accessToken = vi.fn(
        () =>
          new Promise<string | null>((resolve) => {
            resolveToken = resolve
          })
      )
      testSetup = setupRealtimeTest({
        useFakeTimers: true,
        timeout: defaultTimeout,
        accessToken,
      })

      const joinChannel = testSetup.client.channel('cancelled-presence', {
        config: { private: true },
      })
      joinChannel.subscribe()

      const trackPromise = joinChannel.track({ user: 'alice' })
      await testSetup.socketConnected()
      await joinChannel.unsubscribe()

      await expect(trackPromise).resolves.toBe('error')

      resolveToken('late-jwt')
      await vi.advanceTimersByTimeAsync(20)

      expect(testSetup.emitters.message).not.toHaveBeenCalledWith(
        'realtime:cancelled-presence',
        'phx_join',
        expect.anything()
      )
      expect(testSetup.emitters.message).not.toHaveBeenCalledWith(
        'realtime:cancelled-presence',
        'presence',
        expect.anything()
      )
    })

    test('times out queued track() while pending auth stalls and does not send it after auth later completes', async () => {
      testSetup.cleanup()
      const accessToken = vi.fn(() => new Promise<string | null>(() => {}))
      testSetup = setupRealtimeTest({
        useFakeTimers: true,
        timeout: defaultTimeout,
        accessToken,
      })

      const joinChannel = testSetup.client.channel('timeout-presence', {
        config: { private: true },
      })
      joinChannel.subscribe()

      const trackPromise = joinChannel.track({ user: 'alice' }, { timeout: 50 })
      await testSetup.socketConnected()

      await vi.advanceTimersByTimeAsync(50)
      await expect(trackPromise).resolves.toBe('timed out')

      await testSetup.client.setAuth('late-jwt')
      await waitForChannelSubscribed(joinChannel)

      expect(testSetup.emitters.message).toHaveBeenCalledWith(
        'realtime:timeout-presence',
        'phx_join',
        expect.objectContaining({ access_token: 'late-jwt' })
      )
      expect(testSetup.emitters.message).not.toHaveBeenCalledWith(
        'realtime:timeout-presence',
        'presence',
        expect.anything()
      )
    })

    test('resumes deferred subscribe when a superseding setAuth(token) completes while initial accessToken hangs', async () => {
      testSetup.cleanup()
      const accessToken = vi.fn(() => new Promise<string | null>(() => {}))
      testSetup = setupRealtimeTest({
        useFakeTimers: true,
        timeout: defaultTimeout,
        accessToken,
      })

      const joinChannel = testSetup.client.channel('superseded-topic', {
        config: { private: true },
      })
      joinChannel.subscribe()

      await testSetup.socketConnected()
      expect(testSetup.emitters.message).not.toHaveBeenCalledWith(
        'realtime:superseded-topic',
        'phx_join',
        expect.anything()
      )

      await testSetup.client.setAuth('replacement-jwt')
      await waitForChannelSubscribed(joinChannel)

      expect(testSetup.emitters.message).toHaveBeenCalledWith(
        'realtime:superseded-topic',
        'phx_join',
        expect.objectContaining({
          access_token: 'replacement-jwt',
        })
      )
    })

    test('rejects copyBindings while subscribe awaits pending accessToken', () => {
      testSetup.cleanup()
      const accessToken = vi.fn(() => new Promise<string | null>(() => {}))
      testSetup = setupRealtimeTest({
        useFakeTimers: true,
        timeout: defaultTimeout,
        accessToken,
      })

      const target = testSetup.client.channel('copy-target').subscribe()
      const source = testSetup.client.channel('copy-source')

      expect(() => target.copyBindings(source)).toThrow('cannot copy bindings into joined channel')
    })

    test('does not let stale subscribe() auth waiter join after unsubscribe() and re-subscribe()', async () => {
      testSetup.cleanup()
      let resolveToken!: (token: string | null) => void
      const accessToken = vi.fn(
        () =>
          new Promise<string | null>((resolve) => {
            resolveToken = resolve
          })
      )
      testSetup = setupRealtimeTest({
        useFakeTimers: true,
        timeout: defaultTimeout,
        accessToken,
      })

      testSetup.connect()
      await testSetup.socketConnected()

      const joinChannel = testSetup.client.channel('resubscribe-topic', {
        config: { private: true },
      })
      const pushSpy = vi.spyOn(joinChannel.channelAdapter, 'push')
      const cb1 = vi.fn()
      const cb2 = vi.fn()

      joinChannel.subscribe(cb1)
      await joinChannel.unsubscribe()
      joinChannel.subscribe(cb2)
      const trackPromise = joinChannel.track({ user: 'alice' })

      resolveToken('fresh-jwt')
      await vi.waitFor(() =>
        expect(testSetup.emitters.message).toHaveBeenCalledWith(
          'realtime:resubscribe-topic',
          'phx_join',
          expect.objectContaining({ access_token: 'fresh-jwt' })
        )
      )

      // Unsubscribe removed this channel from Phoenix socket.channels, so push replies time out;
      // firing the join timeout confirms cb2 (not stale cb1) owns the subscription and flushed track().
      await vi.advanceTimersByTimeAsync(defaultTimeout)

      await expect(trackPromise).resolves.toBe('timed out')
      expect(pushSpy).toHaveBeenCalledWith(
        'presence',
        expect.objectContaining({ type: 'presence', event: 'track' }),
        expect.any(Number)
      )
      expect(cb1).not.toHaveBeenCalled()
      expect(cb2).toHaveBeenCalledWith(REALTIME_SUBSCRIBE_STATES.TIMED_OUT)
      const joinCalls = testSetup.emitters.message.mock.calls.filter(
        (call) => call[1] === 'phx_join'
      )
      expect(joinCalls).toHaveLength(1)
    })

    test('does not let stale subscribe() auth waiter join after teardown()', async () => {
      testSetup.cleanup()
      let resolveToken!: (token: string | null) => void
      const accessToken = vi.fn(
        () =>
          new Promise<string | null>((resolve) => {
            resolveToken = resolve
          })
      )
      testSetup = setupRealtimeTest({
        useFakeTimers: true,
        timeout: defaultTimeout,
        accessToken,
      })

      testSetup.connect()
      await testSetup.socketConnected()

      const joinChannel = testSetup.client.channel('teardown-topic', {
        config: { private: true },
      })
      const cb1 = vi.fn()

      joinChannel.subscribe(cb1)
      joinChannel.teardown()

      resolveToken('fresh-jwt')
      await vi.advanceTimersByTimeAsync(20)

      expect(cb1).not.toHaveBeenCalled()
      expect(testSetup.emitters.message).not.toHaveBeenCalledWith(
        'realtime:teardown-topic',
        'phx_join',
        expect.anything()
      )
    })
  })

  describe('unsubscribe', () => {
    test('returns a promise that resolves when server acknowledges leave', async () => {
      testSetup.cleanup()
      testSetup = setupRealtimeTest({
        useFakeTimers: true,
        timeout: defaultTimeout,
        socketHandlers: {
          phx_leave: (socket, message) => {
            const msg = JSON.parse(message)
            socket.send(
              JSON.stringify({
                topic: msg.topic,
                event: 'phx_reply',
                payload: { status: 'ok', response: {} },
                ref: msg.ref,
              })
            )
          },
        },
      })
      channel = testSetup.client.channel('topic')
      channel.subscribe()
      await waitForChannelSubscribed(channel)

      const result = await channel.unsubscribe()

      expect(result).toBe('ok')

      expect(channel.state).toBe(CHANNEL_STATES.closed)
    })
  })

  describe('on', () => {
    const failingTypes = [
      REALTIME_LISTEN_TYPES.PRESENCE,
      REALTIME_LISTEN_TYPES.POSTGRES_CHANGES,
    ] as const

    const passingTypes = Object.values(REALTIME_LISTEN_TYPES).filter(
      (t) => !failingTypes.includes(t as any)
    )

    test.each(failingTypes)('fails to add %s listener after `subscribe`', (type) => {
      const ch = testSetup.client.channel('channel').subscribe()
      // @ts-ignore: simplify typing
      expect(() => ch.on(type, {}, () => {})).toThrow(
        `cannot add \`${type}\` callbacks for realtime:channel after \`subscribe()\`.`
      )
    })

    test.each(passingTypes)('succeeds to add %s listener after `subscribe`', (type) => {
      const ch = testSetup.client.channel('channel').subscribe()
      // @ts-ignore: simplify typing
      expect(() => ch.on(type, {}, () => {})).not.toThrow()
    })

    test.each(failingTypes)(
      'fails to add %s listener while subscribe awaits pending accessToken',
      (type) => {
        testSetup.cleanup()
        const accessToken = vi.fn(() => new Promise<string | null>(() => {}))
        testSetup = setupRealtimeTest({
          useFakeTimers: true,
          timeout: defaultTimeout,
          accessToken,
        })
        const ch = testSetup.client.channel('channel').subscribe()
        // @ts-ignore: simplify typing
        expect(() => ch.on(type, {}, () => {})).toThrow(
          `cannot add \`${type}\` callbacks for realtime:channel after \`subscribe()\`.`
        )
      }
    )
  })
})
