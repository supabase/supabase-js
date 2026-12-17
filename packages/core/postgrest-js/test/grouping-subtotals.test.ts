import { PostgrestClient } from '../src/index'
import { expectType, TypeEqual } from './types'

// The rows of the grouping sets of migration 00000000000046_grouping_set_typed_keys.sql agree with the types the planner
// prints: a NULL the query makes in the subtotal rows is in the type, and a NULL it does not make is no more than
// possible. Each function answers in one statement, so the rows are read against each other, not against fixed data.
// Runs against the test stack.
const postgrest = new PostgrestClient('http://localhost:54321/rest/v1')
type Fns = SupabaseDatabase['public']['Functions']

describe('the subtotal rows of a grouping set', () => {
  test('a cast of the omitted column is NULL in the grand total row', async () => {
    type Row = Fns['s46_cast_selected_over_item']['Returns'][number]
    expectType<TypeEqual<Row['label'], string | null>>(true)
    const { data, error } = await postgrest.rpc('s46_cast_selected_over_item')
    if (error) throw error
    const totals = data.filter((row) => row.label === null)
    expect(totals).toHaveLength(1)
    expect(totals[0]!.n).toBe(data.length - 1)
  })

  test('the star of an enum behind an identity cast of its own type is NULL in the grand total row', async () => {
    type Row = Fns['s46_star_enum_identity']['Returns'][number]
    expectType<TypeEqual<Row['status'], SupabaseDatabase['public']['Enums']['user_status'] | null>>(
      true
    )
    const { data, error } = await postgrest.rpc('s46_star_enum_identity')
    if (error) throw error
    const totals = data.filter((row) => row.status === null)
    expect(totals).toHaveLength(1)
    const others = data.filter((row) => row.status !== null)
    expect(others.length).toBeGreaterThan(0)
    expect(totals[0]!.n).toBe(others.reduce((sum, row) => sum + row.n, 0))
  })

  test('a cast that changes the type modifier leaves the column in every row: the type only allows the NULL', async () => {
    type Row = Fns['s46_explicit_scale_change']['Returns'][number]
    expectType<TypeEqual<Row['price'], number | null>>(true)
    const { data, error } = await postgrest.rpc('s46_explicit_scale_change')
    if (error) throw error
    // the rows of both sets of the rollup are in the answer, and `price` is the product's in all of them
    expect(data.length).toBeGreaterThan(0)
    expect(data.every((row) => typeof row.price === 'number')).toBe(true)
  })
})
