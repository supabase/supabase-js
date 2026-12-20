import type { AcquiredSchema } from '../src'
import { acquireFromStack } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateResult } from './support/declarations'

/**
 * Round 36, the response replacements of migration 115 through the real generator and the strict consumer together.
 * The generator prints `s115_nested` (one jsonb document, `[[1]]`) as the generated `Json` type, which admits arrays and
 * non-arrays, and `s115_null_arrays` (a set of `int[]` holding one NULL) as a set of nullable arrays. A hand-authored
 * fixture states neither, so a declaration the generated type refuses (F7) or a default merge that drops the NULL of a
 * scalar element (F8) was invisible to the type tests.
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

// F7: the document \`[[1]]\` after maybeSingle() is the element \`[1]\`; the generated \`Json\` admits it
const nested = supabase.rpc('s115_nested').maybeSingle().returns<number[] | null>()
export type Nested = Expect<Equal<Data<typeof nested>, number[] | null>>
const nestedOverride = supabase
  .rpc('s115_nested')
  .maybeSingle()
  .overrideTypes<number[] | null, { merge: false }>()
export type NestedOverride = Expect<Equal<Data<typeof nestedOverride>, number[] | null>>
// an unsafe declaration is still the caller's: the array alternative is kept whole, not stripped
const unsafe = supabase.rpc('s115_nested').maybeSingle().returns<number[] | number | null>()
export type Unsafe = Expect<Equal<Data<typeof unsafe>, number[] | number | null>>
const readonlyArray = supabase
  .rpc('s115_nested')
  .maybeSingle()
  .returns<readonly number[] | null>()
export type Readonly = Expect<Equal<Data<typeof readonlyArray>, readonly number[] | null>>

// F8: the default merge keeps the NULL of a scalar element
const nulls = supabase.rpc('s115_null_arrays').overrideTypes<(number[] | null)[]>().single()
export type Nulls = Expect<Equal<Data<typeof nulls>, { pgrst_scalar: number[] | null }>>
`

describe('migration 115 through the generator and the consumer', () => {
  it('accepts the replacements of a generated document and keeps the NULL of a scalar element', async () => {
    const result = await generateResult(acquired, APP)
    expect(result.diagnostics).toEqual([])
    const checked = typecheckConsumer({
      files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': APP },
    })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
  }, 240_000)
})
