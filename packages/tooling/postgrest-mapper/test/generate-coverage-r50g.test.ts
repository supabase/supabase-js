import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { generateResult } from './support/declarations'

/**
 * Round 50 F3, grading at the generator. A `get` that is written as `true` where the proof is withheld (a member of an
 * object with a method) keeps both planned methods, so the POST alternative a discarded `limit(1)` of a literal HEAD
 * select would have is not graded as a finding: where the unseen `get` decides the verdict, the request warns.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

/** the findings and the warnings of `body`, written in a function of `supabase` (the body starts at line 3) */
async function run(body: string): Promise<{ failures: string[]; warnings: string[] }> {
  const source = `declare const supabase: any
export async function f() {
${body}
}
`
  const { coverage, warnings } = await generateResult(acquired, source)
  return {
    failures: coverage.map((c) => `${c.line} ${c.kind}`),
    warnings: warnings.map((w) => w.replace(/^.*app\.ts:/, '').replace(/: .*/, '')),
  }
}

const CONFIG = `  const config = {
    get: true,
    label() { return 'read' },
  } as const`

describe('F3: a get that is written as true and not proven, a later literal HEAD', () => {
  const call = (
    options: string,
    discard: string,
    select = "'*', { head: true }",
    setup = CONFIG
  ) => `${setup}
  const q = supabase.rpc('function_returning_row', {}, ${options}).select(${select})
  ${discard}
  return await q`

  it.each(['q.limit(1)', 'q.single()', 'q.csv()', "q.eq('embed.id', 1)"])(
    'warns at the unseen get for a discarded %s, with no finding',
    async (discard) => {
      const { failures, warnings } = await run(call('{ get: config.get }', discard))
      expect(failures).toEqual([])
      expect(warnings).toEqual([expect.stringMatching(/^7:\d+ escaped-builder$/)])
    },
    120_000
  )

  it('keeps the finding of a get that is not written as true (control)', async () => {
    const { failures, warnings } = await run(
      call('{ get: flag }', 'q.csv()', undefined, '  const flag = Math.random() > 0.5')
    )
    expect(failures).toEqual(['5 discarded-widening'])
    expect(warnings).toEqual([])
  }, 120_000)

  it('keeps the finding of a discarded limit when the select sends no HEAD (control)', async () => {
    const { failures } = await run(call('{ get: config.get }', 'q.limit(1)', "'*'"))
    expect(failures).toEqual(['8 discarded-widening'])
  }, 120_000)
})
