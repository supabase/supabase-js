import { PostgrestClient } from '../src/index'
import { expectType, TypeEqual } from './types'

const REST_URL = 'http://localhost:54321/rest/v1'
const postgrest = new PostgrestClient(REST_URL)

// The column of `.order(column, { referencedTable })` is checked against the embed the option names, as `.order(column)`
// is against the root (`id` is a column of `messages`, not of `users`). The declarations come from the planner.
describe('order through referencedTable', () => {
  test('orders the embedded rows by a column of the embed', async () => {
    const res = await postgrest
      .from('users')
      .select('username, messages(id, message)')
      .eq('username', 'supabot')
      .order('id', { referencedTable: 'messages', ascending: false })
      .single()
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<
      TypeEqual<Result, { username: string; messages: { id: number; message: string | null }[] }>
    >(true)
    const ids = res.data!.messages.map((m) => m.id)
    expect(ids.length).toBeGreaterThan(1)
    expect(ids).toEqual([...ids].sort((a, b) => b - a))
  })

  test('foreignTable names the embed like referencedTable', async () => {
    const res = await postgrest
      .from('users')
      .select('username, messages(id)')
      .eq('username', 'supabot')
      .order('id', { foreignTable: 'messages' })
      .single()
    expect(res.error).toBeNull()
    const ids = res.data!.messages.map((m) => m.id)
    expect(ids).toEqual([...ids].sort((a, b) => a - b))
  })

  test('a nested embed is named by its dotted path', async () => {
    const res = await postgrest
      .from('users')
      .select('username, messages(id, channels(id, slug))')
      .eq('username', 'supabot')
      .order('slug', { referencedTable: 'messages.channels' })
      .order('id', { referencedTable: 'messages', ascending: false })
      .single()
    expect(res.error).toBeNull()
    const ids = res.data!.messages.map((m) => m.id)
    expect(ids).toEqual([...ids].sort((a, b) => b - a))
  })

  test('a column the embed does not have is a type error, and the server rejects it', async () => {
    const res = await postgrest
      .from('users')
      .select('username, messages(id)')
      // @ts-expect-error unresolved order column `status`: no column or computed field status on public.messages
      .order('status', { referencedTable: 'messages' })
    expect(res.error?.code).toBe('42703')
  })

  test('a table that is not an embed of the select is a type error, and the server rejects it', async () => {
    const res = await postgrest
      .from('users')
      .select('username')
      // @ts-expect-error PGRST108: 'messages' is not an embedded resource in this request
      .order('id', { referencedTable: 'messages' })
    expect(res.error?.code).toBe('PGRST108')
  })

  test('a table the type cannot pin to one embed leaves the column unchecked', async () => {
    const table = 'messages' as string
    const res = await postgrest
      .from('users')
      .select('username, messages(id)')
      .order('status', { referencedTable: table })
    expect(res.error?.code).toBe('42703')
  })
  test("a computed field and a system column are columns to order by, the root's or the embed's", async () => {
    const root = await postgrest.from('messages').select('id, message').order('blurb_message')
    expect(root.error).toBeNull()
    const embed = await postgrest
      .from('users')
      .select('username, messages(id)')
      .eq('username', 'supabot')
      .order('blurb_message', { referencedTable: 'messages' })
      .single()
    expect(embed.error).toBeNull()
    const system = await postgrest.from('messages').select('id').order('ctid')
    expect(system.error).toBeNull()
    const systemEmbed = await postgrest
      .from('users')
      .select('username, messages(id)')
      .eq('username', 'supabot')
      .order('ctid', { referencedTable: 'messages' })
      .single()
    expect(systemEmbed.error).toBeNull()
  })

  test('options that may be undefined are checked as the root, or not at all', async () => {
    const bag = Math.random() > 2 ? { referencedTable: 'messages' as const } : undefined
    const res = await postgrest
      .from('users')
      .select('username, messages(id)')
      .eq('username', 'supabot')
      .order('status', bag)
      .single()
    expect(res.error).toBeNull()
  })

  describe('before the select of an rpc or a mutation', () => {
    const username = 'ordered-embed-user'
    beforeAll(async () => {
      await postgrest.from('users').insert([{ username, status: 'ONLINE' }])
      const channel = await postgrest.from('channels').select('id').limit(1).single()
      await postgrest.from('messages').insert([
        { username, channel_id: channel.data!.id, message: 'a' },
        { username, channel_id: channel.data!.id, message: 'b' },
        { username, channel_id: channel.data!.id, message: 'c' },
      ])
    })
    afterAll(async () => {
      await postgrest.from('messages').delete().eq('username', username)
      await postgrest.from('users').delete().eq('username', username)
    })

    test('an rpc leaves the order of an embed to the select that follows', async () => {
      const res = await postgrest
        .rpc('set_users_offline', { name_param: username })
        .order('id', { referencedTable: 'messages', ascending: false })
        .select('username, messages(id)')
      expect(res.error).toBeNull()
      const ids = res.data![0].messages.map((m) => m.id)
      expect(ids).toHaveLength(3)
      expect(ids).toEqual([...ids].sort((a, b) => b - a))
    })

    test('an update leaves the order of an embed to the select that follows', async () => {
      const res = await postgrest
        .from('users')
        .update({ status: 'ONLINE' })
        .eq('username', username)
        .order('id', { referencedTable: 'messages', ascending: false })
        .select('username, messages(id)')
      expect(res.error).toBeNull()
      const ids = res.data![0].messages.map((m) => m.id)
      expect(ids).toHaveLength(3)
      expect(ids).toEqual([...ids].sort((a, b) => b - a))
    })
  })
})
