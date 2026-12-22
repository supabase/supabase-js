import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { generateResult } from './support/declarations'

/**
 * Round 36, the evidence of arguments, filters and options. Evidence the scanner cannot prove stable is a warning at
 * the node that reads it, never a finding that fails the run, and planning is unchanged.
 * - F1: a `match` object that something may have changed is a warning, not a finding;
 * - F11: a `get` flag that is not a literal plans both methods.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

/** The generated result for `body`, written in a function of `supabase` whose body starts on line 3 */
async function generate(body: string, params = 'name: string') {
  const source = `declare const supabase: any
export async function f(${params}) {
${body}
}
`
  const result = await generateResult(acquired, source)
  return {
    text: result.text,
    findings: result.coverage.map((c) => `${c.line} ${c.kind}`),
    warnings: result.warnings,
  }
}

describe('F1: a match object that may have changed before the call', () => {
  it('is a warning at the call, no finding', async () => {
    const { findings, warnings } = await generate(`  const filters = {}
  Object.assign(filters, { username: 'missing' })
  const q = supabase.rpc('function_returning_row')
  q.match(filters)
  await q.throwOnError()`)
    expect(findings).toEqual([])
    expect(warnings).toEqual([expect.stringMatching(/:6:\d+ escaped-builder: /)])
  }, 120_000)

  it('stays silent for the empty literal nothing else reads', async () => {
    const { findings, warnings } = await generate(`  const filters = {}
  const q = supabase.rpc('function_returning_row')
  q.match(filters)
  await q.throwOnError()`)
    expect(findings).toEqual([])
    expect(warnings).toEqual([])
  }, 120_000)
})

describe('F11: a get flag that is not a literal', () => {
  it('plans both methods, with no warning', async () => {
    const { text, findings, warnings } = await generate(
      `  const flags = { get: true }
  await supabase.rpc('function_returning_row', {}, { get: flags.get }).throwOnError()`
    )
    expect(findings).toEqual([])
    expect(warnings).toEqual([])
    expect(text).toContain("method: 'GET'")
    expect(text).toContain("method: 'POST'")
  }, 120_000)
})
