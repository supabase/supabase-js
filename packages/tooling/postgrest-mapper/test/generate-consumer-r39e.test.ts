import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateResult } from './support/declarations'

/**
 * Round 39, the method of an rpc call through the generator and the strict consumer together.
 * - F13: an unnamed body parameter with a default value is optional, so a GET or HEAD that sends no key matches
 *   PostgREST's empty key set before its POST-only body fallback (`REST/Plan.hs`) and calls the function with an empty
 *   JSONB argument (read-only request: 200, `1`). Only a supplied body or key is POST only.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`

const APP = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
const get = supabase.rpc('polymorphic_function_with_unnamed_jsonb_default', undefined, { get: true })
const head = supabase.rpc('polymorphic_function_with_unnamed_jsonb_default', undefined, { head: true })
const post = supabase.rpc('polymorphic_function_with_unnamed_jsonb_default')
export type Get = Expect<Equal<Data<typeof get>, number>>
export type Post = Expect<Equal<Data<typeof post>, number>>
export const h = head
`

/** The `SupabaseSelects` entry of a function's `*` select */
function entryOf(text: string, name: string): string {
  const start = text.indexOf(`'f|public|${name}|*': {`)
  expect(start).toBeGreaterThan(-1)
  return text.slice(start, text.indexOf('\n        }\n', start))
}

describe('F13: an empty GET or HEAD of an unnamed body parameter with a default value', () => {
  it('is planned like its POST and accepted by the strict consumer', async () => {
    const result = await generateResult(acquired, APP)
    expect(result.diagnostics).toEqual([])
    // the `''` key set is the unnamed parameter sent as a query key, which PostgREST refuses (PGRST100)
    const methods = [
      ...entryOf(result.text, 'polymorphic_function_with_unnamed_jsonb_default').matchAll(
        /keys: never\n\s+method: '(\w+)'\n\s+(form|error): /g
      ),
    ].map((m) => `${m[1]} ${m[2]}`)
    expect(methods.sort()).toEqual(['GET form', 'HEAD form'])
    const checked = typecheckConsumer({
      files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': APP },
    })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
  }, 240_000)

  // a lone unnamed body parameter without a default value is no empty-key match: its GET stays an error
  it('keeps the error for a body parameter without a default value', async () => {
    const result = await generateResult(
      acquired,
      `declare const supabase: any
export const q = supabase.rpc('polymorphic_function_with_unnamed_jsonb', undefined, { get: true })
`
    )
    const entry = entryOf(result.text, 'polymorphic_function_with_unnamed_jsonb')
    expect(entry).toContain("method: 'GET'")
    expect(entry).not.toContain('form:')
  }, 240_000)
})
