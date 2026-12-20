import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateResult } from './support/declarations'

/**
 * Round 38, provenance of what the scanner reads and uncertainty that is not a failure.
 * - F2: a member of an object that may have changed is a warning at the value, on a chained request too;
 * - F3: the round-35 witness (a member of a const that nothing else reads) is a sure key, no finding, no warning;
 * - (B): a call whose verdict depends on a key whose value the scanner does not see is a warning, a finding only when
 *   every key set it can send gives it;
 * - F12: the keys a member of a const literal proves, present or absent, leave the strict consumer's key set planned.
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
    findings: result.coverage.map((c) => `${c.line} ${c.kind}`),
    warnings: result.warnings,
  }
}

describe('F2: a member of an object that may have changed', () => {
  it('is a warning at the value, with no finding, on a fully chained request', async () => {
    const { findings, warnings } = await generate(`  const opts = { p: 1 }
  Object.assign(opts, { p: undefined })
  const { data } = await supabase.rpc('s106_pick', { p: opts.p }).limit(0).throwOnError()
  return data`)
    expect(findings).toEqual([])
    expect(warnings).toEqual([expect.stringMatching(/:5:\d+ escaped-builder: /)])
  }, 120_000)
})

describe('F3: the round-35 witness, a member of a const that nothing else reads', () => {
  it('is no finding and no warning for a discarded limit', async () => {
    const { findings, warnings } = await generate(`  const opts = { p: 1 }
  const q = supabase.rpc('s106_pick', { p: opts.p })
  q.limit(1)
  await q`)
    expect(findings).toEqual([])
    expect(warnings).toEqual([])
  }, 120_000)

  it('is no finding and no warning for the stale use of the limit result either', async () => {
    const { findings, warnings } = await generate(`  const opts = { p: 1 }
  const q = supabase.rpc('s106_pick', { p: opts.p })
  const limited = q.limit(1)
  await q
  await limited`)
    expect(findings).toEqual([])
    expect(warnings).toEqual([])
  }, 120_000)
})

describe('(B): uncertainty is a warning, not a failure', () => {
  it('warns for a limit on a call whose key is a parameter: the overload it takes is not known', async () => {
    // `{ p }` selects the set overload, `{}` the one that answers with a row
    const { findings, warnings } = await generate(
      `  const q = supabase.rpc('s106_pick', { p: user.id })
  q.limit(1)
  await q`,
      'user: { id: number }'
    )
    expect(findings).toEqual([])
    expect(warnings).toEqual([expect.stringMatching(/:4:\d+ escaped-builder: /)])
  }, 120_000)

  it('stays a finding when every key set the call can send answers with a row', async () => {
    const { findings } = await generate(`  const q = supabase.rpc('s106_pick')
  q.limit(1)
  await q`)
    expect(findings).toEqual(['4 discarded-widening'])
  }, 120_000)

  it('stays no finding when every key set answers with a set', async () => {
    const { findings, warnings } = await generate(`  const q = supabase.rpc('s106_pick', { p: 1 })
  q.limit(1)
  await q`)
    expect(findings).toEqual([])
    expect(warnings).toEqual([])
  }, 120_000)
})

describe('F12: a call whose keys one member of a literal proves and another proves absent', () => {
  const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`
  // the consumer's key set when `g` is absent is {a, b, c, d, e, f}: `a` is sent, `h` is not, and only the six
  // parameters vary
  const APP = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
declare const b: number
declare const c: number
declare const d: number
declare const e: number
declare const f: number
declare const g: number | undefined
const cfg = { a: 1, h: undefined }
const r = supabase.rpc('polymorphic_function_with_named_and_unnamed_jsonb', {
  a: cfg.a,
  b,
  c,
  d,
  e,
  f,
  g,
  h: cfg.h,
})
export type W = Expect<Equal<Data<typeof r>, number>>
`

  it('plans the key set of the strict consumer', async () => {
    const result = await generateResult(acquired, APP)
    expect(result.diagnostics).toEqual([])
    const checked = typecheckConsumer({
      files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': APP },
    })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
    expect(result.coverage).toEqual([])
  }, 240_000)
})
