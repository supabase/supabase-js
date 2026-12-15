import { PostgrestClient } from '../src/index'
import { expectType, TypeEqual } from './types'

const postgrest = new PostgrestClient('http://localhost:54321/rest/v1')

// The response of a write is read after the write, with the policies of the related table in force: a to-one embed of it
// can answer null even where the same select of a read never would.
describe('a to-one embed in the response of a write', () => {
  const username = 'write-embed-user'
  let channelId: number
  beforeAll(async () => {
    await postgrest.from('users').insert([{ username, status: 'ONLINE' }])
    const channel = await postgrest.from('channels').select('id').limit(1).single()
    channelId = channel.data!.id
  })
  afterAll(async () => {
    await postgrest.from('messages').delete().eq('username', username)
    await postgrest.from('users').delete().eq('username', username)
  })

  test('is nullable', async () => {
    const res = await postgrest
      .from('messages')
      .insert({ username, channel_id: channelId, message: 'a' })
      .select('id, channels(id)')
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, { id: number; channels: { id: number } | null }[]>>(true)
    expect(res.data![0].channels).toEqual({ id: channelId })
  })
})
