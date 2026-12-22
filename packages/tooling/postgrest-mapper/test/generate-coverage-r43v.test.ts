import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { generateResult } from './support/declarations'

/**
 * Round 43, provenance, through the generator.
 * - F1: a variable that provenance loses (an annotated `const`) is held all the same: the call is planned both ways and
 *   warns;
 * - F7: a computed member key read through `as const` plans the projection it names;
 * - F8: an options container that a member holds is not proven, so the request it describes is a warning, not a finding
 *   of the discarded filter on the POST candidate (the request sends HEAD).
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

/** the findings, the warnings and the declarations of `body`, written in a function of `supabase` (the body is line 3) */
async function run(
  body: string
): Promise<{ findings: string[]; warnings: string[]; text: string }> {
  const source = `declare const supabase: any
export async function f() {
${body}
}
`
  const { coverage, warnings, text } = await generateResult(acquired, source)
  return { findings: coverage.map((c) => `${c.line} ${c.kind}`), warnings, text }
}

describe('F1: a held object behind an annotation', () => {
  it('plans the key both ways, and warns at the value', async () => {
    const out = await run(`  const opts: { p: number } = { p: 1 }
  Object.assign(opts, { p: undefined })
  return await supabase.rpc('s106_pick', { p: opts.p }).limit(0).throwOnError()`)
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([
      expect.stringMatching(/:5:\d+ escaped-builder: the argument object of s106_pick may change/),
    ])
    const keys = [...out.text.matchAll(/keys: (never|'p')\n/g)].map((m) => m[1]).sort()
    expect(keys).toEqual(["'p'", 'never'])
  }, 120_000)
})

describe('F7: a computed member key behind a wrapper', () => {
  it('plans the projection the key names', async () => {
    const out = await run(`  const cfg = { columns: 'id' } as const
  return await supabase.from('messages').select(cfg['columns' as const])`)
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([])
  }, 120_000)
})

describe('F8: an options container that a member holds', () => {
  const witness = (options: string) => `  const config = { options: { head: true } } as const
  const q = supabase.rpc('function_returning_row', {}, ${options})
  q.limit(1)
  return await q`

  it('is a warning at the options, not a finding of the discarded limit', async () => {
    const out = await run(witness('config.options'))
    expect(out.findings).toEqual([])
    expect(out.warnings).toEqual([expect.stringMatching(/:4:\d+ escaped-builder/)])
  }, 120_000)

  it('is still a finding where the options are written in place (control)', async () => {
    const out = await run(`  const q = supabase.rpc('function_returning_row', {}, { get: true })
  q.limit(1)
  return await q`)
    expect(out.findings).toEqual(['4 discarded-widening'])
  }, 120_000)
})
