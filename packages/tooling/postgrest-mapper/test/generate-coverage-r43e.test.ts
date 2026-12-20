import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateResult } from './support/declarations'

/**
 * Round 43 F3: a held member that is a maybe-key (`a: holder.a`) must not remove an established strict plan. With eight
 * keys that vary, only the first six are enumerated freely (`MAX_MAYBE_KEYS`); the key sets the fixed-member treatment
 * of the round before produced stay planned.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

describe('F3: a held member among eight keys that may be absent', () => {
  const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`
  // the consumer's key set when `b` and `g` are absent is {a, c, d, e, f, h}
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
const holder = { a: c }
console.log(holder)
const r = supabase.rpc('polymorphic_function_with_named_and_unnamed_jsonb', {
  a: holder.a,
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

  it('plans the key set of the strict consumer and warns at the held member', async () => {
    const result = await generateResult(acquired, APP)
    expect(result.diagnostics).toEqual([])
    const checked = typecheckConsumer({
      files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': APP },
    })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
    expect(result.warnings).toEqual([expect.stringMatching(/escaped-builder: /)])
  }, 240_000)
})
