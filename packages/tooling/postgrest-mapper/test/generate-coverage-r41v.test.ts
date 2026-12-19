import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateResult } from './support/declarations'

/**
 * Round 41, presence is read from the written shape and the name of an option from what is written inline, through the
 * generator and the strict consumer together.
 * - F3: a member of a held object whose initializer may be undefined is a key the request may not send, so both key
 *   sets of `s106_pick` (`p` and none) are planned;
 * - F13: an option whose name a member supplies is not proven, so the three methods of an rpc call are planned.
 */
let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`

/** The `SupabaseSelects` entry of a function's `*` select */
function entryOf(text: string, name: string): string {
  const start = text.indexOf(`'f|public|${name}|*': {`)
  expect(start).toBeGreaterThan(-1)
  return text.slice(start, text.indexOf('\n        }\n', start))
}

describe('F3: a held member whose initializer may be undefined', () => {
  const APP = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
declare const p: number | undefined
const options = { p }
console.log(options)
const q = supabase.rpc('s106_pick', { p: options.p })
export type Mixed = Expect<Equal<Data<typeof q> extends { username: string }[] ? true : false, false>>
`

  it('plans the call with the key and the call without it, and the strict consumer accepts it', async () => {
    const result = await generateResult(acquired, APP)
    expect(result.diagnostics).toEqual([])
    const keys = [...entryOf(result.text, 's106_pick').matchAll(/keys: (never|'p')\n/g)]
      .map((m) => m[1])
      .sort()
    expect(keys).toEqual(["'p'", 'never'])
    const checked = typecheckConsumer({
      files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': APP },
    })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
  }, 240_000)
})

describe('F13: an option whose name a member supplies', () => {
  const APP = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data } from './helpers'
declare const supabase: PostgrestClient
const field = { name: 'get' }
const options = { [field.name]: true, count: 'exact' } as const
const q = supabase.rpc('function_returning_row', {}, options)
export type D = Data<typeof q>
`

  it('plans every method, and the strict consumer accepts the call', async () => {
    const result = await generateResult(acquired, APP)
    expect(result.diagnostics).toEqual([])
    const methods = [...entryOf(result.text, 'function_returning_row').matchAll(/method: '(\w+)'/g)]
      .map((m) => m[1])
      .sort()
    expect(methods).toEqual(['GET', 'HEAD', 'POST'])
    const checked = typecheckConsumer({
      files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': APP },
    })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
  }, 240_000)
})
