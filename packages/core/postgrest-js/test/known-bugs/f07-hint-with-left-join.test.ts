import { expectType, TypeEqual } from '../types'
import { postgrest } from './client'

// parser.ts documents `field!hint!left(nodes)`; PostgREST embeds are left joins by default.
test('F7: rel!hint!left(...) parses like rel!hint(...)', async () => {
  const left = await postgrest
    .from('messages')
    .select('id, users!username!left(status)')
    .eq('id', 2)
  const plain = await postgrest.from('messages').select('id, users!username(status)').eq('id', 2)
  if (left.error) throw left.error
  if (plain.error) throw plain.error
  expect(left.data).toEqual(plain.data)
  expectType<TypeEqual<typeof left.data, typeof plain.data>>(true)
})
