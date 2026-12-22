import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { generateResult } from './support/declarations'

/**
 * Round 38, rpc enumeration (`s114_*`, migration 114).
 * - F10: a call whose key set has exactly seven varying keys is fully enumerated (the one tail key is sent or absent next
 *   to every subset of the first six), so the coverage verdict is graded over every key set and is no finding where
 *   both overloads answer with a set.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

async function outcome(
  body: string,
  params: string
): Promise<{ findings: string[]; warnings: string[] }> {
  const source = `declare const supabase: any
export async function f(${params}) {
${body}
}
`
  const { coverage, warnings } = await generateResult(acquired, source)
  return { findings: coverage.map((c) => `${c.line} ${c.kind}`), warnings }
}

describe('F10: seven varying keys', () => {
  // `s114_search(a..g)` (every argument defaults) and `s114_search(x)` both return a set of rows. All seven keys are
  // parameters that may be `undefined`, so they are all maybe-keys: every key set of the call answers a set (or, for
  // the ones no overload takes, an error), and none of them depends on which keys are present (no warning either).
  it('is no finding and no warning when both overloads return sets', async () => {
    expect(
      await outcome(
        `  const q = supabase.rpc('s114_search', { a, b, c, d, e, f, g })
  q.limit(1)
  return await q`,
        'a?: number, b?: number, c?: number, d?: number, e?: number, f?: number, g?: number'
      )
    ).toEqual({ findings: [], warnings: [] })
  }, 120_000)
})
