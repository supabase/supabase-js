import { generateDeclarations, type AcquiredSchema } from '../src'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'

// The round-28 rpc wire. `SetofOptions.to` is `''` for every set that names no table, so the Database fallback (a call
// no planned entry answers, which the loose policy reads from `Functions`) tells the sets apart by their element: rows
// (`RETURNS TABLE`, a composite type) answer an object, scalars (a primitive, an array) answer `{ pgrst_scalar }`, and
// an element that could be either (`jsonb`) is unknown. What PostgREST 16.8 answers (checked against the test
// database): `get_username_and_status` single() is `{"username":"supabot","status":"ONLINE"}`, `result_form_ints`
// single() `{"pgrst_scalar":1}`, `s107_user_arrays` single() `{"pgrst_scalar":[{...}]}` (a set of arrays of rows of
// `users` is a set of scalars, whose type is not the relation), and the projection `pgrst_scalar:pgrst_scalar->>0` of
// `int_array_upto(1)` answers the text `"1"`.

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

// ---- the declaration: only a set of elements that are not rows of a relation names none
export type Table = Expect<Equal<F['get_username_and_status']['SetofOptions'], { from: '*'; to: ''; isOneToOne: false; isSetofReturn: true; isScalar: false }>>
export type Related = Expect<Equal<F['get_user_messages']['SetofOptions']['to'], 'messages'>>
export type Ints = Expect<Equal<F['result_form_ints']['SetofOptions']['to'], ''>>
// a set of arrays of rows of a table is a set of scalars: it names no relation
export type Arrays = Expect<Equal<F['s107_user_arrays']['SetofOptions'], { from: '*'; to: ''; isOneToOne: false; isSetofReturn: true; isScalar: true }>>

// ---- RETURNS TABLE is rows: one row of the set is the object
type Row = F['get_username_and_status']['Returns'][number]
const table = supabase.rpc('get_username_and_status', { name_param: 'supabot' }).single()
export type TableOne = Expect<Equal<Data<typeof table>, Row>>
const tableMaybe = supabase.rpc('get_username_and_status', { name_param: 'supabot' }).maybeSingle()
export type TableMaybe = Expect<Equal<Data<typeof tableMaybe>, Row | null>>
const tableRows = supabase.rpc('get_username_and_status', { name_param: 'supabot' }).select('username')
export type TableRows = Expect<Equal<Data<typeof tableRows>, Pick<Row, 'username'>[]>>
// a set over a table is rows as before
const related = supabase.rpc('get_user_messages', { user_row: null }).single()
export type RelatedOne = Expect<Equal<Data<typeof related>, F['get_user_messages']['Returns'][number]>>

// ---- a set of scalars answers the wrapped row
const ints = supabase.rpc('result_form_ints').single()
export type IntsOne = Expect<Equal<Data<typeof ints>, { pgrst_scalar: number }>>
const intsMaybe = supabase.rpc('result_form_ints').maybeSingle()
export type IntsMaybe = Expect<Equal<Data<typeof intsMaybe>, number | null>>
const arrays = supabase.rpc('s107_user_arrays').single()
export type ArraysOne = Expect<Equal<Data<typeof arrays>, { pgrst_scalar: F['s107_user_arrays']['Returns'][number] }>>
// ... so does one whose element is jsonb: the Database says it is a set of scalars (\`isScalar\`), which the type of its
// element, that could be a row as well, does not tell (round 30)
const jsons = supabase.rpc('s107_jsons').single()
export type JsonsOne = Expect<Equal<Data<typeof jsons>, { pgrst_scalar: F['s107_jsons']['Returns'][number] }>>

// ---- a projection of a call known to answer a scalar is unproven
const arrayProjected = supabase.rpc('int_array_upto', { n: 1 }).select('pgrst_scalar:pgrst_scalar->>0')
export type ArrayProjected = Expect<Equal<Data<typeof arrayProjected>, unknown>>
const arrayWhole = supabase.rpc('int_array_upto', { n: 1 })
export type ArrayWhole = Expect<Equal<Data<typeof arrayWhole>, number[] | null>>
const scalarProjected = supabase.rpc('get_status', { name_param: 'supabot' }).select('pgrst_scalar::text')
export type ScalarProjected = Expect<Equal<Data<typeof scalarProjected>, unknown>>
`

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 240_000)

describe('the Database fallback tells a set of rows from a set of scalars', () => {
  it('reads the wire of each from its element', async () => {
    const p = await createTempProject(acquired, { 'src/app.ts': NO_QUERIES })
    let result
    try {
      // no `unplanned` option: the loose policy, which reads a call no entry answers from the Database
      result = await generateDeclarations({
        configFileName: p.configFileName,
        options: { ...p.options, defaultSchema: 'public' },
        deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
      })
    } finally {
      p.remove()
    }
    expect(result.diagnostics).toEqual([])
    const checked = typecheckConsumer({
      files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': APP },
    })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
  }, 240_000)
})
