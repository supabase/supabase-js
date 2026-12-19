import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'

// The twenty-sixth conformance round. PostgREST reads `is.null` on a field with no JSON path whose name is that of a
// child embed of the select as the existence test of that embed (`addNullEmbedFilters`), not as a test of the column.
// The generator left out the operand entry of a column of the row, so the consumer read the filter as the column's:
// `select=id,actual:third_wheel,third_wheel:users!first_user(username)&third_wheel=not.is.null` answers the row whose
// `third_wheel` is NULL (`actual: null`) too, and so does the empty embed `third_wheel:users!first_user()`. The entry is
// kept when the planner reads the operand as an embed test.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 240_000)

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`
const PRELUDE = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
`

/** The names of the `export type Name = Expect<...>` assertions of `app` that the generated declarations fail */
async function rejected(app: string): Promise<string[]> {
  const source = `${PRELUDE}${app}`
  const p = await createTempProject(acquired, { 'src/app.ts': source })
  let result
  try {
    result = await generateDeclarations({
      configFileName: p.configFileName,
      options: { ...p.options, defaultSchema: 'public', unplanned: 'error' },
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
  } finally {
    p.remove()
  }
  expect(result.diagnostics.map((d) => String(d.messageText))).toEqual([])
  const checked = typecheckConsumer({
    files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': source },
  })
  const lines = source.split('\n')
  return [...checked.byFile.entries()].flatMap(([file, errors]) =>
    errors.map((error) => {
      const line = file === 'app.ts' ? Number(/^app\.ts:(\d+) /.exec(error)?.[1]) : NaN
      return /^export type (\w+)/.exec(lines[line - 1] ?? '')?.[1] ?? error
    })
  )
}

describe('a null test on a column that an embed of the select is named like', () => {
  const APP = `
// no embed of that name: the null test is the column's
const plain = supabase.from('best_friends').select('id,actual:third_wheel').not('third_wheel', 'is', null)
export type Plain = Expect<Equal<Data<typeof plain>, { id: number; actual: string }[]>>
// the embed takes the test (the row with a NULL third_wheel is in the response): the column keeps its null
const shadowed = supabase.from('best_friends').select('id,actual:third_wheel,third_wheel:users!first_user(username)').not('third_wheel', 'is', null)
export type Shadowed = Expect<Equal<Data<typeof shadowed>, { id: number; actual: string | null; third_wheel: { username: string } }[]>>
// an empty embed shadows the column as well
const empty = supabase.from('best_friends').select('id,actual:third_wheel,third_wheel:users!first_user()').not('third_wheel', 'is', null)
export type Empty = Expect<Equal<Data<typeof empty>, { id: number; actual: string | null }[]>>
// and a select after the filter
const later = supabase.from('best_friends').select('id,third_wheel').not('third_wheel', 'is', null).select('id,actual:third_wheel,third_wheel:users!first_user(username)')
export type Later = Expect<Equal<Data<typeof later>, { id: number; actual: string | null; third_wheel: { username: string } }[]>>
`

  it('is not the null test of the column, when the select has an embed of that name', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})
