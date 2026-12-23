import { expect } from 'tstyche'
import { PostgrestClient } from '../../src/index'
import { Database } from '../types.override'

const REST_URL = 'http://localhost:54321/rest/v1'
const selection = 'id.sum(), id.avg(), id.min(), id.max(), count(), total:id.sum()::text'

type Expected =
  | {
      sum: number | null
      avg: number | null
      min: number | null
      max: number | null
      count: number
      total: string | null
    }[]
  | null

const typedClient = new PostgrestClient<Database>(REST_URL)
const { data: typed } = await typedClient.from('messages').select(selection)
expect(typed).type.toBe<Expected>()

const untypedClient = new PostgrestClient(REST_URL)
const { data: untyped } = await untypedClient.from('messages').select(selection)
expect(untyped).type.toBe<Expected>()

const { data: spread } = await untypedClient
  .from('messages')
  .select('...channels(total:id.sum()::text, count:id.count())')
expect(spread).type.toBe<{ total: string | null; count: number }[] | null>()
