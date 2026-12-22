import { join } from 'node:path'
import { generateDeclarations, readSnapshot, schemaFromSnapshot, type AcquiredSchema } from '../src'
import { plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'

// The round-32 rpc wire. A function that returns ONE scalar says so in the Database (`SetofOptions.isScalar` with
// `isSetofReturn: false`), from the routine descriptor, and the consumer does not guess it from the type of `Returns`:
// a `jsonb` function can be declared as an array or an object, which would read as rows or as a row.
// What PostgREST 16.8 answers (checked against the test database): `int_array_upto?n=1` is `[1]` for the list and for
// `single()` (the value itself, `coalesce(json_agg(pgrst_scalar)->0, 'null')`) and `null` with `limit=0`.

// the committed schema of the postgrest-js tests: `fc_settings(text)` returns one jsonb document, `int_array_upto(int)`
// one integer array, `function_returning_row()` one composite, `void_func()` nothing
const SNAPSHOT = join(__dirname, '../../../core/postgrest-js/test/postgrest-schema.json')
const OVERRIDES = 'src/supabase.overrides.ts'
const declared = (value: string) => `export type Overrides = {
  functions: {
    'public.fc_settings(text)': {
      returns: { value: ${value} },
      reason: 'the document the fixture stores',
    },
  }
}
`
// the jsonb document `[1]`, declared as the array it holds
const AS_ARRAY = declared('number[]')
// a document declared as an object
const AS_OBJECT = declared('{ foo: { baz: string } }')

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`

// no query is planned: every call below is read from `Functions`
const NO_QUERIES = 'export {}'

const MARKER = `
import type { Equal, Expect } from './helpers'
type F = SupabaseDatabase['public']['Functions']
type One = { from: '*'; to: ''; isOneToOne: false; isSetofReturn: false; isScalar: true }

// ---- one scalar: the document, an integer array, a plain value
export type Json = Expect<Equal<F['fc_settings']['SetofOptions'], One>>
export type Ints = Expect<Equal<F['int_array_upto']['SetofOptions'], One>>
export type Text = Expect<Equal<F['offline_user']['SetofOptions'], One>>

// ---- controls: no marker for a row or for nothing, and a set says what it is as before
export type Row = Expect<Equal<'SetofOptions' extends keyof F['function_returning_row'] ? true : false, false>>
export type Void = Expect<Equal<'SetofOptions' extends keyof F['void_func'] ? true : false, false>>
export type SetOfInts = Expect<Equal<F['result_form_ints']['SetofOptions']['isScalar'], true>>
export type Table = Expect<Equal<F['get_user_messages']['SetofOptions']['isScalar'], false>>
`

const ARRAY_APP = `
import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient

// ---- a jsonb document declared as an array is ONE value: the list and \`single()\` answer it, a limit removes it
const list = supabase.rpc('fc_settings', { owner_name: 'ada' })
export type List = Expect<Equal<Data<typeof list>, number[] | null>>
const one = supabase.rpc('fc_settings', { owner_name: 'ada' }).single()
export type One = Expect<Equal<Data<typeof one>, number[] | null>>
const limited = supabase.rpc('fc_settings', { owner_name: 'ada' }).limit(0)
export type Limited = Expect<Equal<Data<typeof limited>, number[] | null>>

// ---- \`maybeSingle()\` shows the element, and nothing rebuilds the array from it
const maybe = supabase.rpc('fc_settings', { owner_name: 'ada' }).maybeSingle().returns<number | null>().single()
export type Maybe = Expect<Equal<Data<typeof maybe>, unknown>>
`

const OBJECT_APP = `
import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient

// ---- a document declared as an object is no row: a projection of it is unproven
const doc = supabase.rpc('fc_settings', { owner_name: 'ada' })
export type Doc = Expect<Equal<Data<typeof doc>, { foo: { baz: string } } | null>>
const projected = supabase
  .rpc('fc_settings', { owner_name: 'ada' })
  .select('pgrst_scalar:pgrst_scalar->foo->>baz')
export type Projected = Expect<Equal<Data<typeof projected>, unknown>>
const projectedOne = supabase
  .rpc('fc_settings', { owner_name: 'ada' })
  .select('pgrst_scalar:pgrst_scalar->foo->>baz')
  .single()
export type ProjectedOne = Expect<Equal<Data<typeof projectedOne>, unknown>>
`

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = schemaFromSnapshot(await readSnapshot(SNAPSHOT))
})

// no `unplanned` option: the loose policy, which reads a call no entry answers from the Database
async function check(app: string, overrides: string | undefined): Promise<void> {
  const p = await createTempProject(acquired, {
    'src/app.ts': NO_QUERIES,
    ...(overrides === undefined ? {} : { [OVERRIDES]: overrides }),
  })
  let result
  try {
    result = await generateDeclarations({
      configFileName: p.configFileName,
      options: {
        ...p.options,
        defaultSchema: 'public',
        ...(overrides === undefined ? {} : { overrides: OVERRIDES }),
      },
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
      ...(overrides === undefined ? {} : { 'supabase.overrides.ts': overrides }),
      'helpers.ts': HELPERS,
      'app.ts': app,
    },
  })
  expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
  expect(checked.byFile.get('app.ts') ?? []).toEqual([])
}

describe('the Database states the functions that return one scalar', () => {
  it('prints SetofOptions.isScalar for a single scalar, and none for a row or for nothing', async () => {
    await check(MARKER, undefined)
  }, 240_000)

  it('reads a jsonb document declared as an array as one value', async () => {
    await check(ARRAY_APP, AS_ARRAY)
  }, 240_000)

  it('reads a jsonb document declared as an object as no row', async () => {
    await check(OBJECT_APP, AS_OBJECT)
  }, 240_000)
})
