import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'

// What a statement an INSTEAD OF trigger takes accepts and answers with is the trigger's to say: it receives the row the
// application wrote and returns the row it chooses, usually `NEW`. The view's query proves nothing of either, so the
// columns are optional and NULL-able and the response is the wire type. A view PostgreSQL updates by itself keeps what
// its query proves. The generated declarations are read the way an application reads them: a consumer program through
// the real postgrest-js types.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`
const PRELUDE = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
`

/** The names of the `export type Name = Expect<...>` assertions of `app` that fail, and the other errors of the program */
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

describe('a statement an INSTEAD OF trigger takes', () => {
  // `s22_trigger_things` selects the constant `marker` and has triggers for INSERT and UPDATE that return `NEW`;
  // `s22_plain_things` is the same query with no trigger
  const APP = `
// the trigger returns NEW, in which a column the application did not write is NULL: nothing is proven of the response
const inserted = supabase.from('s22_trigger_things').insert({ label: 'a' }).select('id, label, marker')
export type Inserted = Expect<Equal<Data<typeof inserted>, { id: number | null; label: string | null; marker: number | null }[]>>
const updated = supabase.from('s22_trigger_things').update({ id: null }).eq('id', 1).select('id')
export type Updated = Expect<Equal<Data<typeof updated>, { id: number | null }[]>>
// every column is optional and takes NULL, the key of the table included
supabase.from('s22_trigger_things').insert({ id: null, label: null, marker: null })
supabase.from('s22_trigger_things').update({ id: null, label: null, marker: null })
// the view still reads what its query proves
const read = supabase.from('s22_trigger_things').select('id, label, marker')
export type Read = Expect<Equal<Data<typeof read>, { id: number; label: string; marker: number }[]>>
// the trigger of the other view reaches nothing of this one
const control = supabase.from('s22_plain_things').insert({ label: 'a' }).select('id, label, marker')
export type ControlInserted = Expect<Equal<Data<typeof control>, { id: number; label: string; marker: number }[]>>
const controlUpdated = supabase.from('s22_plain_things').update({ label: 'b' }).eq('id', 1).select('id, marker')
export type ControlUpdated = Expect<Equal<Data<typeof controlUpdated>, { id: number; marker: number }[]>>
// an automatic write takes a column the table has, and no NULL for one that is NOT NULL
// @ts-expect-error label is NOT NULL in the table the view updates
supabase.from('s22_plain_things').update({ label: null })
// the trigger of migration 20 returns NEW as well
const s20 = supabase.from('s20_visible_accounts').update({ id: null }).eq('id', 1).select('id, name')
export type S20Updated = Expect<Equal<Data<typeof s20>, { id: number | null; name: string | null }[]>>
`
  it('answers with the wire type, accepts NULL, and leaves an automatic write its proofs', async () => {
    expect(await rejected(APP)).toEqual([])
  }, 180_000)
})
