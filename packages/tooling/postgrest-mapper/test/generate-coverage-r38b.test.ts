import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { generateResult } from './support/declarations'

/**
 * Round 38, the proof contract at the generator (`s106_pick`, `s114_both`).
 * - A warning the generator decides (a finding that only some key sets give) is a warning of its request like any the
 *   scanner gives: a finding of the request that takes effect after it is no finding, one before it stands.
 * - A `match` whose every property may be `undefined` sends nothing then, so on an rpc root it is graded by the
 *   functions like a finding that only some key sets give.
 * - A key set that no overload takes, or that several do, is a dispatch error: it is left out of the grading.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

/** the findings and the warnings of `body`, written in a function of `supabase` (the body starts at line 3) */
async function run(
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

describe('a warning the generator decides ends what is traced of its request', () => {
  // `s106_pick()` answers with a row and `s106_pick(p)` with a set: `{ p }` with `p` possibly `undefined` is either, so
  // the `limit` is a warning. `single` is a finding wherever the request is (it changes the response, whatever the key
  // set), as long as the request has not warned before it.
  const PARAMS = 'p: number | undefined'

  it('is no finding for a call that takes effect after the warning', async () => {
    const out = await run(
      `  const q = supabase.rpc('s106_pick', { p })
  q.limit(0)
  q.single()
  return await q`,
      PARAMS
    )
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([
      expect.stringMatching(/:4:\d+ escaped-builder: .*unless the call/),
    ])
  }, 120_000)

  it('keeps a finding that takes effect before the warning', async () => {
    const out = await run(
      `  const q = supabase.rpc('s106_pick', { p })
  q.single()
  q.limit(0)
  return await q`,
      PARAMS
    )
    expect(out.findings).toEqual(['4 discarded-widening'])
    expect(out.warnings).toEqual([
      expect.stringMatching(/:5:\d+ escaped-builder: .*unless the call/),
    ])
  }, 120_000)
})

describe('a match that may send nothing, on an rpc root', () => {
  const PARAMS = 'maybe: string | undefined'

  it('is a warning, not a finding, for a function that answers with a row', async () => {
    const out = await run(
      `  const q = supabase.rpc('s106_pick')
  q.match({ username: maybe })
  return await q`,
      PARAMS
    )
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([
      expect.stringMatching(/:4:\d+ escaped-builder: .*or sends nothing/),
    ])
  }, 120_000)

  it('is a finding when the property is sure', async () => {
    const out = await run(
      `  const q = supabase.rpc('s106_pick')
  q.match({ username: 'a' })
  return await q`,
      PARAMS
    )
    expect(out.findings).toEqual(['4 discarded-widening'])
    expect(out.warnings).toEqual([])
  }, 120_000)

  it('is neither for a function that answers with a set: a root filter keeps its shape', async () => {
    const out = await run(
      `  const q = supabase.rpc('s106_pick', { p: 1 })
  q.match({ username: maybe })
  return await q`,
      PARAMS
    )
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([])
  }, 120_000)
})

describe('a key set that is a dispatch error', () => {
  // `s114_both(a)` and `s114_both(b)` are two set overloads: `{ a, b }` with both possibly `undefined` is the call of
  // either, and its full key set, which is the exact one, is taken by neither (`PGRST202`). That key set answers with an
  // error, not a row, so it is left out of the grading and the call answers with a set: nothing to report. Were it
  // graded, it would be a key set that answers otherwise, a warning (`answerOf`).
  it('is left out of the grading: neither a finding nor a warning', async () => {
    const out = await run(
      `  const q = supabase.rpc('s114_both', { a, b })
  q.limit(0)
  return await q`,
      'a: number | undefined, b: string | undefined'
    )
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([])
  }, 120_000)
})
