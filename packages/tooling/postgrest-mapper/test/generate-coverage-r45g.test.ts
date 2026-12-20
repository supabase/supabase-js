import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { generateResult } from './support/declarations'

/**
 * Round 45, grading at the generator (F5). A proven `get: true` is kept through the select that turns it into HEAD:
 * the POST alternative that widened options plan is not sent, so a discarded body-only change (a filter, `limit`, a
 * response modifier, an embedded filter) is no finding. `explain` and a reselection keep theirs.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

/** the findings of `body`, written in a function of `supabase` (the body starts at line 3) */
async function run(body: string): Promise<string[]> {
  const source = `declare const supabase: any
export async function f() {
${body}
}
`
  const { coverage } = await generateResult(acquired, source)
  return coverage.map((c) => `${c.line} ${c.kind}`)
}

describe('F5: an rpc call whose proven GET a select turns into HEAD', () => {
  const call = (options: string, discard: string, select = "'*', { head: true }") =>
    `  const options = ${options}
  const q = supabase.rpc('function_returning_row', {}, options).select(${select})
  ${discard}
  return await q`
  const inline = (discard: string) =>
    `  const q = supabase.rpc('function_returning_row', {}, { get: true }).select('*', { head: true })
  ${discard}
  return await q`

  it.each(['q.limit(1)', 'q.single()', "q.eq('embed.id', 1)"])(
    'is no finding for a discarded %s of widened options',
    async (discard) => {
      expect(await run(call('{ get: true }', discard))).toEqual([])
    },
    120_000
  )

  it.each(['q.limit(1)', 'q.single()', "q.eq('embed.id', 1)"])(
    'is no finding for a discarded %s of an inline literal',
    async (discard) => {
      expect(await run(inline(discard))).toEqual([])
    },
    120_000
  )

  it('is a finding for a discarded explain: the plan response has no count', async () => {
    expect(await run(call('{ get: true }', 'q.explain()'))).toEqual(['5 discarded-widening'])
  }, 120_000)

  it('is a finding for a discarded limit when the select sends no HEAD', async () => {
    expect(await run(call('{ get: true }', 'q.limit(1)', "'*'"))).toEqual(['5 discarded-widening'])
  }, 120_000)
})
