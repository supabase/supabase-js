import { PostgrestClient } from '../src/index'
import { Database } from './types.override'

const REST_URL = 'http://localhost:54321/rest/v1'

const withPrefer = (prefer: string) =>
  new PostgrestClient<Database>(REST_URL, { headers: { Prefer: prefer } })

const headerOf = (builder: unknown) => (builder as any).headers.get('Prefer')

/**
 * PostgREST resolves a repeated preference to the first value it recognises,
 * not the first token sharing a key: `parsePrefs` looks each token up in a map
 * of known values and takes the head of the matches. An unrecognised value in
 * front of a valid one is skipped, so a per-call preference has to replace the
 * client's rather than follow it.
 */

describe('upsert() resolution', () => {
  test('replaces a client resolution', () => {
    const q = withPrefer('resolution=ignore-duplicates').from('users').upsert({ username: 'x' })
    expect(headerOf(q)).toBe('resolution=merge-duplicates')
  })

  test('replaces a client resolution when ignoreDuplicates is true', () => {
    const q = withPrefer('resolution=merge-duplicates')
      .from('users')
      .upsert({ username: 'x' }, { ignoreDuplicates: true })
    expect(headerOf(q)).toBe('resolution=ignore-duplicates')
  })

  test('sends a resolution when the client set none', () => {
    const q = withPrefer('timezone=UTC').from('users').upsert({ username: 'x' })
    expect(headerOf(q)).toBe('timezone=UTC, resolution=merge-duplicates')
  })

  test('replaces a client resolution the server does not recognise', () => {
    // Without a recognised resolution PostgREST builds no ON CONFLICT clause
    // and a colliding row fails with 23505.
    const q = withPrefer('resolution=ignore_duplicates').from('users').upsert({ username: 'x' })
    expect(headerOf(q)).toBe('resolution=merge-duplicates')
  })

  test('keeps unrelated client preferences', () => {
    const q = withPrefer('timezone=UTC, resolution=ignore-duplicates, count=planned')
      .from('users')
      .upsert({ username: 'x' }, { count: 'exact' })
    expect(headerOf(q)).toBe('timezone=UTC, resolution=merge-duplicates, count=exact')
  })
})

describe('a mutation without select() replaces a client count', () => {
  test.each([
    ['insert', (c: any) => c.from('users').insert({ username: 'x' }, { count: 'exact' })],
    ['update', (c: any) => c.from('users').update({ status: 'ONLINE' }, { count: 'exact' })],
    ['delete', (c: any) => c.from('users').delete({ count: 'exact' })],
    ['upsert', (c: any) => c.from('users').upsert({ username: 'x' }, { count: 'exact' })],
  ])('%s', (_name, build) => {
    const header = headerOf(build(withPrefer('timezone=Asia/Tashkent, count=planned')))
    expect(header).toContain('timezone=Asia/Tashkent')
    expect(header).toContain('count=exact')
    expect(header).not.toContain('count=planned')
  })
})

describe('against a real PostgREST', () => {
  const TEST_USER = 'prefer_conflict_user'

  afterEach(async () => {
    await new PostgrestClient<Database>(REST_URL).from('users').delete().eq('username', TEST_USER)
  })

  const seedOnline = async () => {
    const { error } = await new PostgrestClient<Database>(REST_URL)
      .from('users')
      .insert({ username: TEST_USER, status: 'ONLINE' })
    expect(error).toBeNull()
  }

  const statusOf = async () => {
    const { data, error } = await new PostgrestClient<Database>(REST_URL)
      .from('users')
      .select('status')
      .eq('username', TEST_USER)
      .single()
    expect(error).toBeNull()
    return data?.status
  }

  test('a bare upsert merges a duplicate under a client resolution=ignore-duplicates', async () => {
    await seedOnline()

    const { error } = await withPrefer('resolution=ignore-duplicates')
      .from('users')
      .upsert({ username: TEST_USER, status: 'OFFLINE' })

    expect(error).toBeNull()
    expect(await statusOf()).toBe('OFFLINE')
  })

  test('ignoreDuplicates leaves a duplicate unchanged', async () => {
    await seedOnline()

    const { error } = await withPrefer('resolution=merge-duplicates')
      .from('users')
      .upsert({ username: TEST_USER, status: 'OFFLINE' }, { ignoreDuplicates: true })

    expect(error).toBeNull()
    expect(await statusOf()).toBe('ONLINE')
  })

  test('an unrecognised client resolution does not prevent the merge', async () => {
    await seedOnline()

    const { error } = await withPrefer('resolution=ignore_duplicates')
      .from('users')
      .upsert({ username: TEST_USER, status: 'OFFLINE' })

    expect(error).toBeNull()
    expect(await statusOf()).toBe('OFFLINE')
  })

  test('select() returns rows under a client return=minimal', async () => {
    const { data, error } = await withPrefer('return=minimal')
      .from('users')
      .insert({ username: TEST_USER, status: 'ONLINE' })
      .select()

    expect(error).toBeNull()
    expect(data).not.toBeNull()
    expect(data?.[0]?.username).toBe(TEST_USER)
  })

  test('count=exact reports the row count under a client count=planned', async () => {
    const all = await new PostgrestClient<Database>(REST_URL).from('users').select('username')
    expect(all.error).toBeNull()

    const { count, error } = await withPrefer('count=planned')
      .from('users')
      .select('*', { count: 'exact', head: true })

    expect(error).toBeNull()
    expect(count).toBe(all.data!.length)
  })
})
