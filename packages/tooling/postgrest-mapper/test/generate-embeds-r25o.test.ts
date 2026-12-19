import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateText } from './support/declarations'

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const declarationsOf = (source: string): Promise<string> => generateText(acquired, source)

/** The `embeds` of the first entry of `SupabaseSelects`. */
function embedsOf(text: string): string {
  const start = text.indexOf('interface SupabaseSelects {')
  expect(start).toBeGreaterThanOrEqual(0)
  const from = text.indexOf('embeds:', start)
  expect(from).toBeGreaterThanOrEqual(0)
  const end = text.indexOf('\n  }', start)
  return text.slice(from, end)
}

describe('the embeds that output nothing are candidates for a legacy name', () => {
  it('prints the empty left child of a parent that a name can bind to, without outputs', async () => {
    const text = await declarationsOf(
      `supabase.from('messages').select('id, a:channels(id, channel_details(id)), b:channels(id, channel_details())')`
    )
    const embeds = embedsOf(text)
    expect(embeds).toMatch(/'b\.channel_details': \{[^}]*outputs: \[\]/s)
    expect(embeds).toMatch(/'a\.channel_details': \{[^}]*outputs: \[\['a', 'channel_details'\]\]/s)
  }, 180_000)

  it('prints an empty embed next to the embed that answers to its relation name', async () => {
    const text = await declarationsOf(
      `supabase.from('messages').select('id, a:channels(), channels:users(username)')`
    )
    const embeds = embedsOf(text)
    expect(embeds).toMatch(/\ba: \{[^}]*rels: \['channels'\][^}]*outputs: \[\]/s)
    expect(embeds).toMatch(/\bchannels: \{[^}]*rels: \['users'\]/s)
  }, 180_000)

  it('prints an embed nested under an empty one', async () => {
    const text = await declarationsOf(
      `supabase.from('messages').select('id, a:channels(b:channel_details()), channels(id)')`
    )
    const embeds = embedsOf(text)
    expect(embeds).toMatch(/'a\.b': \{[^}]*outputs: \[\]/s)
  }, 180_000)

  it('leaves an embed with outputs as it was', async () => {
    const text = await declarationsOf(`supabase.from('messages').select('id, channels(id)')`)
    expect(embedsOf(text)).toMatch(
      /channels: \{[^}]*outputs: \[\['channels'\]\][^}]*join: 'left'[^}]*cardinality: 'one'/s
    )
  }, 180_000)
})

// the chains of the round-25 witnesses, as the application writes them and as the consumer checks them
const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`
const CHAINS = `
const parents = supabase
  .from('messages')
  .select('id, a:channels(id, slug:channel_details(id)), b:channels(id)')
  .not('channels.slug', 'is', null)
  .eq('b.id', 3)
const emptyChild = supabase
  .from('messages')
  .select('id, a:channels(id, channel_details(id)), b:channels(id, channel_details())')
  .not('channels.channel_details', 'is', null)
  .eq('b.id', 3)
const emptyOrder = supabase
  .from('messages')
  .select('id, a:channels(), channels:users(username, messages(id))')
  .order('slug', { referencedTable: 'channels' })
const read = () => supabase.from('channels').select('id, actual:slug, slug:channel_details(id)')
const shadowed = read().not('slug', 'is', null)
`
const EXPECTED = `
type _a = Expect<Equal<Data<typeof parents>, {
  id: number
  a: { id: number; slug: { id: number } | null } | null
  b: { id: number } | null
}[]>>
type _b = Expect<Equal<Data<typeof emptyChild>, {
  id: number
  a: { id: number; channel_details: { id: number } | null } | null
  b: { id: number } | null
}[]>>
type _c = Expect<Equal<Data<typeof emptyOrder>, {
  id: number
  channels: { username: string; messages: { id: number }[] } | null
}[]>>
type _d = Expect<Equal<Data<typeof shadowed>, { id: number; actual: string | null; slug: { id: number } | null }[]>>
`

describe('a name that more than one embed answers to', () => {
  it('proves no embed present and no order harmless, whichever embed the request binds the name to', async () => {
    const text = await declarationsOf(CHAINS)
    const consumer = `
import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
${CHAINS}
${EXPECTED}`
    const { byFile, output } = typecheckConsumer({
      files: { 'db.d.ts': text, 'helpers.ts': HELPERS, 'consumer.ts': consumer },
    })
    expect(byFile.get('db.d.ts') ?? []).toEqual([])
    expect({ output, errors: byFile.get('consumer.ts') ?? [] }).toEqual({ output, errors: [] })
  }, 180_000)
})
