import { PostgrestClient } from '../src/index'
import { expectType, TypeEqual } from './types'

const postgrest = new PostgrestClient('http://localhost:54321/rest/v1')

// The response of a write is read from the physical tables under the statement's snapshot: the rows the statement writes
// are invisible to it. A to-one embed of another relation finds its row like a read does; a to-one embed of the written
// relation itself can answer null for a row written by the same statement.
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

  test('of another relation is proven like a read: its NOT NULL validated key finds its row', async () => {
    const res = await postgrest
      .from('messages')
      .insert({ username, channel_id: channelId, message: 'a' })
      .select('id, channels(id)')
    expect(res.error).toBeNull()
    type Result = Exclude<typeof res.data, null>
    expectType<TypeEqual<Result, { id: number; channels: { id: number } }[]>>(true)
    expect(res.data![0].channels).toEqual({ id: channelId })
  })

  test('of the written relation is nullable: a row of the same statement is invisible to it', async () => {
    const ids = [9001, 9002]
    try {
      const res = await postgrest
        .from('collections')
        .insert([
          { id: ids[0], parent_id: null },
          { id: ids[1], parent_id: ids[0] },
        ])
        .select('id, parent:parent_id(id)')
      expect(res.error).toBeNull()
      type Result = Exclude<typeof res.data, null>
      expectType<TypeEqual<Result, { id: number; parent: { id: number } | null }[]>>(true)
      expect(res.data).toEqual([
        { id: ids[0], parent: null },
        { id: ids[1], parent: null },
      ])
    } finally {
      await postgrest.from('collections').delete().in('id', ids)
    }
  })
})
