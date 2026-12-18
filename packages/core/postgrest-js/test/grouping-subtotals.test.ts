import { PostgrestClient } from '../src/index'
import { expectType, TypeEqual } from './types'

// The rows of the grouping sets of migrations 00000000000046_grouping_set_typed_keys.sql,
// 00000000000048_grouping_typed_keys_and_null_sets.sql and
// 00000000000050_grouping_unknown_identities_and_carried_facts.sql and
// 00000000000052_grouping_common_types_and_null_composition.sql agree with the types the planner prints: a NULL the query makes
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
    // the cast repeats the modifier, which makes it the column in every row, but the item differs in a cast, so it is of unknown identity and the type allows a NULL no row has (accepted limit)
    type Kept = Fns['s48_cte_typmod_repeated']['Returns'][number]
    expectType<TypeEqual<Kept['x'], number | null>>(true)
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
    // a qualified name, a keyword type, and a path with pg_catalog first or left out are the builtin type, but the item differs in a cast, so it is of unknown identity and the type allows a NULL no row has (accepted limit)
    expectType<TypeEqual<Fns['s48_bare_target_qualified']['Returns'][number]['id'], number | null>>(
      true
    )
    expectType<TypeEqual<Fns['s48_bare_target_keyword']['Returns'][number]['id'], number | null>>(
      true
    )
    expectType<
      TypeEqual<Fns['s48_bare_target_builtin_first']['Returns'][number]['id'], number | null>
    >(true)
    expectType<
      TypeEqual<Fns['s48_bare_target_implicit_builtin']['Returns'][number]['id'], number | null>
    >(true)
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
    // the cast to its own domain is the column in every row, but the item differs in a cast, so it is of unknown identity and the type allows a NULL no row has (accepted limit)
    expectType<TypeEqual<Fns['s50_dotted_own_domain']['Returns'][number]['x'], string | null>>(true)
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
    // the item makes the column part of every set, but the item differs in a cast, so it is of unknown identity and the type allows a NULL no row has (accepted limit)
    expectType<TypeEqual<Fns['s50_count_kept_by_item']['Returns'][number]['x'], number | null>>(
      true
    )
    expectType<TypeEqual<Fns['s50_values_kept_by_item']['Returns'][number]['x'], number | null>>(
      true
    )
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

describe('the common type of VALUES and COALESCE, aggregate results, array ranks and carried NULLs (migration 52)', () => {
  const nulls = <T>(rows: T[], field: keyof T) => rows.filter((row) => row[field] === null)
  const read = <T>({ data, error }: { data: T[] | null; error: Error | null }) => {
    if (error) throw error
    return data ?? []
  }

  test('a domain that meets a literal is its base type: the cast to the domain is another expression', async () => {
    expectType<
      TypeEqual<Fns['s52_values_domain_literal']['Returns'][number]['present'], boolean | null>
    >(true)
    expect(nulls(read(await postgrest.rpc('s52_values_domain_literal')), 'present')).toHaveLength(1)
    // every row is the domain, so the cast is the column, but the item differs in a cast, so it is of unknown identity and the type allows a NULL no row has (accepted limit)
    expectType<
      TypeEqual<Fns['s52_values_domain_all']['Returns'][number]['present'], boolean | null>
    >(true)
    const all = read(await postgrest.rpc('s52_values_domain_all'))
    expect(all.length).toBeGreaterThan(0)
    expect(nulls(all, 'present')).toHaveLength(0)
  })

  test('rows of no type are text, two numeric types the wider one: the cast to it is the identity', async () => {
    expectType<TypeEqual<Fns['s52_values_text_rollup']['Returns'][number]['label'], string | null>>(
      true
    )
    expectType<TypeEqual<Fns['s52_values_numeric_rollup']['Returns'][number]['k'], number | null>>(
      true
    )
    expect(nulls(read(await postgrest.rpc('s52_values_text_rollup')), 'label')).toHaveLength(1)
    expect(nulls(read(await postgrest.rpc('s52_values_numeric_rollup')), 'k')).toHaveLength(1)
    // the item makes the column part of every set, but the item differs in a cast, so it is of unknown identity and the type allows a NULL no row has (accepted limit)
    expectType<TypeEqual<Fns['s52_values_text_kept']['Returns'][number]['label'], string | null>>(
      true
    )
    expectType<TypeEqual<Fns['s52_values_numeric_kept']['Returns'][number]['k'], number | null>>(
      true
    )
    expect(nulls(read(await postgrest.rpc('s52_values_text_kept')), 'label')).toHaveLength(0)
    expect(nulls(read(await postgrest.rpc('s52_values_numeric_kept')), 'k')).toHaveLength(0)
  })

  test('a COALESCE of a domain and a literal is text, not the domain', async () => {
    expectType<
      TypeEqual<Fns['s52_coalesce_domain_literal']['Returns'][number]['label'], string | null>
    >(true)
    expect(nulls(read(await postgrest.rpc('s52_coalesce_domain_literal')), 'label')).toHaveLength(1)
    // the cast to text is the column in every row, but the item differs in a cast, so it is of unknown identity and the type allows a NULL no row has (accepted limit)
    expectType<TypeEqual<Fns['s52_coalesce_text_kept']['Returns'][number]['label'], string | null>>(
      true
    )
    const kept = read(await postgrest.rpc('s52_coalesce_text_kept'))
    expect(kept.length).toBeGreaterThan(0)
    expect(nulls(kept, 'label')).toHaveLength(0)
  })

  test('string_agg(unknown, bytea) is the bytea one: the cast to text is another expression', async () => {
    expectType<TypeEqual<Fns['s52_string_agg_bytea']['Returns'][number]['label'], string | null>>(
      true
    )
    // one subtotal row per group of the aggregate
    expect(nulls(read(await postgrest.rpc('s52_string_agg_bytea')), 'label')).toHaveLength(2)
    // the text one, whose cast to text is the column in every row, but the item differs in a cast, so it is of unknown identity and the type allows a NULL no row has (accepted limit)
    expectType<TypeEqual<Fns['s52_string_agg_text']['Returns'][number]['label'], string | null>>(
      true
    )
    const text = read(await postgrest.rpc('s52_string_agg_text'))
    expect(text.length).toBeGreaterThan(0)
    expect(nulls(text, 'label')).toHaveLength(0)
  })

  test('a written array rank is no other type', async () => {
    expectType<
      TypeEqual<Fns['s52_array_rank_rollup']['Returns'][number]['missing'], boolean | null>
    >(true)
    expect(nulls(read(await postgrest.rpc('s52_array_rank_rollup')), 'missing')).toHaveLength(1)
    // the control: the item is the selected one in every set
    expectType<TypeEqual<Fns['s52_array_rank_item']['Returns'][number]['missing'], boolean>>(true)
    const item = read(await postgrest.rpc('s52_array_rank_item'))
    expect(item.length).toBeGreaterThan(0)
    expect(nulls(item, 'missing')).toHaveLength(0)
  })

  test('a bare type name is the first definition along the search path', async () => {
    expectType<TypeEqual<Fns['s52_bare_domain_target']['Returns'][number]['id'], number | null>>(
      true
    )
    // the cast to the domain of `public` is not the column: the sets that omit the column have a NULL id
    expect(nulls(read(await postgrest.rpc('s52_bare_domain_target')), 'id')).toHaveLength(3)
    // `public` has no `int8`, so the cast is the builtin identity in every row, but the item differs in a cast, so it is of unknown identity and the type allows a NULL no row has (accepted limit)
    expectType<TypeEqual<Fns['s52_bare_builtin_target']['Returns'][number]['id'], number | null>>(
      true
    )
    const builtin = read(await postgrest.rpc('s52_bare_builtin_target'))
    expect(builtin.length).toBeGreaterThan(0)
    expect(nulls(builtin, 'id')).toHaveLength(0)
  })

  test('a path that omits pg_catalog searches it first, then the schemas in order', async () => {
    // `public` is the whole path, or follows pg_catalog: the bare name is its domain either way
    expectType<
      TypeEqual<Fns['s52_bare_domain_target_implicit']['Returns'][number]['id'], number | null>
    >(true)
    expect(nulls(read(await postgrest.rpc('s52_bare_domain_target_implicit')), 'id')).toHaveLength(
      3
    )
    expectType<
      TypeEqual<Fns['s52_bare_domain_target_catalog_first']['Returns'][number]['id'], number | null>
    >(true)
    expect(
      nulls(read(await postgrest.rpc('s52_bare_domain_target_catalog_first')), 'id')
    ).toHaveLength(3)
    // `int8` is a pg_catalog type, which ends the search before `public`, so the cast is the column in every row, but the item differs in a cast, so it is of unknown identity and the type allows a NULL no row has (accepted limit)
    expectType<
      TypeEqual<Fns['s52_bare_builtin_target_implicit']['Returns'][number]['id'], number | null>
    >(true)
    const builtin = read(await postgrest.rpc('s52_bare_builtin_target_implicit'))
    expect(builtin.length).toBeGreaterThan(0)
    expect(nulls(builtin, 'id')).toHaveLength(0)
  })

  test('a typed literal in one subtree hides no difference in another', async () => {
    expectType<
      TypeEqual<Fns['s52_typed_literal_other_item']['Returns'][number]['k'], number | null>
    >(true)
    expect(nulls(read(await postgrest.rpc('s52_typed_literal_other_item')), 'k')).toHaveLength(3)
    // the conversion to its own type is the column in every row, but the item differs in a cast, so it is of unknown identity and the type allows a NULL no row has (accepted limit)
    expectType<
      TypeEqual<Fns['s52_typed_literal_same_item']['Returns'][number]['k'], number | null>
    >(true)
    const same = read(await postgrest.rpc('s52_typed_literal_same_item'))
    expect(same.length).toBeGreaterThan(0)
    expect(nulls(same, 'k')).toHaveLength(0)
  })

  test('a NULL there for every row is carried through the CTE, a value is not', async () => {
    expectType<TypeEqual<Fns['s52_null_column_fallback']['Returns'][number]['k'], number | null>>(
      true
    )
    expect(nulls(read(await postgrest.rpc('s52_null_column_fallback')), 'k')).toHaveLength(1)
    // the control: the column has a value in every row, which the set that omits `id` has
    expectType<TypeEqual<Fns['s52_value_column_fallback']['Returns'][number]['k'], number | null>>(
      true
    )
    expect(nulls(read(await postgrest.rpc('s52_value_column_fallback')), 'k')).toHaveLength(0)
  })

  test('a COALESCE of two conditional NULLs is NULL in no row, one with a NULL constant is', async () => {
    expectType<TypeEqual<Fns['s52_coalesce_two_cases']['Returns'][number]['label'], string | null>>(
      true
    )
    expect(nulls(read(await postgrest.rpc('s52_coalesce_two_cases')), 'label')).toHaveLength(0)
    expectType<
      TypeEqual<Fns['s52_coalesce_null_and_case']['Returns'][number]['label'], string | null>
    >(true)
    // the NULL status and the grand total row
    expect(nulls(read(await postgrest.rpc('s52_coalesce_null_and_case')), 'label')).toHaveLength(2)
  })

  test('a COALESCE of the NULLs of two outer joins is NULL where neither matched', async () => {
    expectType<TypeEqual<Fns['s52_coalesce_two_joins']['Returns'][number]['label'], string | null>>(
      true
    )
    expect(nulls(read(await postgrest.rpc('s52_coalesce_two_joins')), 'label')).toHaveLength(1)
    // the control: the CASE has a value exactly where the join missed
    expectType<
      TypeEqual<Fns['s52_coalesce_join_and_case']['Returns'][number]['label'], string | null>
    >(true)
    const joined = read(await postgrest.rpc('s52_coalesce_join_and_case'))
    expect(joined.length).toBeGreaterThan(0)
    expect(nulls(joined, 'label')).toHaveLength(0)
  })

  test('a domain no list of the catalog has keeps the cast function of its base type', async () => {
    expectType<TypeEqual<Fns['s52_body_domain_cast']['Returns'][number]['online'], boolean | null>>(
      true
    )
    const rows = read(await postgrest.rpc('s52_body_domain_cast'))
    expect(rows.length).toBeGreaterThan(0)
    expect(nulls(rows, 'online')).toHaveLength(0)
  })
})

// The rows of migration 00000000000057_grouping_identity_and_omitted_sets.sql: what makes two grouping expressions one
// (the PostgreSQL type of an aggregate, of an operator or a function result, of an array name), and which sets of a
// GROUPING SETS omit a column. Each function is run and its rows are read against the type the planner prints for it: a
// control has the same shape and no NULL in its rows, a function whose expressions differ has the NULLs of the sets that omit
// the column. `s57_items` has three rows (ids 10050-10052, the second without a status), so the counts are fixed.
describe('what makes grouping expressions one, and the sets that omit a column (migration 57)', () => {
  const nulls = <T>(rows: T[], field: keyof T) => rows.filter((row) => row[field] === null)
  const read = <T>({ data, error }: { data: T[] | null; error: Error | null }) => {
    if (error) throw error
    return data ?? []
  }

  test('F1: string_agg over an enum named bytea is the text aggregate, the cast to the built-in bytea converts it', async () => {
    type Row = Fns['s57_string_agg_user_bytea']['Returns'][number]
    expectType<TypeEqual<Row['missing'], boolean | null>>(true)
    const rows = read(await postgrest.rpc('s57_string_agg_user_bytea'))
    expect(rows).toHaveLength(2)
    expect(nulls(rows, 'missing')).toHaveLength(1)
    // the built-in bytea aggregate and the text one give the type the cast names, and `missing` is in every set, but the item differs in a cast, so it is of unknown identity and the type allows a NULL no row has (accepted limit)
    expectType<
      TypeEqual<Fns['s57_string_agg_builtin_bytea']['Returns'][number]['missing'], boolean | null>
    >(true)
    const builtin = read(await postgrest.rpc('s57_string_agg_builtin_bytea'))
    expect(builtin).toHaveLength(2)
    expect(nulls(builtin, 'missing')).toHaveLength(0)
    expectType<TypeEqual<Fns['s57_string_agg_text']['Returns'][number]['missing'], boolean | null>>(
      true
    )
    const text = read(await postgrest.rpc('s57_string_agg_text'))
    expect(text).toHaveLength(2)
    expect(nulls(text, 'missing')).toHaveLength(0)
  })

  test('F3: the result type of `id + 1` is not that of `id::numeric + 1`, the converted operand is the same expression only where the operator converts it', async () => {
    expectType<TypeEqual<Fns['s57_arith_other_result']['Returns'][number]['k'], number | null>>(
      true
    )
    const other = read(await postgrest.rpc('s57_arith_other_result'))
    expect(other).toHaveLength(6)
    expect(nulls(other, 'k')).toHaveLength(3)
    // the control: `id + 1.5` converts `id` to numeric itself, so the grouping item is the selected expression
    expectType<TypeEqual<Fns['s57_arith_same_result']['Returns'][number]['k'], number | null>>(true)
    const same = read(await postgrest.rpc('s57_arith_same_result'))
    expect(same).toHaveLength(6)
    expect(nulls(same, 'k')).toHaveLength(0)
  })

  test('F4: a function that takes the converted operand is the same expression as the stacked cast, through another conversion it is not', async () => {
    expectType<TypeEqual<Fns['s57_function_other_hop']['Returns'][number]['k'], number | null>>(
      true
    )
    const other = read(await postgrest.rpc('s57_function_other_hop'))
    expect(other).toHaveLength(6)
    expect(nulls(other, 'k')).toHaveLength(3)
    expectType<TypeEqual<Fns['s57_function_stacked_cast']['Returns'][number]['k'], number | null>>(
      true
    )
    const stacked = read(await postgrest.rpc('s57_function_stacked_cast'))
    expect(stacked).toHaveLength(6)
    expect(nulls(stacked, 'k')).toHaveLength(0)
  })

  test('F5: `pg_catalog._int8` and `bigint[]` are one array type, `_int4` is another', async () => {
    expectType<TypeEqual<Fns['s57_array_other_type']['Returns'][number]['k'], number[] | null>>(
      true
    )
    const other = read(await postgrest.rpc('s57_array_other_type'))
    expect(other).toHaveLength(6)
    expect(nulls(other, 'k')).toHaveLength(3)
    expectType<TypeEqual<Fns['s57_array_two_spellings']['Returns'][number]['k'], number[] | null>>(
      true
    )
    const spellings = read(await postgrest.rpc('s57_array_two_spellings'))
    expect(spellings).toHaveLength(6)
    expect(nulls(spellings, 'k')).toHaveLength(0)
  })

  test('F6: a COALESCE of columns the sets omit has a label in each set that keeps a value, none in a set that keeps none', async () => {
    // `(a, b)` has exactly one of the complementary labels and `(c)` the identifier: five rows, each with a label
    for (const fn of [
      's57_grouped_complementary_third',
      's57_grouped_complementary_third_star',
    ] as const) {
      expectType<TypeEqual<Fns[typeof fn]['Returns'][number]['label'], string | null>>(true)
    }
    const third = read(await postgrest.rpc('s57_grouped_complementary_third'))
    expect(third).toHaveLength(5)
    expect(nulls(third, 'label')).toHaveLength(0)
    const star = read(await postgrest.rpc('s57_grouped_complementary_third_star'))
    expect(star).toHaveLength(5)
    expect(nulls(star, 'label')).toHaveLength(0)
    // the controls: the empty set omits all three columns, and a set that keeps the CASE without a value has no label
    expectType<TypeEqual<Fns['s57_grouped_empty_set']['Returns'][number]['label'], string | null>>(
      true
    )
    const empty = read(await postgrest.rpc('s57_grouped_empty_set'))
    expect(empty).toHaveLength(6)
    expect(nulls(empty, 'label')).toHaveLength(1)
    expectType<
      TypeEqual<Fns['s57_grouped_disjoint_sets']['Returns'][number]['label'], string | null>
    >(true)
    const disjoint = read(await postgrest.rpc('s57_grouped_disjoint_sets'))
    expect(disjoint).toHaveLength(4)
    expect(nulls(disjoint, 'label')).toHaveLength(2)
  })

  test('F6: a cast, an operator and a COALESCE of the columns keep what each set omits, and what cannot is not read as a NULL', async () => {
    // the cast of a column, `a || ''` and `coalesce(a, b)` are NULL in the sets that omit the column: five rows, each with a label
    for (const fn of [
      's57_grouped_cast',
      's57_grouped_operator',
      's57_grouped_nested_coalesce',
      's57_grouped_case',
      's57_grouped_union',
      's57_grouped_self_join',
      's57_grouped_left_join_matched',
    ] as const) {
      expectType<TypeEqual<Fns[typeof fn]['Returns'][number]['label'], string | null>>(true)
    }
    // a CASE over the columns, the arms of a UNION (one of constants), two uses of the SELECT paired by the identifier,
    // and the rows of `s57_items` joined to the SELECT: each has a label in every row
    const cast = read(await postgrest.rpc('s57_grouped_cast'))
    const operator = read(await postgrest.rpc('s57_grouped_operator'))
    const nested = read(await postgrest.rpc('s57_grouped_nested_coalesce'))
    const caseOver = read(await postgrest.rpc('s57_grouped_case'))
    const union = read(await postgrest.rpc('s57_grouped_union'))
    const selfJoin = read(await postgrest.rpc('s57_grouped_self_join'))
    const matched = read(await postgrest.rpc('s57_grouped_left_join_matched'))
    expect([cast, operator, nested, caseOver].map((rows) => rows.length)).toEqual([5, 5, 5, 5])
    expect([union.length, selfJoin.length, matched.length]).toEqual([6, 7, 9])
    for (const rows of [cast, operator, nested, caseOver, union, selfJoin, matched])
      expect(nulls(rows, 'label')).toHaveLength(0)
    // the control: the empty set omits all three columns, through the cast too, and its row has no label
    expectType<
      TypeEqual<Fns['s57_grouped_cast_empty_set']['Returns'][number]['label'], string | null>
    >(true)
    const empty = read(await postgrest.rpc('s57_grouped_cast_empty_set'))
    expect(empty).toHaveLength(6)
    expect(nulls(empty, 'label')).toHaveLength(1) // the nine rows of the matched LEFT JOIN: the join matched in each, and six of them are in a set that omits `a`
    expectType<
      TypeEqual<
        Fns['s57_grouped_left_join_matched_lone']['Returns'][number]['label'],
        string | null
      >
    >(true)
    const lone = read(await postgrest.rpc('s57_grouped_left_join_matched_lone'))
    expect(lone).toHaveLength(9)
    expect(nulls(lone, 'label')).toHaveLength(6)
    // the control: a column no set omits has a value in every row of the matched join
    expectType<
      TypeEqual<Fns['s57_grouped_left_join_matched_count']['Returns'][number]['total'], number>
    >(true)
    const count = read(await postgrest.rpc('s57_grouped_left_join_matched_count'))
    expect(count).toHaveLength(9)
    expect(nulls(count, 'total')).toHaveLength(0)
  })

  test('F7: an INTERSECT with an arm that is NULL in every row keeps the NULL in its only row', async () => {
    expectType<
      TypeEqual<Fns['s57_intersect_always_null']['Returns'][number]['label'], string | null>
    >(true)
    const always = read(await postgrest.rpc('s57_intersect_always_null'))
    expect(always).toHaveLength(1)
    expect(nulls(always, 'label')).toHaveLength(1)
    // the control: neither arm is NULL in every row, and each of the rows has a value in one of the two columns
    expectType<
      TypeEqual<Fns['s57_intersect_conditional_arms']['Returns'][number]['label'], string | null>
    >(true)
    const conditional = read(await postgrest.rpc('s57_intersect_conditional_arms'))
    expect(conditional).toHaveLength(3)
    expect(nulls(conditional, 'label')).toHaveLength(0)
  })

  test('F8: a type named pg_... or like an array name pg_catalog lacks is the type of its own schema', async () => {
    // the cast of `public.pg_s57_tag` is the column: `missing` is in every set under a plain grouping, not under a ROLLUP alone, but the item differs in a cast, so it is of unknown identity and the type allows a NULL no row has (accepted limit)
    expectType<
      TypeEqual<Fns['s57_pg_prefixed_domain']['Returns'][number]['missing'], boolean | null>
    >(true)
    const prefixed = read(await postgrest.rpc('s57_pg_prefixed_domain'))
    expect(prefixed).toHaveLength(2)
    expect(nulls(prefixed, 'missing')).toHaveLength(0)
    expectType<
      TypeEqual<Fns['s57_pg_prefixed_domain_rollup']['Returns'][number]['missing'], boolean | null>
    >(true)
    const rollup = read(await postgrest.rpc('s57_pg_prefixed_domain_rollup'))
    expect(rollup).toHaveLength(2)
    expect(nulls(rollup, 'missing')).toHaveLength(1)
    // `_void` is the domain of `public`, as `void` has no array type
    expectType<
      TypeEqual<Fns['s57_array_name_of_void']['Returns'][number]['missing'], boolean | null>
    >(true)
    const ofVoid = read(await postgrest.rpc('s57_array_name_of_void'))
    expect(ofVoid).toHaveLength(2)
    expect(nulls(ofVoid, 'missing')).toHaveLength(0)
    // `_int8` is the array type of pg_catalog, so the cast is the column in every row, but the item differs in a cast, so it is of unknown identity and the type allows a NULL no row has (accepted limit)
    expectType<
      TypeEqual<Fns['s57_array_name_owned']['Returns'][number]['missing'], boolean | null>
    >(true)
    const owned = read(await postgrest.rpc('s57_array_name_owned'))
    expect(owned).toHaveLength(2)
    expect(nulls(owned, 'missing')).toHaveLength(0)
  })

  test('F11: array_agg over a domain is the array of the domain, not the array of its base type', async () => {
    // the cast to the array of the domain is the column in every row, but the item differs in a cast, so it is of unknown identity and the type allows a NULL no row has (accepted limit)
    expectType<
      TypeEqual<Fns['s57_array_agg_domain']['Returns'][number]['missing'], boolean | null>
    >(true)
    const domain = read(await postgrest.rpc('s57_array_agg_domain'))
    expect(domain).toHaveLength(2)
    expect(nulls(domain, 'missing')).toHaveLength(0)
    expectType<
      TypeEqual<Fns['s57_array_agg_domain_base']['Returns'][number]['missing'], boolean | null>
    >(true)
    const base = read(await postgrest.rpc('s57_array_agg_domain_base'))
    expect(base).toHaveLength(2)
    expect(nulls(base, 'missing')).toHaveLength(1)
  })
})

// The rows of migration 00000000000059_grouping_omissions_after_the_sets.sql: a NULL made after the grouping is no NULL of a
// set, a nested COALESCE reads as the flat one, a CASE over the columns of the sets is NULL where every result is omitted,
// the result type of a COALESCE and a CASE tells expressions apart, the array type of a domain is the array of the domain
// whichever way it is spelled, an INTERSECT keeps the NULL of an arm only through a conversion that keeps NULL, and a named
// projection of a LEFT JOIN that a filter proves matched keeps the proof. `s59_items` has three rows (ids 10150-10152, the
// second without a status and a name), so the counts are fixed.
describe('what a NULL made after the grouping is, and the sets a nested COALESCE and a CASE read (migration 59)', () => {
  const nulls = <T>(rows: T[], field: keyof T) => rows.filter((row) => row[field] === null)
  const read = <T>({ data, error }: { data: T[] | null; error: Error | null }) => {
    if (error) throw error
    return data ?? []
  }

  test('F1: a COALESCE with a CASE fallback that tests the omitted column has a value in the grand total row', async () => {
    expectType<TypeEqual<Fns['s59_coalesce_case_fallback']['Returns'][number]['k'], number | null>>(
      true
    )
    const fallback = read(await postgrest.rpc('s59_coalesce_case_fallback'))
    expect(fallback).toHaveLength(4)
    expect(nulls(fallback, 'k')).toHaveLength(0)
    // the control: a NULL fallback leaves the grand total row NULL
    expectType<TypeEqual<Fns['s59_coalesce_null_fallback']['Returns'][number]['k'], number | null>>(
      true
    )
    const none = read(await postgrest.rpc('s59_coalesce_null_fallback'))
    expect(none).toHaveLength(4)
    expect(nulls(none, 'k')).toHaveLength(1)
  })

  test('F5: a nested COALESCE is NULL in the set that keeps only the NULL group of its first argument, as the flat one is', async () => {
    expectType<TypeEqual<Fns['s59_flat_coalesce_lone']['Returns'][number]['label'], string | null>>(
      true
    )
    const flat = read(await postgrest.rpc('s59_flat_coalesce_lone'))
    expect(flat).toHaveLength(5)
    expect(nulls(flat, 'label')).toHaveLength(1)
    expectType<
      TypeEqual<Fns['s59_nested_coalesce_lone']['Returns'][number]['label'], string | null>
    >(true)
    const nested = read(await postgrest.rpc('s59_nested_coalesce_lone'))
    expect(nested).toHaveLength(5)
    expect(nulls(nested, 'label')).toHaveLength(1)
    // the control: every set keeps `c`, which has a value in every row
    expectType<TypeEqual<Fns['s59_nested_coalesce_covered']['Returns'][number]['label'], string>>(
      true
    )
    const covered = read(await postgrest.rpc('s59_nested_coalesce_covered'))
    expect(covered).toHaveLength(6)
    expect(nulls(covered, 'label')).toHaveLength(0)
  })

  test('F6: a CASE over the columns of the sets is NULL in the sets every result is omitted from', async () => {
    expectType<TypeEqual<Fns['s59_case_over_rollup']['Returns'][number]['k'], number | null>>(true)
    const over = read(await postgrest.rpc('s59_case_over_rollup'))
    expect(over).toHaveLength(7)
    expect(nulls(over, 'k')).toHaveLength(4)
    // the controls: a result with a value in every set, and sets that omit different columns
    expectType<
      TypeEqual<Fns['s59_case_over_rollup_covered']['Returns'][number]['k'], number | null>
    >(true)
    const covered = read(await postgrest.rpc('s59_case_over_rollup_covered'))
    expect(covered).toHaveLength(7)
    expect(nulls(covered, 'k')).toHaveLength(0)
    expectType<TypeEqual<Fns['s59_case_disjoint_sets']['Returns'][number]['k'], number | null>>(
      true
    )
    const disjoint = read(await postgrest.rpc('s59_case_disjoint_sets'))
    expect(disjoint).toHaveLength(5)
    expect(nulls(disjoint, 'k')).toHaveLength(0)
  })

  test('F4: a COALESCE and a CASE of another result type are another expression, however their operands are cast', async () => {
    expectType<TypeEqual<Fns['s59_coalesce_other_result']['Returns'][number]['k'], number | null>>(
      true
    )
    const coalesce = read(await postgrest.rpc('s59_coalesce_other_result'))
    expect(coalesce).toHaveLength(6)
    expect(nulls(coalesce, 'k')).toHaveLength(3)
    expectType<TypeEqual<Fns['s59_case_other_result']['Returns'][number]['k'], number | null>>(true)
    const caseRows = read(await postgrest.rpc('s59_case_other_result'))
    expect(caseRows).toHaveLength(6)
    expect(nulls(caseRows, 'k')).toHaveLength(3)
    // the control: one expression written twice is in every set
    expectType<TypeEqual<Fns['s59_coalesce_same_result']['Returns'][number]['k'], number>>(true)
    const same = read(await postgrest.rpc('s59_coalesce_same_result'))
    expect(same).toHaveLength(6)
    expect(nulls(same, 'k')).toHaveLength(0)
  })

  test('F3: the array type of a domain is the array of the domain, spelled `_name` too', async () => {
    // the cast to `_name` is the column in every row, but the item differs in a cast, so it is of unknown identity and the type allows a NULL no row has (accepted limit)
    expectType<
      TypeEqual<
        Fns['s59_array_agg_domain_array_name']['Returns'][number]['missing'],
        boolean | null
      >
    >(true)
    const named = read(await postgrest.rpc('s59_array_agg_domain_array_name'))
    expect(named).toHaveLength(2)
    expect(nulls(named, 'missing')).toHaveLength(0)
    // the control: the array of another domain is another type
    expectType<
      TypeEqual<
        Fns['s59_array_agg_other_domain_array']['Returns'][number]['missing'],
        boolean | null
      >
    >(true)
    const other = read(await postgrest.rpc('s59_array_agg_other_domain_array'))
    expect(other).toHaveLength(2)
    expect(nulls(other, 'missing')).toHaveLength(1)
  })

  test('F12: an INTERSECT has the value a cast function maps the NULL of an arm to, not the NULL', async () => {
    expectType<
      TypeEqual<
        Fns['s59_intersect_converting_null']['Returns'][number]['k'],
        SupabaseDatabase['public']['Enums']['user_status'] | null
      >
    >(true)
    const converting = read(await postgrest.rpc('s59_intersect_converting_null'))
    expect(converting).toEqual([{ k: 'ONLINE' }])
    // the control: both arms are text, and the row without a name is the NULL of both
    expectType<TypeEqual<Fns['s59_intersect_text_null']['Returns'][number]['k'], string | null>>(
      true
    )
    const text = read(await postgrest.rpc('s59_intersect_text_null'))
    expect(text).toEqual([{ k: null }])
  })

  test('F7: a UNION ALL and a lateral VALUES row carry no facts of the sets, and are no refusal for sets that omit different columns', async () => {
    expectType<TypeEqual<Fns['s59_union_disjoint_sets']['Returns'][number]['k'], number | null>>(
      true
    )
    const union = read(await postgrest.rpc('s59_union_disjoint_sets'))
    expect(union).toHaveLength(6)
    expect(nulls(union, 'k')).toHaveLength(0)
    expectType<
      TypeEqual<Fns['s59_lateral_values_disjoint_sets']['Returns'][number]['k'], number | null>
    >(true)
    const lateral = read(await postgrest.rpc('s59_lateral_values_disjoint_sets'))
    expect(lateral).toHaveLength(5)
    expect(nulls(lateral, 'k')).toHaveLength(0)
  })

  test('B22 F8: a named projection of a LEFT JOIN that a filter proves matched keeps the proof, as a star does', async () => {
    // nine rows of the matched join, a label in each: through a CTE and through a view
    expectType<
      TypeEqual<Fns['s59_named_projection_matched']['Returns'][number]['label'], string | null>
    >(true)
    const matched = read(await postgrest.rpc('s59_named_projection_matched'))
    expect(matched).toHaveLength(9)
    expect(nulls(matched, 'label')).toHaveLength(0)
    expectType<
      TypeEqual<Fns['s59_view_projection_matched']['Returns'][number]['label'], string | null>
    >(true)
    const view = read(await postgrest.rpc('s59_view_projection_matched'))
    expect(view).toHaveLength(9)
    expect(nulls(view, 'label')).toHaveLength(0)
    // the controls: a column of the sets read alone keeps the NULL of the sets that omit it, and an unmatched join has its own
    expectType<
      TypeEqual<Fns['s59_named_projection_lone']['Returns'][number]['label'], string | null>
    >(true)
    const lone = read(await postgrest.rpc('s59_named_projection_lone'))
    expect(lone).toHaveLength(9)
    expect(nulls(lone, 'label')).toHaveLength(6)
    expectType<
      TypeEqual<Fns['s59_named_projection_unmatched']['Returns'][number]['label'], string | null>
    >(true)
    const unmatched = read(await postgrest.rpc('s59_named_projection_unmatched'))
    expect(unmatched).toHaveLength(3)
    expect(nulls(unmatched, 'label')).toHaveLength(1)
  })
})

// The rows of migration 00000000000061_set_operation_columns_and_type_identity.sql: an EXCEPT keeps what its left arm says of a
// column only where the arm reaches the common type as it is, and carries no omission of a grouping set, a cast of an array
// to its own type is no conversion, an array type the catalog does not tell of may be the array the cast is the identity
// for, an INTERSECT resolves an untyped NULL with the type of the other arm, and a cast that reaches a type by another path
// is another expression. `s61_items` has three rows (ids 10160-10162, the second without a status and a name).
describe('the columns of a set operation, the identity of an array type and an untyped NULL (migration 61)', () => {
  const nulls = <T>(rows: T[], field: keyof T) => rows.filter((row) => row[field] === null)
  const read = <T>({ data, error }: { data: T[] | null; error: Error | null }) => {
    if (error) throw error
    return data ?? []
  }

  test('F1: an EXCEPT does not carry the proof of a matched join across a cast function that maps NULL to a value', async () => {
    // the marker of the item without a status is NULL, the cast function makes it `ONLINE`, and the id of that row stays NULL
    expectType<
      TypeEqual<Fns['s61_except_converting_marker']['Returns'][number]['k'], number | null>
    >(true)
    const converting = read(await postgrest.rpc('s61_except_converting_marker'))
    expect(converting).toHaveLength(2)
    expect(nulls(converting, 'k')).toHaveLength(1)
    // the control: the arms are of one type, so a marker that is not NULL is a match
    expectType<TypeEqual<Fns['s61_except_matching_marker']['Returns'][number]['k'], number>>(true)
    const matching = read(await postgrest.rpc('s61_except_matching_marker'))
    expect(matching).toEqual([{ k: 10162 }])
  })

  test('F4: an EXCEPT of the grand total leaves no NULL, and one that cannot remove it leaves the NULL', async () => {
    expectType<TypeEqual<Fns['s61_except_grand_total']['Returns'][number]['k'], number | null>>(
      true
    )
    const coalesce = read(await postgrest.rpc('s61_except_grand_total'))
    expect(coalesce).toHaveLength(3)
    expect(nulls(coalesce, 'k')).toHaveLength(0)
    expectType<
      TypeEqual<Fns['s61_except_grand_total_case']['Returns'][number]['k'], number | null>
    >(true)
    const caseRows = read(await postgrest.rpc('s61_except_grand_total_case'))
    expect(caseRows).toHaveLength(3)
    expect(nulls(caseRows, 'k')).toHaveLength(0)
    // the control: the right arm has no row of NULLs, so the grand total stays
    expectType<
      TypeEqual<Fns['s61_except_grand_total_remains']['Returns'][number]['k'], number | null>
    >(true)
    const remains = read(await postgrest.rpc('s61_except_grand_total_remains'))
    expect(remains).toHaveLength(4)
    expect(nulls(remains, 'k')).toHaveLength(1)
  })

  test('F8: a conversion path the function supplies is the path written, and a path through another type is another one', async () => {
    expectType<
      TypeEqual<Fns['s61_function_cast_path_differs']['Returns'][number]['k'], number | null>
    >(true)
    const differs = read(await postgrest.rpc('s61_function_cast_path_differs'))
    expect(differs).toHaveLength(6)
    expect(nulls(differs, 'k')).toHaveLength(3)
    // the control: the same expression, in every set
    expectType<
      TypeEqual<Fns['s61_function_cast_path_supplied']['Returns'][number]['k'], number | null>
    >(true)
    const supplied = read(await postgrest.rpc('s61_function_cast_path_supplied'))
    expect(supplied).toHaveLength(6)
    expect(nulls(supplied, 'k')).toHaveLength(0)
  })

  test('F9: a cast of an array to its own type is no conversion: the grand total row is still NULL', async () => {
    expectType<TypeEqual<Fns['s61_array_identity_cast']['Returns'][number]['k'], string[] | null>>(
      true
    )
    const identity = read(await postgrest.rpc('s61_array_identity_cast'))
    expect(identity).toHaveLength(2)
    expect(nulls(identity, 'k')).toHaveLength(1)
    // the control: nothing makes the array NULL
    const covered = read(await postgrest.rpc('s61_array_identity_cast_covered'))
    expect(covered).toEqual([{ k: [] }])
  })

  test('F10: the array type of a domain the catalog does not tell of may be the array the cast is the identity for', async () => {
    // `missing` is the grouped expression whichever way the cast is read, so no row has a NULL
    expectType<
      TypeEqual<Fns['s61_unlisted_array_name']['Returns'][number]['missing'], boolean | null>
    >(true)
    const unlisted = read(await postgrest.rpc('s61_unlisted_array_name'))
    expect(unlisted).toHaveLength(2)
    expect(nulls(unlisted, 'missing')).toHaveLength(0)
  })

  test('F11: an INTERSECT resolves an untyped NULL with the type of the other arm', async () => {
    expectType<
      TypeEqual<Fns['s61_intersect_untyped_null']['Returns'][number]['k'], string[] | null>
    >(true)
    const untyped = read(await postgrest.rpc('s61_intersect_untyped_null'))
    expect(untyped).toEqual([{ k: null }])
    // the control: the value the other arm has next to its NULL
    const value = read(await postgrest.rpc('s61_intersect_untyped_value'))
    expect(value).toEqual([{ k: ['x'] }])
  })
})

// The rows of migration 00000000000062_grouping_nulls_after_the_sets.sql: a NULL an outer join makes after the sets is no
// NULL of a set, a filter that proves a column of the sets non-NULL leaves no set that omits it, a CASE and a COALESCE
// keep the NULL of a set only across a conversion that keeps NULL, a NULL a CASE made below the grouping stays one in a
// key every set keeps, and a named projection of a matched LEFT JOIN keeps the columns the sets keep. `s62_items` has
// three rows (ids 10170-10172, the second without a status and a name), so the counts are fixed.
describe('the NULLs of the sets, read after the grouping (migration 62)', () => {
  type UserStatus = SupabaseDatabase['public']['Enums']['user_status']
  const nulls = <T>(rows: T[], field: keyof T) => rows.filter((row) => row[field] === null)
  const read = <T>({ data, error }: { data: T[] | null; error: Error | null }) => {
    if (error) throw error
    return data ?? []
  }

  test('F2: the NULL an outer join makes after the sets is a value of the grand total row, where a NULL fallback is not', async () => {
    expectType<TypeEqual<Fns['s62_join_after_sets_value']['Returns'][number]['k'], number | null>>(
      true
    )
    const value = read(await postgrest.rpc('s62_join_after_sets_value'))
    expect(value.map((row) => row.k).sort()).toEqual([0, 1, 1, 2])
    // the control: a NULL fallback leaves the grand total row NULL
    expectType<TypeEqual<Fns['s62_join_after_sets_null']['Returns'][number]['k'], number | null>>(
      true
    )
    const none = read(await postgrest.rpc('s62_join_after_sets_null'))
    expect(none).toHaveLength(4)
    expect(nulls(none, 'k')).toHaveLength(1)
  })

  test('F3: a filter that proves the status leaves no grand total row, which is the one that has no identifier', async () => {
    expectType<TypeEqual<Fns['s62_where_status_case']['Returns'][number]['k'], number | null>>(true)
    const byCase = read(await postgrest.rpc('s62_where_status_case'))
    expect(byCase.map((row) => row.k).sort()).toEqual([1, 2])
    expectType<TypeEqual<Fns['s62_where_status_coalesce']['Returns'][number]['k'], number | null>>(
      true
    )
    const byCoalesce = read(await postgrest.rpc('s62_where_status_coalesce'))
    expect(byCoalesce.map((row) => row.k).sort()).toEqual([10170, 10172])
    // the controls: a filter that keeps the grand total, and none
    expectType<TypeEqual<Fns['s62_where_status_null']['Returns'][number]['k'], number | null>>(true)
    const missing = read(await postgrest.rpc('s62_where_status_null'))
    expect(missing).toHaveLength(2)
    expect(nulls(missing, 'k')).toHaveLength(1)
    expectType<TypeEqual<Fns['s62_where_none']['Returns'][number]['k'], number | null>>(true)
    const all = read(await postgrest.rpc('s62_where_none'))
    expect(all).toHaveLength(4)
    expect(nulls(all, 'k')).toHaveLength(1)
  })

  test('F5: a cast function that is called for NULL gives the grand total row a value in a CASE and a COALESCE', async () => {
    expectType<TypeEqual<Fns['s62_case_converted_arm']['Returns'][number]['k'], UserStatus | null>>(
      true
    )
    const byCase = read(await postgrest.rpc('s62_case_converted_arm'))
    expect(byCase.map((row) => row.k).sort()).toEqual(['OFFLINE', 'ONLINE', 'ONLINE'])
    expectType<
      TypeEqual<Fns['s62_coalesce_converted_arm']['Returns'][number]['k'], UserStatus | null>
    >(true)
    const byCoalesce = read(await postgrest.rpc('s62_coalesce_converted_arm'))
    expect(byCoalesce).toEqual([{ k: 'ONLINE' }, { k: 'ONLINE' }, { k: 'ONLINE' }])
    // the controls: arguments of one type convert nothing, and the grand total row is NULL
    expectType<TypeEqual<Fns['s62_case_same_type_arm']['Returns'][number]['k'], UserStatus | null>>(
      true
    )
    const sameCase = read(await postgrest.rpc('s62_case_same_type_arm'))
    expect(sameCase).toHaveLength(3)
    expect(nulls(sameCase, 'k')).toHaveLength(1)
    expectType<
      TypeEqual<Fns['s62_coalesce_same_type_arm']['Returns'][number]['k'], UserStatus | null>
    >(true)
    const sameCoalesce = read(await postgrest.rpc('s62_coalesce_same_type_arm'))
    expect(sameCoalesce).toHaveLength(3)
    expect(nulls(sameCoalesce, 'k')).toHaveLength(1)
  })

  test('F6: the NULL a CASE made below the grouping is NULL in the subtotal row of its group, which has no `c`', async () => {
    expectType<TypeEqual<Fns['s62_case_key_kept']['Returns'][number]['k'], string | null>>(true)
    const kept = read(await postgrest.rpc('s62_case_key_kept'))
    expect(kept).toHaveLength(5)
    expect(nulls(kept, 'k')).toHaveLength(1)
    expectType<TypeEqual<Fns['s62_case_key_kept_star']['Returns'][number]['k'], string | null>>(
      true
    )
    const star = read(await postgrest.rpc('s62_case_key_kept_star'))
    expect(star).toHaveLength(5)
    expect(nulls(star, 'k')).toHaveLength(1)
    // the controls: a stored column of the key has no NULL of the query, and a value next to the NULL group is one in every row
    expectType<TypeEqual<Fns['s62_case_key_stored']['Returns'][number]['k'], string | null>>(true)
    const stored = read(await postgrest.rpc('s62_case_key_stored'))
    expect(stored).toHaveLength(6)
    expect(nulls(stored, 'k')).toHaveLength(0)
    expectType<TypeEqual<Fns['s62_case_key_fallback']['Returns'][number]['k'], string>>(true)
    const fallback = read(await postgrest.rpc('s62_case_key_fallback'))
    expect(fallback).toHaveLength(5)
    expect(nulls(fallback, 'k')).toHaveLength(0)
  })

  test('F7: a named projection of a matched LEFT JOIN over sets proves nothing: the type allows the NULL the rows do not have', async () => {
    // a grouping with sets recovers no join (c24a): the columns every set keeps are no more than possibly NULL
    expectType<TypeEqual<Fns['s62_named_keys_kept']['Returns'][number]['k'], number | null>>(true)
    const keys = read(await postgrest.rpc('s62_named_keys_kept'))
    expect(keys.map((row) => row.k).sort()).toEqual([1, 1, 2, 2])
    expectType<TypeEqual<Fns['s62_named_rollup_kept']['Returns'][number]['k'], number | null>>(true)
    const rollup = read(await postgrest.rpc('s62_named_rollup_kept'))
    expect(rollup.map((row) => row.k).sort()).toEqual([1, 2])
    // the controls: no filter says the join matched, and the match gives no value to the column a set omits
    expectType<TypeEqual<Fns['s62_named_keys_unmatched']['Returns'][number]['k'], number | null>>(
      true
    )
    const unmatched = read(await postgrest.rpc('s62_named_keys_unmatched'))
    expect(unmatched).toHaveLength(6)
    expect(nulls(unmatched, 'k')).toHaveLength(2)
    expectType<TypeEqual<Fns['s62_named_rollup_omitted']['Returns'][number]['k'], number | null>>(
      true
    )
    const omitted = read(await postgrest.rpc('s62_named_rollup_omitted'))
    expect(omitted).toHaveLength(4)
    expect(nulls(omitted, 'k')).toHaveLength(2)
  })
})

describe('what a grouping set makes of a column, read by what the column reads (migration 64)', () => {
  type UserStatus = SupabaseDatabase['public']['Enums']['user_status']
  const read = <T>({ data, error }: { data: T[] | null; error: Error | null }) => {
    if (error) throw error
    return data ?? []
  }
  const nullsOf = <T>(rows: T[]) => rows.filter((row) => (row as { k: unknown }).k === null).length

  test('an output that reads the item a set leaves out is NULL in that set, through a strict operator and a cast too', async () => {
    expectType<TypeEqual<Fns['s64_omitted_item']['Returns'][number]['k'], number | null>>(true)
    expectType<TypeEqual<Fns['s64_omitted_item_operator']['Returns'][number]['k'], number | null>>(
      true
    )
    expectType<TypeEqual<Fns['s64_omitted_item_cast']['Returns'][number]['k'], number | null>>(true)
    for (const rows of [
      read(await postgrest.rpc('s64_omitted_item')),
      read(await postgrest.rpc('s64_omitted_item_operator')),
      read(await postgrest.rpc('s64_omitted_item_cast')),
    ]) {
      expect(rows).toHaveLength(4)
      expect(nullsOf(rows)).toBe(1)
    }
  })

  test('a column that the USING merge coerces is another column than the grouped one, and the subtotal has no value for it', async () => {
    expectType<TypeEqual<Fns['s64_using_mixed_type']['Returns'][number]['k'], number | null>>(true)
    const rows = read(await postgrest.rpc('s64_using_mixed_type'))
    expect(rows).toHaveLength(2)
    expect(nullsOf(rows)).toBe(1)
  })

  test('the NULL of a CASE with no ELSE stays a NULL when a filter removes the sets', async () => {
    expectType<TypeEqual<Fns['s64_case_else_after_filter']['Returns'][number]['k'], number | null>>(
      true
    )
    const rows = read(await postgrest.rpc('s64_case_else_after_filter'))
    expect(rows).toHaveLength(2)
    expect(nullsOf(rows)).toBe(2)
  })

  test('a COALESCE over the items, a filter and a join over the sets are no more than a NULL that may be made', async () => {
    // each function is asserted on its own: a type over the union of the six would accept one that is proven
    expectType<TypeEqual<Fns['s64_coalesce_over_omitted']['Returns'][number]['k'], number | null>>(
      true
    )
    expectType<TypeEqual<Fns['s64_join_over_sets_filter']['Returns'][number]['k'], number | null>>(
      true
    )
    expectType<
      TypeEqual<Fns['s64_named_rollup_set_filter']['Returns'][number]['k'], number | null>
    >(true)
    expectType<TypeEqual<Fns['s64_having_over_sets']['Returns'][number]['k'], number | null>>(true)
    expectType<TypeEqual<Fns['s64_filter_on_grouping']['Returns'][number]['k'], number | null>>(
      true
    )
    expectType<TypeEqual<Fns['s64_except_removes_total']['Returns'][number]['k'], number | null>>(
      true
    )
    expect(nullsOf(read(await postgrest.rpc('s64_coalesce_over_omitted')))).toBe(1)
    for (const rows of [
      read(await postgrest.rpc('s64_join_over_sets_filter')),
      read(await postgrest.rpc('s64_named_rollup_set_filter')),
      read(await postgrest.rpc('s64_having_over_sets')),
      read(await postgrest.rpc('s64_filter_on_grouping')),
      read(await postgrest.rpc('s64_except_removes_total')),
    ])
      expect(nullsOf(rows)).toBe(0)
  })

  test('a typed NULL that a cast function converts is a value in the CASE and the COALESCE', async () => {
    expectType<
      TypeEqual<Fns['s64_coalesce_null_converted']['Returns'][number]['k'], UserStatus | null>
    >(true)
    expectType<
      TypeEqual<Fns['s64_case_null_converted']['Returns'][number]['k'], UserStatus | null>
    >(true)
    expect(nullsOf(read(await postgrest.rpc('s64_coalesce_null_converted')))).toBe(0)
    expect(nullsOf(read(await postgrest.rpc('s64_case_null_converted')))).toBe(0)
  })

  test('the type of a set operation is kept for the next arm, and the cast before a typmod is no other cast', async () => {
    expectType<TypeEqual<Fns['s64_union_three_arms']['Returns'][number]['k'], string[] | null>>(
      true
    )
    const arms = read(await postgrest.rpc('s64_union_three_arms'))
    expect(arms).toHaveLength(3)
    expect(nullsOf(arms)).toBe(1)
    // the item and the output are the same expression however the cast is spelled, but the planner takes an item that
    // differs in a cast for one of unknown identity and proves nothing: the type allows the NULL no row has (an accepted
    // limit). Six rows, each id twice (once per set), no grand total and none NULL
    expectType<TypeEqual<Fns['s64_typmod_identity_double']['Returns'][number]['k'], number | null>>(
      true
    )
    expectType<TypeEqual<Fns['s64_typmod_identity_single']['Returns'][number]['k'], number | null>>(
      true
    )
    for (const rows of [
      read(await postgrest.rpc('s64_typmod_identity_double')),
      read(await postgrest.rpc('s64_typmod_identity_single')),
    ]) {
      expect(rows).toHaveLength(6)
      expect(nullsOf(rows)).toBe(0)
    }
  })
})
