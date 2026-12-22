import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { generateResult } from './support/declarations'

/**
 * Round 39, grading at the generator.
 * - F5: a `match` whose computed key is not a constant still sends nothing when every value is `undefined`, and is a
 *   warning, not a finding, when every value may be.
 * - F9: a call sent with HEAD alone has no body, so a filter that removes its row is no finding; GET and POST are graded.
 * - F10: an unresolved select of a request that warned at or before it is no finding.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

/** the findings, the warnings and the declarations of `body`, written in a function of `supabase` (the body is line 4) */
async function run(
  body: string,
  params = '',
  prelude = ''
): Promise<{ findings: string[]; warnings: string[]; text: string }> {
  const source = `declare const supabase: any
${prelude}
export async function f(${params}) {
${body}
}
`
  const { coverage, warnings, text } = await generateResult(acquired, source)
  return { findings: coverage.map((c) => `${c.line} ${c.kind}`), warnings, text }
}

describe('F5: a match key that is not a constant', () => {
  const KEY = "export const key = 'username'"

  it('sends nothing when every value is undefined: no finding, no warning', async () => {
    const out = await run(
      `  const q = supabase.rpc('function_returning_row')
  q.match({ [key]: undefined })
  return await q`,
      '',
      KEY
    )
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([])
  }, 120_000)

  it('is a warning when every value may be undefined', async () => {
    const out = await run(
      `  const q = supabase.rpc('s106_pick')
  q.match({ [key]: maybe })
  return await q`,
      'maybe: string | undefined',
      KEY
    )
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([
      expect.stringMatching(/:5:\d+ escaped-builder: .*or sends nothing/),
    ])
  }, 120_000)

  it('is a finding when a value is sent', async () => {
    const out = await run(
      `  const q = supabase.rpc('function_returning_row')
  q.match({ [key]: 'a' })
  return await q`,
      '',
      KEY
    )
    expect(out.findings).toEqual(['5 discarded-widening'])
  }, 120_000)
})

describe('F9: a call sent with HEAD alone', () => {
  const call = (
    options: string
  ) => `  const q = supabase.rpc('function_returning_row', {}, ${options})
  q.limit(1)
  return await q`

  it('is no finding for a filter that removes its row: it has no body', async () => {
    const out = await run(call('{ head: true, count: "exact" }'))
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([])
  }, 120_000)

  it('is a finding for GET', async () => {
    const out = await run(call('{ get: true }'))
    expect(out.findings).toEqual(['5 discarded-widening'])
  }, 120_000)

  it('is a finding for POST', async () => {
    const out = await run(call('{ count: "exact" }'))
    expect(out.findings).toEqual(['5 discarded-widening'])
  }, 120_000)

  it('is a finding when the flag may be false: HEAD is not the only method', async () => {
    const out = await run(call('{ head: flag }'), 'flag: boolean')
    expect(out.findings.length + out.warnings.length).toBeGreaterThan(0)
  }, 120_000)

  it('keeps the planning error of the call', async () => {
    const out =
      await run(`  const q = supabase.rpc('function_returning_row', { nope: 1 }, { head: true })
  q.limit(1)
  return await q`)
    expect(out.findings).toEqual([])
    expect(out.text).toMatch(/PGRST202/)
  }, 120_000)
})

describe('F10: an unresolved select after the warning of its request', () => {
  // `s106_pick()` answers with a row and `s106_pick(p)` with a set: `{ p }` with `p` possibly `undefined` is either, so
  // the `limit` is a warning of the request, which the select that follows is graded against
  const PARAMS = 'p: number | undefined, columns: string'

  it('is no finding', async () => {
    const out = await run(
      `  const q = supabase.rpc('s106_pick', { p })
  q.limit(0)
  return await q.select(columns)`,
      PARAMS
    )
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([
      expect.stringMatching(/:5:\d+ escaped-builder: .*unless the call/),
    ])
  }, 120_000)

  it('is a finding for a request that never warned', async () => {
    const out = await run(
      `  const q = supabase.rpc('s106_pick', { p: 1 })
  return await q.select(columns)`,
      PARAMS
    )
    expect(out.findings).toEqual(['5 unresolved-select'])
  }, 120_000)
})
