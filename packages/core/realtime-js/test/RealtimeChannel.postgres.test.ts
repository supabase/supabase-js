import assert from 'assert'
import { describe, beforeEach, afterEach, test, vi, expect } from 'vitest'
import RealtimeChannel from '../src/RealtimeChannel'
import { postgresChangesFilter } from '../src/RealtimePostgresFilterBuilder'
import { CHANNEL_STATES, POSTGRES_CHANGES_WAIT_ERROR_GRACE } from '../src/lib/constants'
import {
  phxJoinReply,
  setupRealtimeTest,
  TestSetup,
  waitForChannelSubscribed,
} from './helpers/setup'

const defaultTimeout = 1000

let channel: RealtimeChannel
let testSetup: TestSetup

beforeEach(() => {
  testSetup = setupRealtimeTest({
    useFakeTimers: true,
    timeout: defaultTimeout,
    socketHandlers: {
      phx_join: () => {},
    },
  })
  channel = testSetup.client.channel('test-postgres-validation')
})

afterEach(() => {
  testSetup.cleanup()
  vi.restoreAllMocks()
  channel.unsubscribe()
})

describe('PostgreSQL subscription validation', () => {
  test('should handle subscription when no postgres bindings exist', async () => {
    // No postgres_changes bindings added

    channel.subscribe()

    testSetup.mockServer.emit('message', phxJoinReply(channel, {}))

    await waitForChannelSubscribed(channel)
  })

  test('should successfully subscribe with matching postgres changes', async () => {
    const callbackSpy1 = vi.fn()
    const callbackSpy2 = vi.fn()

    // Subscribe with multiple postgres_changes bindings
    channel.on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'users',
        filter: 'id=eq.1',
      },
      callbackSpy1
    )

    channel.on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'posts',
      },
      callbackSpy2
    )

    // Simulate server response during subscription
    const serverResponse = {
      postgres_changes: [
        {
          event: 'INSERT',
          schema: 'public',
          table: 'users',
          filter: 'id=eq.1',
          id: 'server-id-1',
        },
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'posts',
          filter: undefined,
          id: 'server-id-2',
        },
      ],
    }

    channel.subscribe()

    testSetup.mockServer.emit('message', phxJoinReply(channel, serverResponse))

    await waitForChannelSubscribed(channel)
    // Verify channel is subscribed and bindings are enriched with server IDs
    expect(channel.bindings.postgres_changes.length).toBe(2)
    expect(channel.bindings.postgres_changes[0].id).toBe('server-id-1')
    expect(channel.bindings.postgres_changes[1].id).toBe('server-id-2')
  })

  test('should handle subscription errors for mismatched postgres changes', async () => {
    const errorCallbackSpy = vi.fn()

    // Subscribe with postgres_changes binding
    channel.on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'users',
      },
      vi.fn()
    )

    // Simulate server response with mismatched changes
    const serverResponse = {
      postgres_changes: [
        {
          event: 'UPDATE', // Different event from client binding
          schema: 'public',
          table: 'users',
          id: 'server-id-1',
        },
      ],
    }

    channel.subscribe(errorCallbackSpy)

    testSetup.mockServer.emit('message', phxJoinReply(channel, serverResponse))

    // Should call error callback and set errored state

    expect(errorCallbackSpy).toHaveBeenCalledWith('CHANNEL_ERROR', expect.any(Error))
    expect(channel.state).toBe(CHANNEL_STATES.errored)
  })
})

describe('PostgreSQL binding matching behavior', () => {
  test('should handle null/undefined server changes gracefully', async () => {
    const callbackSpy = vi.fn()

    channel.on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'users',
      },
      callbackSpy
    )

    channel.subscribe()

    testSetup.mockServer.emit('message', phxJoinReply(channel, {}))

    // Should complete successfully
    await waitForChannelSubscribed(channel)
  })

  test('should match exact postgres changes correctly', async () => {
    const callbackSpy = vi.fn()

    // Subscribe with specific filter
    channel.on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'users',
        filter: 'id=eq.1',
      },
      callbackSpy
    )

    channel.subscribe()

    // Simulate server response with matching change
    const serverResponse = {
      postgres_changes: [
        {
          event: 'INSERT',
          schema: 'public',
          table: 'users',
          filter: 'id=eq.1',
          id: 'server-id-1',
        },
      ],
    }

    testSetup.mockServer.emit('message', phxJoinReply(channel, serverResponse))

    // Should match and enrich binding
    await waitForChannelSubscribed(channel)
    expect(channel.bindings.postgres_changes[0].id).toBe('server-id-1')
  })

  test('should match postgres changes when filter is undefined', async () => {
    const callbackSpy = vi.fn()

    // Subscribe without specific filter
    channel.on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'users',
      },
      callbackSpy
    )

    channel.subscribe()

    // Simulate server response with matching change (no filter)
    const serverResponse = {
      postgres_changes: [
        {
          event: 'INSERT',
          schema: 'public',
          table: 'users',
          filter: undefined,
          id: 'server-id-1',
        },
      ],
    }

    testSetup.mockServer.emit('message', phxJoinReply(channel, serverResponse))

    // Should match successfully
    await waitForChannelSubscribed(channel)
    expect(channel.bindings.postgres_changes[0].id).toBe('server-id-1')
  })

  test('should match postgres changes when server returns null for optional fields', async () => {
    const callbackSpy = vi.fn()

    channel.on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'notifications',
      },
      callbackSpy
    )

    channel.subscribe()

    const serverResponse = {
      postgres_changes: [
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notifications',
          filter: null,
          id: 'server-id-1',
        },
      ],
    }

    testSetup.mockServer.emit('message', phxJoinReply(channel, serverResponse))

    // Should match successfully
    await waitForChannelSubscribed(channel)
    expect(channel.bindings.postgres_changes[0].id).toBe('server-id-1')
  })

  test('should match postgres changes when server omits optional filter field', async () => {
    const callbackSpy = vi.fn()

    channel.on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'notifications',
      },
      callbackSpy
    )

    channel.subscribe()

    const serverResponse = {
      postgres_changes: [
        {
          event: '*',
          schema: 'public',
          table: 'notifications',
          id: 'server-id-1',
        },
      ],
    }

    testSetup.mockServer.emit('message', phxJoinReply(channel, serverResponse))

    await waitForChannelSubscribed(channel)
    expect(channel.bindings.postgres_changes[0].id).toBe('server-id-1')
  })

  test.each([
    {
      description: 'should fail when event differs',
      clientFilter: { event: 'INSERT', schema: 'public', table: 'users' },
      serverChange: {
        event: 'UPDATE',
        schema: 'public',
        table: 'users',
        id: 'server-id',
      },
    },
    {
      description: 'should fail when schema differs',
      clientFilter: { event: 'INSERT', schema: 'public', table: 'users' },
      serverChange: {
        event: 'INSERT',
        schema: 'private',
        table: 'users',
        id: 'server-id',
      },
    },
    {
      description: 'should fail when table differs',
      clientFilter: { event: 'INSERT', schema: 'public', table: 'users' },
      serverChange: {
        event: 'INSERT',
        schema: 'public',
        table: 'posts',
        id: 'server-id',
      },
    },
    {
      description: 'should fail when filter differs',
      clientFilter: {
        event: 'INSERT',
        schema: 'public',
        table: 'users',
        filter: 'id=eq.1',
      },
      serverChange: {
        event: 'INSERT',
        schema: 'public',
        table: 'users',
        filter: 'id=eq.2',
        id: 'server-id',
      },
    },
  ])('$description', async ({ clientFilter, serverChange }) => {
    const errorCallbackSpy = vi.fn()

    // @ts-ignore simplified callback
    channel.on('postgres_changes', clientFilter, vi.fn())
    channel.subscribe(errorCallbackSpy)

    // Should call error callback when server change doesn't match client binding
    const serverResponse = { postgres_changes: [serverChange] }

    testSetup.mockServer.emit('message', phxJoinReply(channel, serverResponse))

    // Should trigger error callback and set errored state
    expect(errorCallbackSpy).toHaveBeenCalledWith('CHANNEL_ERROR', expect.any(Error))
    expect(channel.state).toBe(CHANNEL_STATES.errored)
  })
})

describe('Subscription error handling', () => {
  test('should handle subscription errors through public API', () => {
    const errorCallbackSpy = vi.fn()

    // Subscribe with error callback
    channel.subscribe(errorCallbackSpy)

    testSetup.mockServer.emit('message', phxJoinReply(channel, 'test subscription error', 'error'))

    // Should trigger error callback and set error state
    expect(errorCallbackSpy).toHaveBeenCalledWith('CHANNEL_ERROR', expect.any(Error))
    expect(channel.state).toBe(CHANNEL_STATES.errored)
  })

  test('should handle subscription errors without callback gracefully', () => {
    // Subscribe without error callback
    channel.subscribe()

    // Simulate subscription error
    const testError = new Error('test subscription error')

    // Should not throw when no error callback provided
    assert.doesNotThrow(() => {
      // @ts-ignore calling private method
      channel.joinPush.matchReceive({ status: 'error', response: testError })
    })

    expect(channel.state).toBe(CHANNEL_STATES.errored)
  })
})

describe('Postgres Changes Trigger Tests', () => {
  beforeEach(() => {
    channel = testSetup.client.channel('test-postgres-trigger')
  })

  afterEach(() => {
    channel.unsubscribe()
  })

  test('triggers when type is postgres_changes', () => {
    const spy = vi.fn()

    channel.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'test' }, spy)
    channel.bindings.postgres_changes[0].id = 'abc123'

    channel.channelAdapter.getChannel().trigger(
      'postgres_changes',
      {
        ids: ['abc123'],
        data: {
          type: 'INSERT',
          table: 'test',
          record: { id: 1 },
          schema: 'public',
          columns: [{ name: 'id', type: 'int4' }],
          commit_timestamp: '2000-01-01T00:01:01Z',
          errors: [],
        },
      },
      '1'
    )

    expect(spy).toHaveBeenCalledWith(
      {
        schema: 'public',
        table: 'test',
        commit_timestamp: '2000-01-01T00:01:01Z',
        eventType: 'INSERT',
        new: { id: 1 },
        old: {},
        errors: [],
      },
      '1',
      undefined // joinRef is undefined
    )
  })

  test('should trigger postgres_changes callback when ID matches', () => {
    const callbackSpy = vi.fn()

    // Add binding with specific ID (simulating server-assigned ID)
    channel.on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'test' },
      callbackSpy
    )
    channel.bindings.postgres_changes[0].id = 'abc123'

    // Trigger with matching ID
    channel.channelAdapter.getChannel().trigger(
      'postgres_changes',
      {
        ids: ['abc123'],
        data: {
          type: 'INSERT',
          table: 'test',
          record: { id: 1 },
          schema: 'public',
          columns: [{ name: 'id', type: 'int4' }],
          commit_timestamp: '2000-01-01T00:01:01Z',
          errors: [],
        },
      },
      '1'
    )

    // Should trigger callback
    expect(callbackSpy).toHaveBeenCalledTimes(1)
  })

  test('should not trigger postgres_changes callback when ID does not match', () => {
    const callbackSpy = vi.fn()

    // Add binding with specific ID (simulating server-assigned ID)
    channel.on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'test' },
      callbackSpy
    )
    channel.bindings.postgres_changes[0].id = 'abc123'

    // Trigger with different ID
    channel.channelAdapter.getChannel().trigger(
      'postgres_changes',
      {
        ids: ['different-id'],
        data: {
          type: 'INSERT',
          table: 'test',
          record: { id: 1 },
          schema: 'public',
          columns: [{ name: 'id', type: 'int4' }],
          commit_timestamp: '2000-01-01T00:01:01Z',
          errors: [],
        },
      },
      '1'
    )

    // Should not trigger callback
    expect(callbackSpy).toHaveBeenCalledTimes(0)
  })
})

describe('Generic event type overload', () => {
  test('should accept generic event type parameter without type errors', () => {
    const event: '*' | 'INSERT' | 'UPDATE' | 'DELETE' = 'INSERT'

    channel.on(
      'postgres_changes',
      {
        event,
        schema: 'public',
        table: 'users',
      },
      () => {}
    )

    expect(channel.bindings.postgres_changes.length).toBe(1)
    expect(channel.bindings.postgres_changes[0].filter.event).toBe('INSERT')
  })
})

describe('PostgreSQL payload transformation', () => {
  test('should transform postgres_changes payload when triggered', () => {
    const callbackSpy = vi.fn()

    channel.on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'users' },
      callbackSpy
    )
    channel.bindings.postgres_changes[0].id = 'abc123'

    // Trigger with postgres_changes payload
    channel.channelAdapter.getChannel().trigger(
      'postgres_changes',
      {
        ids: ['abc123'],
        data: {
          type: 'INSERT',
          schema: 'public',
          table: 'users',
          commit_timestamp: '2023-01-01T00:00:00Z',
          errors: [],
          columns: [{ name: 'id', type: 'int4' }],
          record: { id: 1, name: 'test' },
        },
      },
      '1'
    )

    // Verify callback received transformed payload
    expect(callbackSpy).toHaveBeenCalledTimes(1)
    const transformedPayload = callbackSpy.mock.calls[0][0]

    expect(transformedPayload.schema).toBe('public')
    expect(transformedPayload.table).toBe('users')
    expect(transformedPayload.eventType).toBe('INSERT')
    expect(transformedPayload.commit_timestamp).toBe('2023-01-01T00:00:00Z')
    expect(transformedPayload.new).toStrictEqual({ id: 1, name: 'test' })
    expect(transformedPayload.errors).toStrictEqual([])
  })

  test.each([
    [64, 64, 1],
    [64, 8, 1],
    [8, 64, 1],
    [8, 8, 0],
    [64, 0, 1],
    [0, 64, 1],
    [0, 0, 0],
  ])(
    'should transform UPDATE records with %i new and %i old fields using %i column indexes',
    (newWidth, oldWidth, expectedIndexes) => {
      const callbackSpy = vi.fn()
      channel.on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'users' },
        callbackSpy
      )
      channel.bindings.postgres_changes[0].id = 'wide'

      const columns = Array.from({ length: 64 }, (_, index) => ({
        name: `value_${index}`,
        type: 'int4',
      }))
      // Count indexed metadata traversals, not the narrow Array.find lookups.
      const iteratorSpy = vi.spyOn(columns, Symbol.iterator)
      const record = newWidth
        ? Object.fromEntries(
            columns.slice(0, newWidth).map(({ name }, index) => [name, String(index)])
          )
        : null
      const oldRecord = oldWidth
        ? Object.fromEntries(
            columns.slice(0, oldWidth).map(({ name }, index) => [name, String(index - 1)])
          )
        : null

      const trigger = () =>
        channel.channelAdapter.getChannel().trigger(
          'postgres_changes',
          {
            ids: ['wide'],
            data: {
              type: 'UPDATE',
              schema: 'public',
              table: 'users',
              commit_timestamp: '2023-01-01T00:00:00Z',
              errors: [],
              columns,
              record,
              old_record: oldRecord,
            },
          },
          '1'
        )

      trigger()

      expect(callbackSpy).toHaveBeenCalledTimes(1)
      expect(iteratorSpy).toHaveBeenCalledTimes(expectedIndexes)
      const expected = {
        schema: 'public',
        table: 'users',
        commit_timestamp: '2023-01-01T00:00:00Z',
        eventType: 'UPDATE',
        new: Object.fromEntries(columns.slice(0, newWidth).map(({ name }, index) => [name, index])),
        old: Object.fromEntries(
          columns.slice(0, oldWidth).map(({ name }, index) => [name, index - 1])
        ),
        errors: [],
      }
      expect(callbackSpy.mock.calls[0][0]).toStrictEqual(expected)

      // A subsequent payload must get a fresh index, even with the same columns array.
      columns[0].type = 'text'
      trigger()
      expect(iteratorSpy).toHaveBeenCalledTimes(expectedIndexes * 2)
      if (newWidth) (expected.new as { [key: string]: string | number }).value_0 = '0'
      if (oldWidth) (expected.old as { [key: string]: string | number }).value_0 = '-1'
      expect(callbackSpy.mock.calls[1][0]).toStrictEqual(expected)
    }
  )

  test('should pass through non-postgres payloads unchanged', () => {
    const callbackSpy = vi.fn()

    // @ts-ignore type of event not supported
    channel.on('test_event', {}, callbackSpy)

    // Trigger with regular payload
    const originalPayload = { event: 'test', data: 'simple' }
    channel.channelAdapter.getChannel().trigger('test_event', originalPayload, '2', '1')

    // Verify callback received original payload unchanged
    expect(callbackSpy).toHaveBeenCalledWith(originalPayload, '2', '1')
  })

  test('should transform UPDATE/DELETE postgres changes with old_record data', () => {
    const callbackSpy = vi.fn()

    channel.on('postgres_changes', { event: '*', schema: 'public', table: 'users' }, callbackSpy)

    // Test UPDATE event with old_record
    channel.channelAdapter.getChannel().trigger(
      'postgres_changes',
      {
        ids: ['update123'],
        data: {
          type: 'UPDATE',
          schema: 'public',
          table: 'users',
          commit_timestamp: '2023-01-01T00:00:00Z',
          errors: [],
          columns: [
            { name: 'id', type: 'int4' },
            { name: 'name', type: 'text' },
          ],
          record: { id: 1, name: 'updated' },
          old_record: { id: 1, name: 'original' },
        },
      },
      '1'
    )

    // Verify callback received transformed payload with old data
    expect(callbackSpy).toHaveBeenCalledTimes(1)
    const updatePayload = callbackSpy.mock.calls[0][0]

    expect(updatePayload.eventType).toBe('UPDATE')
    expect(updatePayload.new).toStrictEqual({ id: 1, name: 'updated' })
    expect(updatePayload.old).toStrictEqual({ id: 1, name: 'original' })

    // Test DELETE event with old_record
    callbackSpy.mockClear()
    channel.channelAdapter.getChannel().trigger(
      'postgres_changes',
      {
        ids: ['delete123'],
        data: {
          type: 'DELETE',
          schema: 'public',
          table: 'users',
          commit_timestamp: '2023-01-01T00:00:00Z',
          errors: [],
          columns: [
            { name: 'id', type: 'int4' },
            { name: 'name', type: 'text' },
          ],
          old_record: { id: 2, name: 'deleted' },
        },
      },
      '1'
    )

    // Verify callback received transformed payload with old data
    expect(callbackSpy).toHaveBeenCalledTimes(1)
    const deletePayload = callbackSpy.mock.calls[0][0]

    expect(deletePayload.eventType).toBe('DELETE')
    expect(deletePayload.old).toStrictEqual({ id: 2, name: 'deleted' })
  })
})

describe('PostgreSQL new filter features (select, AND, operators)', () => {
  const getJoinedPostgresChanges = () => channel.joinPush.payload().config.postgres_changes

  test('should forward `select` columns in the join payload', () => {
    channel.on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'users',
        select: ['id', 'first_name'],
      },
      vi.fn()
    )

    channel.subscribe()

    expect(getJoinedPostgresChanges()).toEqual([
      { event: '*', schema: 'public', table: 'users', select: ['id', 'first_name'] },
    ])
  })

  test('should forward comma-separated AND filters verbatim', () => {
    channel.on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'orders',
        filter: 'amount=gt.100,status=in.(open,pending)',
      },
      vi.fn()
    )

    channel.subscribe()

    expect(getJoinedPostgresChanges()[0].filter).toBe('amount=gt.100,status=in.(open,pending)')
  })

  test.each([
    'title=like.%foo%',
    'name=ilike.%BAR%',
    'deleted_at=is.null',
    'title=match.^foo',
    'status=not.in.(draft,archived)',
    'deleted_at=not.is.null',
  ])('should forward the `%s` filter verbatim (operators evaluated server-side)', (filter) => {
    channel.on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'posts', filter },
      vi.fn()
    )

    channel.subscribe()

    expect(getJoinedPostgresChanges()[0].filter).toBe(filter)
  })

  test('should subscribe successfully when the server echoes the `select` option', async () => {
    channel.on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'users',
        select: ['id'],
      },
      vi.fn()
    )

    const serverResponse = {
      postgres_changes: [
        {
          event: 'INSERT',
          schema: 'public',
          table: 'users',
          filter: undefined,
          select: ['id'],
          id: 'server-id-1',
        },
      ],
    }

    channel.subscribe()

    testSetup.mockServer.emit('message', phxJoinReply(channel, serverResponse))

    await waitForChannelSubscribed(channel)
    expect(channel.bindings.postgres_changes.length).toBe(1)
    expect(channel.bindings.postgres_changes[0].id).toBe('server-id-1')
    expect((channel.bindings.postgres_changes[0].filter as any).select).toEqual(['id'])
  })

  test('should serialize a postgresChangesFilter() builder into the join payload', () => {
    channel.on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'orders',
        filter: postgresChangesFilter()
          .gt('amount', 100)
          .not('status', 'in', ['draft', 'archived']),
      },
      vi.fn()
    )

    channel.subscribe()

    // The builder is normalized to a string before reaching the binding/payload.
    expect(channel.bindings.postgres_changes[0].filter.filter).toBe(
      'amount=gt.100,status=not.in.(draft,archived)'
    )
    expect(getJoinedPostgresChanges()[0].filter).toBe(
      'amount=gt.100,status=not.in.(draft,archived)'
    )
  })

  test('a string filter and the equivalent builder produce identical wire output', () => {
    const stringChannel = testSetup.client.channel('string-filter')
    stringChannel.on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'users', filter: 'id=eq.1' },
      vi.fn()
    )
    stringChannel.subscribe()
    const stringFilter = stringChannel.joinPush.payload().config.postgres_changes[0].filter

    const builderChannel = testSetup.client.channel('builder-filter')
    builderChannel.on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'users',
        filter: postgresChangesFilter().eq('id', 1),
      },
      vi.fn()
    )
    builderChannel.subscribe()
    const builderFilter = builderChannel.joinPush.payload().config.postgres_changes[0].filter

    // Backward compatible: string is forwarded as-is and matches the builder output.
    expect(stringFilter).toBe('id=eq.1')
    expect(builderFilter).toBe(stringFilter)

    stringChannel.unsubscribe()
    builderChannel.unsubscribe()
  })

  test('should match server bindings when a builder filter is used', async () => {
    channel.on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'users',
        filter: postgresChangesFilter().eq('id', 1),
      },
      vi.fn()
    )

    const serverResponse = {
      postgres_changes: [
        {
          event: 'INSERT',
          schema: 'public',
          table: 'users',
          filter: 'id=eq.1',
          id: 'server-id-1',
        },
      ],
    }

    channel.subscribe()

    testSetup.mockServer.emit('message', phxJoinReply(channel, serverResponse))

    await waitForChannelSubscribed(channel)
    expect(channel.bindings.postgres_changes[0].id).toBe('server-id-1')
  })

  test('does not mutate the caller-provided options object', () => {
    const builder = postgresChangesFilter().eq('id', 1)
    const options = { event: 'INSERT' as const, schema: 'public', table: 'users', filter: builder }

    channel.on('postgres_changes', options, vi.fn())
    channel.subscribe()

    // The caller's object still references the builder; only the stored binding is a string.
    expect(options.filter).toBe(builder)
    expect(channel.bindings.postgres_changes[0].filter.filter).toBe('id=eq.1')
  })

  test('snapshots the builder at on() — later mutation does not affect the binding', () => {
    const builder = postgresChangesFilter().eq('id', 1)

    channel.on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'users', filter: builder },
      vi.fn()
    )
    channel.subscribe()

    // Mutating the builder afterwards must not change the already-stored filter.
    builder.gt('age', 18)
    expect(channel.bindings.postgres_changes[0].filter.filter).toBe('id=eq.1')
    expect(builder.build()).toBe('id=eq.1,age=gt.18')
  })

  test('normalizes any object exposing build() (duck-typed, cross-realm safe)', () => {
    channel.on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'users',
        // Simulates a builder from a duplicate package copy where `instanceof` fails.
        filter: { build: () => 'id=eq.1' } as any,
      },
      vi.fn()
    )
    channel.subscribe()

    expect(getJoinedPostgresChanges()[0].filter).toBe('id=eq.1')
  })
})

describe('Duplicate postgres_changes bindings', () => {
  const pgFilter = {
    event: 'INSERT' as const,
    schema: 'public',
    table: 'comments',
    filter: 'pechakucha_id=eq.1',
  }

  test('should ignore a re-registered identical filter and log an error', () => {
    const logSpy = vi.spyOn(testSetup.client, 'log')
    const callbackSpy1 = vi.fn()
    const callbackSpy2 = vi.fn()

    channel.on('postgres_changes', pgFilter, callbackSpy1)
    channel.on('postgres_changes', pgFilter, callbackSpy2)

    expect(channel.bindings.postgres_changes.length).toBe(1)
    expect(channel.bindings.postgres_changes[0].callback).toBe(callbackSpy1)
    expect(logSpy).toHaveBeenCalledWith(
      'error',
      expect.stringContaining('duplicate `postgres_changes` binding'),
      pgFilter
    )
  })

  test('should send the deduplicated filter list in the join payload', () => {
    channel.on('postgres_changes', pgFilter, vi.fn())
    channel.on('postgres_changes', pgFilter, vi.fn())

    channel.subscribe()

    expect(channel.joinPush.payload().config.postgres_changes).toEqual([pgFilter])
  })

  test('should subscribe without a binding mismatch when a duplicate was registered', async () => {
    const subscribeSpy = vi.fn()

    channel.on('postgres_changes', pgFilter, vi.fn())
    channel.on('postgres_changes', pgFilter, vi.fn())

    channel.subscribe(subscribeSpy)

    testSetup.mockServer.emit(
      'message',
      phxJoinReply(channel, { postgres_changes: [{ ...pgFilter, id: 'server-id-1' }] })
    )

    await waitForChannelSubscribed(channel)
    expect(subscribeSpy).not.toHaveBeenCalledWith('CHANNEL_ERROR', expect.any(Error))
    expect(channel.bindings.postgres_changes[0].id).toBe('server-id-1')
  })

  test('should treat a builder filter as a duplicate of the equivalent string filter', () => {
    channel.on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'orders', filter: 'amount=gt.100' },
      vi.fn()
    )
    channel.on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'orders',
        filter: postgresChangesFilter().gt('amount', 100),
      },
      vi.fn()
    )

    expect(channel.bindings.postgres_changes.length).toBe(1)
  })

  test.each([
    ['event', { ...pgFilter, event: 'UPDATE' as const }],
    ['schema', { ...pgFilter, schema: 'private' }],
    ['table', { ...pgFilter, table: 'posts' }],
    ['filter', { ...pgFilter, filter: 'pechakucha_id=eq.2' }],
    ['select', { ...pgFilter, select: ['id'] }],
  ])('should keep both bindings when %s differs', (_field, otherFilter) => {
    channel.on('postgres_changes', pgFilter, vi.fn())
    channel.on('postgres_changes', otherFilter, vi.fn())

    expect(channel.bindings.postgres_changes.length).toBe(2)
  })

  test('should treat an absent optional value and an explicit undefined as the same filter', () => {
    channel.on('postgres_changes', { event: '*', schema: 'public', table: 'users' }, vi.fn())
    channel.on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'users', filter: undefined },
      vi.fn()
    )

    expect(channel.bindings.postgres_changes.length).toBe(1)
  })

  test('should not deduplicate broadcast or presence bindings', () => {
    const broadcastCallback1 = vi.fn()
    const broadcastCallback2 = vi.fn()

    channel.on('broadcast', { event: 'cursor' }, broadcastCallback1)
    channel.on('broadcast', { event: 'cursor' }, broadcastCallback2)
    channel.on('presence', { event: 'sync' }, vi.fn())
    channel.on('presence', { event: 'sync' }, vi.fn())

    expect(channel.bindings.broadcast.length).toBe(2)
    expect(channel.bindings.presence.length).toBe(2)
  })
})

describe('postgres_changes_options (wait for subscription confirmation)', () => {
  test('is omitted from the join payload when not configured', () => {
    channel.on('postgres_changes', { event: '*', schema: 'public', table: 'users' }, vi.fn())

    channel.subscribe()

    expect(channel.joinPush.payload().config).not.toHaveProperty('postgres_changes_options')
  })

  test('is forwarded to the join payload when configured', () => {
    const waitingChannel = testSetup.client.channel('test-postgres-wait', {
      config: { postgres_changes_options: { wait: true, timeout: 20000 } },
    })
    waitingChannel.on('postgres_changes', { event: '*', schema: 'public', table: 'users' }, vi.fn())

    waitingChannel.subscribe()

    expect(waitingChannel.joinPush.payload().config.postgres_changes_options).toEqual({
      wait: true,
      timeout: 20000,
    })

    waitingChannel.unsubscribe()
  })

  test('extends the join push timeout past the configured wait timeout', () => {
    const waitingChannel = testSetup.client.channel('test-postgres-wait-timeout', {
      config: { postgres_changes_options: { wait: true, timeout: 20000 } },
    })
    waitingChannel.on('postgres_changes', { event: '*', schema: 'public', table: 'users' }, vi.fn())

    waitingChannel.subscribe()

    expect(waitingChannel.joinPush.timeout).toBe(20000 + POSTGRES_CHANGES_WAIT_ERROR_GRACE)

    waitingChannel.unsubscribe()
  })

  test('defaults the wait timeout to 15000ms when wait is true but no timeout is given', () => {
    const waitingChannel = testSetup.client.channel('test-postgres-wait-default-timeout', {
      config: { postgres_changes_options: { wait: true } },
    })
    waitingChannel.on('postgres_changes', { event: '*', schema: 'public', table: 'users' }, vi.fn())

    waitingChannel.subscribe()

    expect(waitingChannel.joinPush.timeout).toBe(15000 + POSTGRES_CHANGES_WAIT_ERROR_GRACE)

    waitingChannel.unsubscribe()
  })

  test('does not extend the join push timeout when there are no postgres_changes bindings', () => {
    const waitingChannel = testSetup.client.channel('test-postgres-wait-no-bindings', {
      config: { postgres_changes_options: { wait: true, timeout: 20000 } },
    })

    waitingChannel.subscribe()

    expect(waitingChannel.joinPush.timeout).toBe(defaultTimeout)

    waitingChannel.unsubscribe()
  })

  test('does not extend the join push timeout when wait is false', () => {
    const waitingChannel = testSetup.client.channel('test-postgres-wait-disabled', {
      config: { postgres_changes_options: { wait: false, timeout: 20000 } },
    })
    waitingChannel.on('postgres_changes', { event: '*', schema: 'public', table: 'users' }, vi.fn())

    waitingChannel.subscribe()

    expect(waitingChannel.joinPush.timeout).toBe(defaultTimeout)

    waitingChannel.unsubscribe()
  })

  test('does not shrink an explicitly larger subscribe() timeout', () => {
    const waitingChannel = testSetup.client.channel('test-postgres-wait-larger-timeout', {
      config: { postgres_changes_options: { wait: true, timeout: 5000 } },
    })
    waitingChannel.on('postgres_changes', { event: '*', schema: 'public', table: 'users' }, vi.fn())

    waitingChannel.subscribe(undefined, 30000)

    expect(waitingChannel.joinPush.timeout).toBe(30000)

    waitingChannel.unsubscribe()
  })

  describe('subscribe() callback behavior', () => {
    test('reports SUBSCRIBED only once the server replies ok', async () => {
      const waitingChannel = testSetup.client.channel('test-wait-subscribed', {
        config: { postgres_changes_options: { wait: true, timeout: 5000 } },
      })
      waitingChannel.on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'users' },
        vi.fn()
      )

      const statuses: string[] = []
      waitingChannel.subscribe((status) => statuses.push(status))

      await vi.advanceTimersByTimeAsync(4000)
      expect(statuses).toEqual([])

      testSetup.mockServer.emit(
        'message',
        phxJoinReply(waitingChannel, {
          postgres_changes: [{ event: '*', schema: 'public', table: 'users', id: 'srv-1' }],
        })
      )

      await waitForChannelSubscribed(waitingChannel)
      expect(statuses).toEqual(['SUBSCRIBED'])

      waitingChannel.unsubscribe()
    })

    test("surfaces the server's timeout rejection as CHANNEL_ERROR before the client gives up", async () => {
      const waitTimeout = 5000
      const waitingChannel = testSetup.client.channel('test-wait-server-timeout', {
        config: { postgres_changes_options: { wait: true, timeout: waitTimeout } },
      })
      waitingChannel.on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'users' },
        vi.fn()
      )

      const seen: { status: string; message?: string }[] = []
      waitingChannel.subscribe((status, err) => seen.push({ status, message: err?.message }))

      await vi.advanceTimersByTimeAsync(waitTimeout + 5000)

      expect(seen).toEqual([])

      testSetup.mockServer.emit(
        'message',
        phxJoinReply(
          waitingChannel,
          {
            reason: `PostgresChangesSubscribeTimeout: Timed out after ${waitTimeout}ms waiting for the postgres_changes subscription`,
          },
          'error'
        )
      )

      await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0))

      expect(seen[0].status).toBe('CHANNEL_ERROR')
      expect(seen[0].message).toContain('PostgresChangesSubscribeTimeout')

      waitingChannel.unsubscribe()
    })

    test('reports TIMED_OUT only when the server never replies at all', async () => {
      const waitingChannel = testSetup.client.channel('test-wait-no-reply', {
        config: { postgres_changes_options: { wait: true, timeout: 5000 } },
      })
      waitingChannel.on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'users' },
        vi.fn()
      )

      const statuses: string[] = []
      waitingChannel.subscribe((status) => statuses.push(status))

      await vi.advanceTimersByTimeAsync(5000 + POSTGRES_CHANGES_WAIT_ERROR_GRACE - 1)
      expect(statuses).toEqual([])

      await vi.advanceTimersByTimeAsync(10)
      expect(statuses).toContain('TIMED_OUT')

      waitingChannel.unsubscribe()
    })
  })
})
