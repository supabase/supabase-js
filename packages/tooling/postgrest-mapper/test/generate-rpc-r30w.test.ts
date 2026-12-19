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

// What PostgREST 16.8 answers (checked against the test database): `single()` of a set of scalars is its one row as
// `{"pgrst_scalar":1}`; `maybeSingle()` takes the element of the list. A replacement of the response (`single()` and
// then `cast`, `returns`, `overrideTypes`) is the object the caller states, and the set of scalars stays one for the
// call that comes after it. A projection of the scalar column is unproven, and a cast of its element does not prove
// the row `single()` answers.
const APP = `
import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
type Status = 'ONLINE' | 'OFFLINE'

// ---- the response form is kept when the response was replaced by one object
const a1 = supabase.rpc('result_form_ints').single().cast<{ pgrst_scalar: bigint }>().maybeSingle()
export type A1 = Expect<Equal<Data<typeof a1>, bigint | null>>
const a2 = supabase.rpc('result_form_ints').single().returns<{ pgrst_scalar: bigint }>().maybeSingle()
export type A2 = Expect<Equal<Data<typeof a2>, bigint | null>>
const a3 = supabase
  .rpc('result_form_ints')
  .single()
  .overrideTypes<{ pgrst_scalar: bigint }, { merge: false }>()
  .maybeSingle()
export type A3 = Expect<Equal<Data<typeof a3>, bigint | null>>
const a4 = supabase.rpc('result_form_ints').single().cast<{ pgrst_scalar: bigint }>()
export type A4 = Expect<Equal<Data<typeof a4>, { pgrst_scalar: bigint }>>

// ---- an element that is an array is kept whole by \`returns\` after \`maybeSingle()\`
const b1 = supabase.rpc('user_statuses_online_set').maybeSingle().returns<Status[]>()
export type B1 = Expect<Equal<Data<typeof b1>, Status[] | null>>
const b2 = supabase
  .rpc('user_statuses_online_set')
  .maybeSingle()
  .overrideTypes<Status[], { merge: false }>()
export type B2 = Expect<Equal<Data<typeof b2>, Status[] | null>>

// ---- a projection stays opaque whatever its element is cast to
const c1 = supabase.rpc('result_form_ints').select('pgrst_scalar').cast<number>().single()
export type C1 = Expect<Equal<Data<typeof c1>, unknown>>
const c2 = supabase.rpc('result_form_ints').select('pgrst_scalar').cast<number>()
export type C2 = Expect<Equal<Data<typeof c2>, number[]>>
const c3 = supabase.rpc('result_form_ints').select('pgrst_scalar').single()
export type C3 = Expect<Equal<Data<typeof c3>, unknown>>
`

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = schemaFromSnapshot(await readSnapshot(SNAPSHOT))
})

describe('the response form of a set of scalars survives a replacement of the data', () => {
  it('keeps the element after a replaced single(), the array whole, and a projection opaque', async () => {
    const result = await generateResult(acquired, APP)
    expect(result.diagnostics).toEqual([])
    const checked = typecheckConsumer({
      files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': APP },
    })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
  }, 180_000)
})
