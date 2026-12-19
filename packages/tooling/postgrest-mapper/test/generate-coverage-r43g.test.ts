import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { generateResult } from './support/declarations'

/**
 * Round 43, grading at the generator (F5). A `head: true` written in options that TypeScript widens is still sent as
 * HEAD, so the strict consumer's POST alternative is no body to contradict: a discarded filter of the rpc call is no
 * finding, and neither is a discarded `single`. An explain on a read keeps its finding (F2).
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

describe('F5: an rpc call whose widened options hold head: true', () => {
  const call = (options: string, discard: string) =>
    `  const options = ${options}
  const q = supabase.rpc('function_returning_row', {}, options)
  ${discard}
  return await q`

  it.each(['q.limit(1)', 'q.single()'])(
    'is no finding for a discarded %s',
    async (discard) => {
      expect(await run(call('{ head: true }', discard))).toEqual([])
    },
    120_000
  )

  it('is a finding for a discarded limit when the options send no head', async () => {
    expect(await run(call('{ get: true }', 'q.limit(1)'))).toEqual(['5 discarded-widening'])
  }, 120_000)

  it('is a finding for a discarded explain: the plan response has no count', async () => {
    expect(await run(call('{ head: true }', 'q.explain()'))).toEqual(['5 discarded-widening'])
  }, 120_000)
})
