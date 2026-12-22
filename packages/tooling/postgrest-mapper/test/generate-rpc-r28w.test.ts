import { join } from 'node:path'
import { readSnapshot, schemaFromSnapshot, type AcquiredSchema } from '../src'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateResult } from './support/declarations'

// the committed schema of the postgrest-js tests: `result_form_ints` is a set of one integer
const SNAPSHOT = join(__dirname, '../../../core/postgrest-js/test/postgrest-schema.json')

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`

// What PostgREST 16.8 answers (checked against the test database): `single()` of a set of scalars answers its one row
// as `{"pgrst_scalar":1}`, whatever type the caller states. `cast<T>()` states the type of one element and keeps the
// response shape, so it keeps the wrapper (`single<T>()` and `maybeSingle<T>()` mean `cast<T>().single()` and
// `cast<T>().maybeSingle()`); `returns` and `overrideTypes` state the whole result as the caller sees it: the array
// before `single()`, the object after it, which is the data already and takes no second wrapper. The entry of the call
// is planned by the chains the scanner reads (`single`, `returns`, `overrideTypes`).
const APP = `
import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient

const cast = supabase.rpc('result_form_ints').cast<bigint>()
export type Cast = Expect<Equal<Data<typeof cast>, bigint[]>>
const castOne = supabase.rpc('result_form_ints').cast<bigint>().single()
export type CastOne = Expect<Equal<Data<typeof castOne>, { pgrst_scalar: bigint }>>
const castMaybe = supabase.rpc('result_form_ints').cast<bigint>().maybeSingle()
export type CastMaybe = Expect<Equal<Data<typeof castMaybe>, bigint | null>>
const typedOne = supabase.rpc('result_form_ints').single<bigint>()
export type TypedOne = Expect<Equal<Data<typeof typedOne>, { pgrst_scalar: bigint }>>
const typedMaybe = supabase.rpc('result_form_ints').maybeSingle<bigint>()
export type TypedMaybe = Expect<Equal<Data<typeof typedMaybe>, bigint | null>>
const returnsOne = supabase.rpc('result_form_ints').returns<bigint[]>().single()
export type ReturnsOne = Expect<Equal<Data<typeof returnsOne>, { pgrst_scalar: bigint }>>
const overrideOne = supabase
  .rpc('result_form_ints')
  .overrideTypes<bigint[], { merge: false }>()
  .single()
export type OverrideOne = Expect<Equal<Data<typeof overrideOne>, { pgrst_scalar: bigint }>>

// after single() the data is the object: replacing it adds no wrapper
const oneCast = supabase.rpc('result_form_ints').single().cast<{ pgrst_scalar: bigint }>()
export type OneCast = Expect<Equal<Data<typeof oneCast>, { pgrst_scalar: bigint }>>
const oneOverride = supabase
  .rpc('result_form_ints')
  .single()
  .overrideTypes<{ pgrst_scalar: bigint }, { merge: false }>()
export type OneOverride = Expect<Equal<Data<typeof oneOverride>, { pgrst_scalar: bigint }>>
// ... and maybeSingle() is the element the list holds
const maybeOverride = supabase
  .rpc('result_form_ints')
  .maybeSingle()
  .overrideTypes<bigint, { merge: false }>()
export type MaybeOverride = Expect<Equal<Data<typeof maybeOverride>, bigint | null>>
`

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = schemaFromSnapshot(await readSnapshot(SNAPSHOT))
})

describe('replacing the element type of a set of scalars keeps the wire shape', () => {
  it('wraps the row of single() after cast, returns and overrideTypes, once', async () => {
    const result = await generateResult(acquired, APP)
    expect(result.diagnostics).toEqual([])
    const checked = typecheckConsumer({
      files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': APP },
    })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
  }, 180_000)
})
