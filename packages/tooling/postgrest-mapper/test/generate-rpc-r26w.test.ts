import { join } from 'node:path'
import { readSnapshot, schemaFromSnapshot, type AcquiredSchema } from '../src'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateResult } from './support/declarations'

// the committed schema of the postgrest-js tests: `result_form_ints` is a set of one integer, `user_statuses_online_set`
// a set of one enum array
const SNAPSHOT = join(__dirname, '../../../core/postgrest-js/test/postgrest-schema.json')

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`

// What PostgREST 16.8 answers (checked against the test database): `single()` asks for one object, and the singular
// handler unwraps `pgrst_scalar` only for a function that returns ONE scalar, so a set of scalars answers
// `{"pgrst_scalar":1}`; `maybeSingle()` fetches the list, whose handler unwraps the column, and takes the element. A
// projection of the scalar (`pgrst_scalar:pgrst_scalar->>missing` answers `[null]`) can change both the value and its
// name: nothing is proven of it.
const APP = `
import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
type Status = 'ONLINE' | 'OFFLINE'

// the bare call and the Functions entry are the set
const all = supabase.rpc('result_form_ints')
export type All = Expect<Equal<Data<typeof all>, number[]>>
export type Returns = Expect<Equal<SupabaseDatabase['public']['Functions']['result_form_ints']['Returns'], number[]>>

// single(): the one row of the set, as the server names its column
const one = supabase.rpc('result_form_ints').single()
export type One = Expect<Equal<Data<typeof one>, { pgrst_scalar: number }>>
// maybeSingle(): the element, unwrapped by the client
const maybe = supabase.rpc('result_form_ints').maybeSingle()
export type Maybe = Expect<Equal<Data<typeof maybe>, number | null>>
// the last of the two decides, as for the request
const lastOne = supabase.rpc('result_form_ints').maybeSingle().single()
export type LastOne = Expect<Equal<Data<typeof lastOne>, { pgrst_scalar: number }>>
const lastMaybe = supabase.rpc('result_form_ints').single().maybeSingle()
export type LastMaybe = Expect<Equal<Data<typeof lastMaybe>, number | null>>

// a set of scalar arrays is a set of scalars too
const arrays = supabase.rpc('user_statuses_online_set').single()
export type Arrays = Expect<Equal<Data<typeof arrays>, { pgrst_scalar: Status[] | null }>>
const arraysMaybe = supabase.rpc('user_statuses_online_set').maybeSingle()
export type ArraysMaybe = Expect<Equal<Data<typeof arraysMaybe>, Status[] | null>>

// one scalar is unwrapped by the singular handler
const scalar = supabase.rpc('get_status', { name_param: 'x' }).single()
export type Scalar = Expect<Equal<Data<typeof scalar>, Status | null>>

// a projection of the scalar column: its value and its name are unproven, a set and the one row of it alike
const projected = supabase.rpc('result_form_ints').select('pgrst_scalar:pgrst_scalar->>missing')
export type Projected = Expect<Equal<Data<typeof projected>, unknown[]>>
const projectedOne = supabase
  .rpc('result_form_ints')
  .select('pgrst_scalar:pgrst_scalar->>missing')
  .single()
export type ProjectedOne = Expect<Equal<Data<typeof projectedOne>, unknown>>
`

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = schemaFromSnapshot(await readSnapshot(SNAPSHOT))
})

describe('a set of scalars keeps its identity through the generated descriptor', () => {
  it('wraps the row of single(), and withholds a projected scalar', async () => {
    const result = await generateResult(acquired, APP)
    expect(result.diagnostics).toEqual([])
    const checked = typecheckConsumer({
      files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': APP },
    })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
  }, 180_000)
})
