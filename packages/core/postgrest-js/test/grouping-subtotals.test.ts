import { PostgrestClient } from '../src/index'
import { expectType, TypeEqual } from './types'

// The rows of the grouping sets of migrations 00000000000046_grouping_set_typed_keys.sql and
// 00000000000048_grouping_typed_keys_and_null_sets.sql agree with the types the planner prints: a NULL the query makes
// in the subtotal rows is in the type, and a NULL it does not make is no more than possible. Each function answers in
// one statement, so the rows are read against each other, not against fixed data. Runs against the test stack.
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

describe('the exact types of grouping keys, and the NULLs of each grouping set (migration 48)', () => {
  type UserStatus = SupabaseDatabase['public']['Enums']['user_status']
  const nulls = <T>(rows: T[], field: keyof T) => rows.filter((row) => row[field] === null)
  // the rows of a response, or its error (the call names its function as a literal, as the declarations are read from it)
  const read = <T>({ data, error }: { data: T[] | null; error: Error | null }) => {
    if (error) throw error
    return data ?? []
  }

  test('a CTE column keeps its type modifier: the bare cast of it is another item, the subtotal rows have no x', async () => {
    type Row = Fns['s48_cte_typmod_kept']['Returns'][number]
    expectType<TypeEqual<Row['x'], number | null>>(true)
    const { data, error } = await postgrest.rpc('s48_cte_typmod_kept')
    if (error) throw error
    expect(nulls(data, 'x').length).toBeGreaterThan(0)
    // the control: the cast repeats the modifier, which makes it the column
    type Kept = Fns['s48_cte_typmod_repeated']['Returns'][number]
    expectType<TypeEqual<Kept['x'], number>>(true)
    const kept = await postgrest.rpc('s48_cte_typmod_repeated')
    if (kept.error) throw kept.error
    expect(kept.data.length).toBeGreaterThan(0)
    expect(nulls(kept.data, 'x')).toHaveLength(0)
  })

  test('a bare type name that a schema before pg_catalog defines is not the builtin type', async () => {
    type Row = Fns['s48_bare_target_shadowed']['Returns'][number]
    expectType<TypeEqual<Row['id'], number | null>>(true)
    const { data, error } = await postgrest.rpc('s48_bare_target_shadowed')
    if (error) throw error
    expect(nulls(data, 'id')).toHaveLength(1)
    // the controls: a qualified name, a keyword type, and a path with pg_catalog first or left out
    expectType<TypeEqual<Fns['s48_bare_target_qualified']['Returns'][number]['id'], number>>(true)
    expectType<TypeEqual<Fns['s48_bare_target_keyword']['Returns'][number]['id'], number>>(true)
    expectType<TypeEqual<Fns['s48_bare_target_builtin_first']['Returns'][number]['id'], number>>(
      true
    )
    expectType<TypeEqual<Fns['s48_bare_target_implicit_builtin']['Returns'][number]['id'], number>>(
      true
    )
    for (const control of [
      read(await postgrest.rpc('s48_bare_target_qualified')),
      read(await postgrest.rpc('s48_bare_target_keyword')),
      read(await postgrest.rpc('s48_bare_target_builtin_first')),
      read(await postgrest.rpc('s48_bare_target_implicit_builtin')),
    ]) {
      expect(control.length).toBeGreaterThan(0)
      expect(nulls(control, 'id')).toHaveLength(0)
    }
  })

  test('a cast that repeats the modifier of the column is the column: the grand total row has no price', async () => {
    type Row = Fns['s48_typmod_repeated']['Returns'][number]
    expectType<TypeEqual<Row['price'], number | null>>(true)
    const { data, error } = await postgrest.rpc('s48_typmod_repeated')
    if (error) throw error
    expect(nulls(data, 'price')).toHaveLength(1)
    // the control: a bare `numeric` is another expression, the type only allows the NULL
    expectType<TypeEqual<Fns['s48_typmod_dropped']['Returns'][number]['price'], number | null>>(
      true
    )
  })

  test('an enum column of a view the tracer does not follow, or one that computes it, is still the enum', async () => {
    type Row = Fns['s48_computed_enum_explicit']['Returns'][number]
    expectType<TypeEqual<Row['status'], UserStatus | null>>(true)
    const { data, error } = await postgrest.rpc('s48_computed_enum_explicit')
    if (error) throw error
    expect(nulls(data, 'status')).toHaveLength(1)
    expectType<
      TypeEqual<Fns['s48_matview_enum_explicit']['Returns'][number]['status'], UserStatus | null>
    >(true)
    expectType<
      TypeEqual<Fns['s48_matview_enum_star']['Returns'][number]['status'], UserStatus | null>
    >(true)
    // the grand total row exists whatever the materialized view holds
    for (const rows of [
      read(await postgrest.rpc('s48_matview_enum_explicit')),
      read(await postgrest.rpc('s48_matview_enum_star')),
    ]) {
      expect(nulls(rows, 'status').length).toBeGreaterThan(0)
    }
  })

  test('a CASE branch, or a COALESCE, that no grouping set makes NULL is not NULL in any row', async () => {
    expectType<TypeEqual<Fns['s48_case_one_branch']['Returns'][number]['k'], number | null>>(true)
    expectType<TypeEqual<Fns['s48_coalesce_disjoint_sets']['Returns'][number]['k'], number | null>>(
      true
    )
    for (const rows of [
      read(await postgrest.rpc('s48_case_one_branch')),
      read(await postgrest.rpc('s48_coalesce_disjoint_sets')),
    ]) {
      expect(rows.length).toBeGreaterThan(0)
      expect(nulls(rows, 'k')).toHaveLength(0)
    }
    // the controls: a grouping set that omits every column the result reads
    for (const rows of [
      read(await postgrest.rpc('s48_coalesce_grand_total')),
      read(await postgrest.rpc('s48_case_every_branch')),
    ]) {
      expect(nulls(rows, 'k')).toHaveLength(1)
    }
  })

  test('a cast function that is called for NULL has a value for the grand total row', async () => {
    type Row = Fns['s48_user_cast_of_item']['Returns'][number]
    expectType<TypeEqual<Row['online'], boolean | null>>(true)
    const { data, error } = await postgrest.rpc('s48_user_cast_of_item')
    if (error) throw error
    expect(data.length).toBeGreaterThan(0)
    expect(nulls(data, 'online')).toHaveLength(0)
    // the control: the output conversion of an enum keeps the NULL
    const text = await postgrest.rpc('s48_enum_text_of_item')
    if (text.error) throw text.error
    expect(nulls(text.data, 'label')).toHaveLength(1)
  })
})
