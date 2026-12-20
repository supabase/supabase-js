import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'

// The round-30 rpc wire. The Database says that a set is a set of scalars (`SetofOptions.isScalar`), from the routine
// descriptor, and not by the TypeScript type of its elements: a function-result declaration can give a set of `jsonb`
// the type `{ a: number }`, which reads as a row. What PostgREST 16.8 answers (checked against the test database):
// `s107_jsons` single() is `{"pgrst_scalar":{"a": 1}}`, `s107_user_arrays` single() `{"pgrst_scalar":[{...}]}`,
// `result_form_ints` single() `{"pgrst_scalar":1}`, `get_username_and_status` single() the row as an object.

const OVERRIDES = 'src/supabase.overrides.ts'
// `jsonb` declared as the document it holds: valid, and it must not change what the wire answers
const DECLARED = `export type Overrides = {
  functions: {
    'public.s107_jsons()': {
      returns: { value: { a: number } },
      reason: 'every document of the fixture is a counter',
    },
  }
}
`

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`

// no query is planned: every call below is read from `Functions`
const NO_QUERIES = 'export {}'

const APP = `
import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
type F = SupabaseDatabase['public']['Functions']

// ---- the marker: a set of scalars says so, a set of rows says it is not one
export type Jsons = Expect<Equal<F['s107_jsons']['SetofOptions']['isScalar'], true>>
export type Ints = Expect<Equal<F['result_form_ints']['SetofOptions']['isScalar'], true>>
export type Arrays = Expect<Equal<F['s107_user_arrays']['SetofOptions']['isScalar'], true>>
export type Table = Expect<Equal<F['get_username_and_status']['SetofOptions']['isScalar'], false>>
export type Related = Expect<Equal<F['get_user_messages']['SetofOptions']['isScalar'], false>>

// ---- a declaration changes the type of the value, not the wire (it states the element, null included: none here)
export type Declared = Expect<Equal<F['s107_jsons']['Returns'][number], { a: number }>>
const jsons = supabase.rpc('s107_jsons').single()
export type JsonsOne = Expect<Equal<Data<typeof jsons>, { pgrst_scalar: { a: number } }>>
const jsonsMaybe = supabase.rpc('s107_jsons').maybeSingle()
export type JsonsMaybe = Expect<Equal<Data<typeof jsonsMaybe>, { a: number } | null>>
const jsonsList = supabase.rpc('s107_jsons')
export type JsonsList = Expect<Equal<Data<typeof jsonsList>, { a: number }[]>>
// ... and a projection of the scalar column is as opaque as ever
const projected = supabase.rpc('s107_jsons').select('pgrst_scalar:pgrst_scalar->>missing')
export type Projected = Expect<Equal<Data<typeof projected>, unknown[]>>
const projectedOne = supabase.rpc('s107_jsons').select('pgrst_scalar:pgrst_scalar->>missing').single()
export type ProjectedOne = Expect<Equal<Data<typeof projectedOne>, unknown>>

// ---- controls: the sets of rows and of arrays
const table = supabase.rpc('get_username_and_status', { name_param: 'supabot' }).single()
export type TableOne = Expect<Equal<Data<typeof table>, F['get_username_and_status']['Returns'][number]>>
const arrays = supabase.rpc('s107_user_arrays').single()
export type ArraysOne = Expect<Equal<Data<typeof arrays>, { pgrst_scalar: F['s107_user_arrays']['Returns'][number] }>>
`

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 240_000)

describe('the Database states the sets of scalars', () => {
  it('prints SetofOptions.isScalar, which a declaration of the value does not change', async () => {
    const p = await createTempProject(acquired, {
      'src/app.ts': NO_QUERIES,
      [OVERRIDES]: DECLARED,
    })
    let result
    try {
      // no `unplanned` option: the loose policy, which reads a call no entry answers from the Database
      result = await generateDeclarations({
        configFileName: p.configFileName,
        options: { ...p.options, defaultSchema: 'public', overrides: OVERRIDES },
        deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
      })
    } finally {
      p.remove()
    }
    expect(result.diagnostics).toEqual([])
    // the declaration module is the consumer's own file
    const text = result.text.replaceAll(
      /import\('[^']*supabase\.overrides\.js'\)/g,
      "import('./supabase.overrides.js')"
    )
    const checked = typecheckConsumer({
      files: {
        'db.d.ts': text,
        'supabase.overrides.ts': DECLARED,
        'helpers.ts': HELPERS,
        'app.ts': APP,
      },
    })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
  }, 240_000)
})
