import { PostgrestClient } from '../src/index'
import { Database } from './types.override'

const REST_URL = 'http://localhost:54321/rest/v1'

function clientWithPrefer(prefer?: string) {
  return new PostgrestClient<Database>(REST_URL, {
    headers: prefer === undefined ? undefined : { Prefer: prefer },
  })
}

function preferHeader(builder: unknown): string | null {
  return (builder as any).headers.get('Prefer')
}

describe('per-call Prefer preferences replace conflicting client-level ones', () => {
  test('select() returns representation even when the client asks for minimal', () => {
    const query = clientWithPrefer('return=minimal')
      .from('users')
      .insert({ username: 'dragarcia' })
      .select()

    expect(preferHeader(query)).toBe('return=representation')
  })

  test('select() keeps unrelated client preferences', () => {
    const query = clientWithPrefer('return=minimal, timezone=UTC')
      .from('users')
      .upsert({ username: 'dragarcia' })
      .select('id')

    expect(preferHeader(query)).toBe(
      'timezone=UTC, resolution=merge-duplicates, return=representation'
    )
  })

  test('calling select() again does not repeat return=representation', () => {
    const query = clientWithPrefer('return=minimal')
      .from('users')
      .insert({ username: 'dragarcia' })
      .select('username')
      .select('id')

    expect(preferHeader(query)).toBe('return=representation')
  })

  test('select count overrides a client count preference', () => {
    const query = clientWithPrefer('tx=rollback, count=planned')
      .from('users')
      .select('*', { count: 'exact' })

    expect(preferHeader(query)).toBe('tx=rollback, count=exact')
  })

  test('insert count and missing=default override client preferences', () => {
    const query = clientWithPrefer('return=minimal, count=exact')
      .from('users')
      .insert({ username: 'dragarcia' }, { count: 'planned', defaultToNull: false })

    expect(preferHeader(query)).toBe('return=minimal, count=planned, missing=default')
  })

  test('upsert resolution, count and missing=default override client preferences', () => {
    const query = clientWithPrefer('resolution=merge-duplicates, count=planned, missing=default')
      .from('users')
      .upsert(
        { username: 'dragarcia' },
        { ignoreDuplicates: true, count: 'exact', defaultToNull: false }
      )

    expect(preferHeader(query)).toBe('resolution=ignore-duplicates, count=exact, missing=default')
  })

  test('insert defaultToNull: true replaces a client missing=default', () => {
    const query = clientWithPrefer('return=minimal, missing=default')
      .from('users')
      .insert([{ username: 'dragarcia' }], { defaultToNull: true })

    expect(preferHeader(query)).toBe('return=minimal, missing=null')
  })

  test('upsert defaultToNull: true replaces a client missing=default', () => {
    const query = clientWithPrefer('missing=default')
      .from('users')
      .upsert([{ username: 'dragarcia' }], { defaultToNull: true })

    expect(preferHeader(query)).toBe('resolution=merge-duplicates, missing=null')
  })

  test('insert and upsert without defaultToNull keep a client missing preference', () => {
    const client = clientWithPrefer('missing=default')

    expect(preferHeader(client.from('users').insert([{ username: 'dragarcia' }]))).toBe(
      'missing=default'
    )
    expect(preferHeader(client.from('users').upsert([{ username: 'dragarcia' }]))).toBe(
      'missing=default, resolution=merge-duplicates'
    )
  })

  test('insert and upsert defaultToNull: true send missing=null without a client preference', () => {
    const client = clientWithPrefer()

    expect(
      preferHeader(
        client.from('users').insert([{ username: 'dragarcia' }], { defaultToNull: true })
      )
    ).toBe('missing=null')
    expect(
      preferHeader(
        client.from('users').upsert([{ username: 'dragarcia' }], { defaultToNull: true })
      )
    ).toBe('resolution=merge-duplicates, missing=null')
  })

  test('insert defaultToNull: false replaces a client missing=null', () => {
    const query = clientWithPrefer('missing=null')
      .from('users')
      .insert([{ username: 'dragarcia' }], { defaultToNull: false })

    expect(preferHeader(query)).toBe('missing=default')
  })

  test('insert and upsert without defaultToNull send no missing preference', () => {
    const client = clientWithPrefer()

    expect(preferHeader(client.from('users').insert([{ username: 'dragarcia' }]))).toBeNull()
    expect(preferHeader(client.from('users').upsert([{ username: 'dragarcia' }]))).toBe(
      'resolution=merge-duplicates'
    )
  })

  test('update count overrides a client count preference', () => {
    const query = clientWithPrefer('count=planned, timezone=UTC')
      .from('users')
      .update({ username: 'dragarcia' }, { count: 'exact' })

    expect(preferHeader(query)).toBe('timezone=UTC, count=exact')
  })

  test('delete count overrides a client count preference', () => {
    const query = clientWithPrefer('count=planned').from('users').delete({ count: 'exact' })

    expect(preferHeader(query)).toBe('count=exact')
  })
})
