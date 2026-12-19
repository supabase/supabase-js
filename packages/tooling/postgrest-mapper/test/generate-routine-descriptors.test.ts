import { join } from 'node:path'
import {
  buildRoutineDescriptors,
  readSnapshot,
  schemaFromSnapshot,
  type AcquiredSchema,
} from '../src'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { generateResult } from './support/declarations'

// the committed schema of the postgrest-js tests: one routine per result form, and the overloads that differ by key set
const SNAPSHOT = join(__dirname, '../../../core/postgrest-js/test/postgrest-schema.json')

const HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`

// Every result form is called once. The `Functions` entry of a routine and the data of a call of it come from one
// descriptor, so each pair agrees: the same value for a scalar, an array, an anonymous record and a void, and for a
// composite or a table the same cardinality and rows the call may prove narrower (a non-null column).
const APP = `
import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
type Fns = SupabaseDatabase['public']['Functions']
type Status = 'ONLINE' | 'OFFLINE'
type Many<T> = T extends readonly unknown[] ? true : false

// one scalar
const scalar = supabase.rpc('get_status', { name_param: 'x' })
export type Scalar = Expect<Equal<Data<typeof scalar>, Fns['get_status']['Returns']>>
export type ScalarIs = Expect<Equal<Fns['get_status']['Returns'], Status | null>>

// a set of scalars: here each element is proven non-null (SELECT 1), and a body the tracer cannot prove stays nullable
const ints = supabase.rpc('result_form_ints')
export type Ints = Expect<Equal<Data<typeof ints>, Fns['result_form_ints']['Returns']>>
export type IntsIs = Expect<Equal<Fns['result_form_ints']['Returns'], number[]>>

// an array is the one value of the function, a set of arrays are rows
const array = supabase.rpc('int_array_upto', { n: 3 })
export type Array_ = Expect<Equal<Data<typeof array>, Fns['int_array_upto']['Returns']>>
export type ArrayIs = Expect<Equal<Fns['int_array_upto']['Returns'], number[] | null>>
const arrays = supabase.rpc('user_statuses_online_set')
export type Arrays = Expect<Equal<Data<typeof arrays>, Fns['user_statuses_online_set']['Returns']>>
export type ArraysIs = Expect<Equal<Fns['user_statuses_online_set']['Returns'], (Status[] | null)[]>>

// an anonymous record has no columns, and can be NULL: one, and a set of them
const record = supabase.rpc('result_form_record')
export type Record_ = Expect<Equal<Data<typeof record>, Fns['result_form_record']['Returns']>>
export type RecordIs = Expect<Equal<Fns['result_form_record']['Returns'], Record<string, unknown> | null>>
const records = supabase.rpc('result_form_records')
export type Records = Expect<Equal<Data<typeof records>, Fns['result_form_records']['Returns']>>
export type RecordsIs = Expect<
  Equal<Fns['result_form_records']['Returns'], (Record<string, unknown> | null)[]>
>

// void: the function returns nothing, the body is null
const none = supabase.rpc('void_func')
export type None = Expect<Equal<Data<typeof none>, null>>
export type NoneIs = Expect<Equal<Fns['void_func']['Returns'], undefined>>

// one row of a table, expanded: an object that is never null; the call may prove a column non-null
const row = supabase.rpc('function_returning_row')
export type Row = Expect<Equal<Data<typeof row> extends Fns['function_returning_row']['Returns'] ? true : false, true>>
export type RowOne = Expect<Equal<Many<Data<typeof row>> | Many<Fns['function_returning_row']['Returns']>, false>>
export type RowNotNull = Expect<Equal<null extends Fns['function_returning_row']['Returns'] ? true : false, false>>

// a set of rows of a table
const rows = supabase.rpc('function_returning_set_of_rows')
export type Rows = Expect<Equal<Data<typeof rows> extends Fns['function_returning_set_of_rows']['Returns'] ? true : false, true>>
export type RowsMany = Expect<Equal<Many<Data<typeof rows>> & Many<Fns['function_returning_set_of_rows']['Returns']>, true>>

// RETURNS TABLE: a set of objects
const table = supabase.rpc('get_username_and_status', { name_param: 'x' })
export type Table = Expect<Equal<Data<typeof table> extends Fns['get_username_and_status']['Returns'] ? true : false, true>>
export type TableMany = Expect<Equal<Many<Data<typeof table>> & Many<Fns['get_username_and_status']['Returns']>, true>>

// one OUT column: one object, not the scalar
const out = supabase.rpc('out_single', { a: 1 })
export type Out = Expect<Equal<Data<typeof out> extends Fns['out_single']['Returns'] ? true : false, true>>
export type OutOne = Expect<Equal<Many<Data<typeof out>> | Many<Fns['out_single']['Returns']>, false>>

// overloads: the key set picks the one whose entry says the same
const text = supabase.rpc('postgrest_resolvable_with_override_function', { a: 'x' })
export type Text = Expect<Equal<Data<typeof text>, number>>
const num = supabase.rpc('postgrest_resolvable_with_override_function', { b: 1 })
export type Num = Expect<Equal<Data<typeof num>, string>>
const profile = supabase.rpc('postgrest_resolvable_with_override_function', { profile_id: 1 })
export type Profile = Expect<Equal<Many<Data<typeof profile>>, true>>
`

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = schemaFromSnapshot(await readSnapshot(SNAPSHOT))
})

describe('a routine is described once, for the database type and the planned calls', () => {
  it('types the data of a call as the Functions entry of the routine, for every result form', async () => {
    const result = await generateResult(acquired, APP)
    expect(result.diagnostics).toEqual([])
    // no call is an error: the planner's form is the form the catalog gives the routine
    expect(result.text).not.toMatch(/method: '\w+'\n\s+error: "the planner reports the form/)

    const checked = typecheckConsumer({
      files: { 'db.d.ts': result.text, 'helpers.ts': HELPERS, 'app.ts': APP },
    })
    expect(checked.byFile.get('db.d.ts') ?? []).toEqual([])
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
  }, 180_000)

  it('derives the form, the nullability, the keys and the transport of every overload', () => {
    const routines = buildRoutineDescriptors(acquired.supplementary)
    const only = (name: string, argTypes?: string) => {
      const found = (routines.get(`public.${name}`) ?? []).filter(
        (r) => argTypes === undefined || r.signature.argTypes.join(',') === argTypes
      )
      expect(found).toHaveLength(1)
      return found[0]!
    }
    const result = (name: string) => {
      const { kind, setof, form, nullable } = only(name).result
      return { kind, setof, form, nullable }
    }
    expect(result('get_status')).toEqual({
      kind: 'scalar',
      setof: false,
      form: 'single-scalar',
      nullable: true,
    })
    expect(result('result_form_ints')).toMatchObject({
      kind: 'scalar',
      setof: true,
      form: 'setof-scalar',
    })
    expect(result('int_array_upto')).toMatchObject({
      kind: 'scalar-array',
      setof: false,
      form: 'single-scalar',
    })
    expect(result('user_statuses_online_set')).toMatchObject({
      kind: 'scalar-array',
      setof: true,
      form: 'setof-scalar',
    })
    expect(result('result_form_record')).toEqual({
      kind: 'anonymous-record',
      setof: false,
      form: 'single-scalar',
      nullable: true,
    })
    expect(result('result_form_records')).toMatchObject({
      kind: 'anonymous-record',
      setof: true,
      form: 'setof-scalar',
    })
    expect(result('void_func')).toEqual({
      kind: 'void',
      setof: false,
      form: 'single-scalar',
      nullable: false,
    })
    expect(result('function_returning_row')).toEqual({
      kind: 'named-composite',
      setof: false,
      form: 'single-composite',
      nullable: false,
    })
    expect(result('function_returning_set_of_rows')).toMatchObject({
      kind: 'named-composite',
      setof: true,
      form: 'rowset',
    })
    expect(result('get_username_and_status')).toMatchObject({
      kind: 'table',
      setof: true,
      form: 'rowset',
    })
    expect(result('out_single')).toMatchObject({
      kind: 'table',
      setof: false,
      form: 'single-composite',
    })

    // keys: a default value makes a key optional, an unnamed argument is the empty name
    const partial = only('da_partial')
    expect(partial.requiredKeys).toEqual(['', 'n'])
    expect(partial.allowedKeys).toEqual(['', 'n', 'm'])

    // transport: a function takes GET and HEAD whatever its volatility (a read-only plan), a lone unnamed json parameter
    // is the body and a POST
    expect(only('get_status').methods).toEqual(['GET', 'HEAD', 'POST'])
    expect(only('set_users_offline').methods).toEqual(['GET', 'HEAD', 'POST'])
    expect(only('int_array_upto').methods).toEqual(['GET', 'HEAD', 'POST'])
    const body = only('polymorphic_function_with_unnamed_jsonb')
    expect(body.transport.body).toBe('jsonb')
    expect(body.methods).toEqual(['POST'])
    expect(only('get_status').transport.body).toBeNull()
  })
})
