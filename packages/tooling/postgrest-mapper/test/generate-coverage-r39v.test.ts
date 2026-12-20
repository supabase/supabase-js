import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateResult } from './support/declarations'

/**
 * Round 39, evidence that a value was held dominates, and presence is what is written.
 * - F1, F3, F4: a held source is a warning at the value, never a finding, whatever the value ends at;
 * - F11: a key written with a value the scanner does not prove (an array) is still sent, so the strict consumer's key
 *   set is planned again.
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

describe('F1: a shared alias of a member of a held object', () => {
  it('is a warning at the match object, with no finding', async () => {
    const { findings, warnings } = await generate(`  const config = { filters: {} }
  const filters = config.filters
  Object.assign(filters, { 'channels.id': -1 })
  const q = supabase.from('messages').select('id, channels(id)')
  q.match(filters)
  return await q.throwOnError()`)
    expect(findings).toEqual([])
    expect(warnings).toEqual([expect.stringMatching(/:7:\d+ escaped-builder: /)])
  }, 120_000)
})

describe('F3: a parameter in a held object', () => {
  it('is a warning at the value, with no finding', async () => {
    const { findings, warnings } = await generate(
      `  const options = { p }
  Object.assign(options, { p: undefined })
  return await supabase.rpc('s106_pick', { p: options.p }).limit(0).throwOnError()`,
      'p: number'
    )
    expect(findings).toEqual([])
    expect(warnings).toEqual([expect.stringMatching(/:5:\d+ escaped-builder: /)])
  }, 120_000)
})

describe('F4: a changed rpc name', () => {
  it('is a warning at the name, with no finding', async () => {
    const { findings, warnings } =
      await generate(`  const config = { fn: 'function_returning_set_of_rows' as const }
  Object.assign(config, { fn: 'function_returning_row' })
  return await supabase.rpc(config.fn).limit(0).throwOnError()`)
    expect(findings).toEqual([])
    expect(warnings).toEqual([expect.stringMatching(/:5:\d+ escaped-builder: /)])
  }, 120_000)
})

describe('F11: a key written with an array', () => {
  const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`
  // the consumer's key set when `b` and `g` are absent is {a, c, d, e, f, h}: `a` is sent, and the other seven vary
  const APP = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
declare const b: number | undefined
declare const c: number
declare const d: number
declare const e: number
declare const f: number
declare const g: number | undefined
declare const h: number
const r = supabase.rpc('polymorphic_function_with_named_and_unnamed_jsonb', {
  a: [1],
  b,
  c,
  d,
  e,
  f,
  g,
  h,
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
