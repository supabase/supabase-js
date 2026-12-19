import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateResult } from './support/declarations'

/**
 * Round 36, rpc enumeration grading and VARIADIC transport (`s116_*`, migration 116; `s114_variadic`).
 * - F6: a function with an unnamed json overload takes any key set of a POST (the single unnamed parameter fallback of
 *   PostgREST's `findProc`), so an unknown argument object may select it however the other key sets dispatch.
 * - F13: the SDK sends an array argument as one `{1,2}` query value, which PostgREST reads as one element of a VARIADIC
 *   parameter, so only a POST carries it.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

/** The findings that fail the run for `source` (`<line> <kind>`), and its warnings */
async function resultOf(source: string): Promise<{ findings: string[]; warnings: string[] }> {
  const { coverage, warnings } = await generateResult(
    acquired,
    `declare const supabase: any\n${source}`
  )
  return { findings: coverage.map((c) => `${c.line} ${c.kind}`), warnings }
}

describe('F6: an unknown argument object and a whole-body overload', () => {
  // `s116_body(jsonb)` answers one integer, `s116_body(text DEFAULT 'fallback')` a set of text; both are unnamed, so
  // `{}` is the text overload's, `{ '' }` is ambiguous and `{ query }` is the jsonb one's
  const WRAPPER = `export async function load(args: { query: string }) {
  const q = supabase.rpc('s116_body', args)
  q.limit(0)
  return await q.throwOnError()
}
`
  const DIRECT = `export async function direct() {
  return await supabase.rpc('s116_body', { query: 'x' })
}
`

  // round 36: the unknown object is not a stable argument, so the request warns at it (`args`, line 3 of the source,
  // column 39) and gets no finding (the warned-request rule); that an unknown key set is never listed for a whole-body
  // overload is covered by test/generate-requests-r36e.test.ts (`canEnumerate`)
  const ARGUMENT_WARNING =
    'src/app.ts:3:39 escaped-builder: the argument object of s116_body is not an object literal the scanner reads'

  it('warns for the wrapper next to a direct call that plans the key set, with no finding', async () => {
    const { findings, warnings } = await resultOf(WRAPPER + DIRECT)
    expect(findings).toEqual([])
    // the direct call is a literal: the wrapper's argument is the only warning
    expect(warnings).toEqual([expect.stringContaining(ARGUMENT_WARNING)])
  }, 120_000)

  it('warns without the direct call, with no finding', async () => {
    const { findings, warnings } = await resultOf(WRAPPER)
    expect(findings).toEqual([])
    expect(warnings).toEqual([expect.stringContaining(ARGUMENT_WARNING)])
  }, 120_000)
})

describe('F13: a VARIADIC argument', () => {
  const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`
  const APP = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
const post = supabase.rpc('s114_variadic', { tags: [1, 2] })
// @ts-expect-error the strict consumer refuses a GET of a VARIADIC argument
export const get = supabase.rpc('s114_variadic', { tags: [1, 2] }, { get: true })
export type Post = Expect<Equal<Data<typeof post>, (number | null)[]>>
`

  it('is declared for a POST and refused for a GET', async () => {
    const result = await generateResult(acquired, APP)
    expect(result.diagnostics).toEqual([])
    const call = (method: string) =>
      new RegExp(`allowed: 'tags'\\n\\s+method: '${method}'\\n\\s+(form|error): `).exec(
        result.text
      )?.[1]
    expect(call('POST')).toBe('form')
    expect(call('GET')).toBe('error')
    const checked = typecheckConsumer({
      files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': APP },
    })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
  }, 240_000)
})
