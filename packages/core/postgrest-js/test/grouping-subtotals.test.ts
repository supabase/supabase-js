import { PostgrestClient } from '../src/index'
import { expectType, TypeEqual } from './types'

// The rows of the grouping sets of migrations 00000000000046_grouping_set_typed_keys.sql,
// 00000000000048_grouping_typed_keys_and_null_sets.sql and
// 00000000000050_grouping_unknown_identities_and_carried_facts.sql agree with the types the planner prints: a NULL the query makes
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
    // each detail row has the subtotal row of its own `id::int4`, whatever else the view holds
    const details = data.filter((row) => row.id !== null)
    expect(details.length).toBeGreaterThan(0)
    expect(nulls(data, 'id')).toHaveLength(details.length)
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
    // the grand total row counts every user, and a user whose stored status is NULL makes a NULL group of its own
    const users = text.data.reduce((sum, row) => sum + row.n, 0) / 2
    expect(nulls(text.data, 'label').some((row) => row.n === users)).toBe(true)
  })
})

describe('what the tracer cannot tell, and the facts it carries (migration 50)', () => {
  const nulls = <T>(rows: T[], field: keyof T) => rows.filter((row) => row[field] === null)
  const read = <T>({ data, error }: { data: T[] | null; error: Error | null }) => {
    if (error) throw error
    return data ?? []
  }

  test('two domains whose schema and name join to one spelling are two types', async () => {
    type Row = Fns['s50_dotted_other_domain']['Returns'][number]
    expectType<TypeEqual<Row['x'], string | null>>(true)
    // the table holds two labels: each has the subtotal row of its own cast to the other domain
    const rows = read(await postgrest.rpc('s50_dotted_other_domain'))
    expect(nulls(rows, 'x')).toHaveLength(2)
    // the control: the cast to its own domain is the identity
    expectType<TypeEqual<Fns['s50_dotted_own_domain']['Returns'][number]['x'], string>>(true)
    const own = read(await postgrest.rpc('s50_dotted_own_domain'))
    expect(own.length).toBeGreaterThan(0)
    expect(nulls(own, 'x')).toHaveLength(0)
  })

  test('count() and a VALUES column are bigint, so the cast to it is the identity', async () => {
    expectType<TypeEqual<Fns['s50_count_rollup_cast']['Returns'][number]['x'], number | null>>(true)
    expectType<TypeEqual<Fns['s50_values_rollup_cast']['Returns'][number]['x'], number | null>>(
      true
    )
    expect(nulls(read(await postgrest.rpc('s50_count_rollup_cast')), 'x')).toHaveLength(1)
    expect(nulls(read(await postgrest.rpc('s50_values_rollup_cast')), 'x')).toHaveLength(1)
    // the controls: the item makes the column part of every set
    expectType<TypeEqual<Fns['s50_count_kept_by_item']['Returns'][number]['x'], number>>(true)
    expectType<TypeEqual<Fns['s50_values_kept_by_item']['Returns'][number]['x'], number>>(true)
    for (const rows of [
      read(await postgrest.rpc('s50_count_kept_by_item')),
      read(await postgrest.rpc('s50_values_kept_by_item')),
    ]) {
      expect(rows.length).toBeGreaterThan(0)
      expect(nulls(rows, 'x')).toHaveLength(0)
    }
  })

  test('a cast target the catalog cannot resolve is the builtin here: no row has a NULL id', async () => {
    expectType<
      TypeEqual<Fns['s50_unknown_target_identity']['Returns'][number]['id'], number | null>
    >(true)
    const rows = read(await postgrest.rpc('s50_unknown_target_identity'))
    expect(rows.length).toBeGreaterThan(0)
    expect(nulls(rows, 'id')).toHaveLength(0)
  })

  test('an enum behind a redundant cast or a CASE with no ELSE is still NULL in the grand total row', async () => {
    expectType<
      TypeEqual<Fns['s50_enum_text_redundant_cast']['Returns'][number]['label'], string | null>
    >(true)
    expectType<
      TypeEqual<Fns['s50_enum_text_case_without_else']['Returns'][number]['label'], string | null>
    >(true)
    // the grand total row counts every row the groups count
    const grandTotal = <T extends { label: string | null; n: number }>(rows: T[]) => {
      const counted = rows.reduce((sum, row) => sum + row.n, 0) / 2
      return nulls(rows, 'label').some((row) => row.n === counted)
    }
    expect(grandTotal(read(await postgrest.rpc('s50_enum_text_redundant_cast')))).toBe(true)
    expect(grandTotal(read(await postgrest.rpc('s50_enum_text_case_without_else')))).toBe(true)
  })

  test('a CASE with no ELSE inside a COALESCE is NULL in no row, unless the set omits both columns', async () => {
    expectType<
      TypeEqual<Fns['s50_coalesce_conditional_case']['Returns'][number]['k'], number | null>
    >(true)
    const rows = read(await postgrest.rpc('s50_coalesce_conditional_case'))
    expect(rows.length).toBeGreaterThan(0)
    expect(nulls(rows, 'k')).toHaveLength(0)
    // the control: the grand total row omits the column both arguments read
    expect(nulls(read(await postgrest.rpc('s50_coalesce_case_over_omitted')), 'k')).toHaveLength(1)
  })

  test('a domain over an enum has the cast function of the enum, which a domain over text does not', async () => {
    expectType<
      TypeEqual<Fns['s50_private_domain_cast']['Returns'][number]['online'], boolean | null>
    >(true)
    const rows = read(await postgrest.rpc('s50_private_domain_cast'))
    expect(rows.length).toBeGreaterThan(0)
    expect(nulls(rows, 'online')).toHaveLength(0)
    // the control: the cast of a domain over a builtin type keeps the NULL of the grand total row
    const text = read(await postgrest.rpc('s50_private_domain_text'))
    expect(nulls(text, 'label')).toHaveLength(1)
  })
})
