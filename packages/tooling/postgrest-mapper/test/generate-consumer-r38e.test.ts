import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateResult } from './support/declarations'

/**
 * Round 38, the method of an rpc call through the generator and the strict consumer together.
 * - F6: PostgREST plans a GET or HEAD call of any function read-only, whatever its volatility declares
 *   (`REST/Plan.hs` `callReadPlan`: `InvRead` runs in a read transaction). `postgrest_resolvable_with_override_function(a
 *   text)` (the base schema) keeps the default volatility and answers `1`. Only a VARIADIC argument cannot be sent by a
 *   GET or HEAD (the SDK writes the array as one `{1,2}` value), so that call alone prints as an error.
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
const get = supabase.rpc('postgrest_resolvable_with_override_function', { a: 'x' }, { get: true })
const head = supabase.rpc('postgrest_resolvable_with_override_function', { a: 'x' }, { head: true })
const post = supabase.rpc('postgrest_resolvable_with_override_function', { a: 'x' })
export type Get = Expect<Equal<Data<typeof get>, number>>
export type Post = Expect<Equal<Data<typeof post>, number>>
export const h = head
`

describe('F6: a GET of a function with the default volatility', () => {
  it('is planned like its POST and accepted by the strict consumer', async () => {
    const result = await generateResult(acquired, APP)
    expect(result.diagnostics).toEqual([])
    const methods = [
      ...result.text.matchAll(
        /keys: 'a'\n\s+method: '(\w+)'\n\s+(form|error): ('rows'|'single-[a-z]+'|"[^\n]*")/g
      ),
    ].map((m) => `${m[1]} ${m[2]}`)
    expect(methods.sort()).toEqual(['GET form', 'HEAD form', 'POST form'])
    const checked = typecheckConsumer({
      files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': APP },
    })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
  }, 240_000)
})
