import { Client } from 'pg'
import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'

// A NULL the query makes itself is no declaration's to remove, through a `*` under grouping sets, a CASE with no ELSE
// under a strict operator or NOT; a stored nullable column of a LEFT JOIN's table that a WHERE rejects NULL for proves
// the join matched. The functions are those of migration 31 (`s31_*`), over the tables of migrations 20 and 28; the
// exact types a grouping key is compared by and the NULLs a grouping set makes are those of migration 48 (`s48_*`), and
// what the tracer does with an identity it cannot read, a fact it carries and a domain outside the covered schemas
// those of migration 50 (`s50_*`); the common type of what a grouping item is compared with, an uncertainty one subtree
// has, and the NULLs a CTE carries and a COALESCE composes those of migration 52 (`s52_*`); the names `pg_catalog` owns,
// the one type a CASE, a COALESCE or VALUES settles on, a cast an operator may supply and the conditional NULLs a set
// operation, VALUES and a grouping set carry those of migration 54 (`s54_*`); the family an aggregate has, the result
// types of the operators around an operand conversion, a function's conversion of a stacked cast, the spellings of an
// array type, the sets that omit complementary columns, an INTERSECT of an arm of NULLs, a type named `pg_...` and an
// aggregate over a domain those of migration 57 (`s57_*`); a NULL made after the grouping, a nested COALESCE and a CASE over
// the columns of the sets, the type of a COALESCE and a CASE, the array type of a domain spelled `_name`, an INTERSECT of
// an arm a cast function maps NULL to a value for, and a named column projection of a matched join those of migration 59
// (`s59_*`); what an EXCEPT, a UNION and an INTERSECT say of their columns' NULLs, a cast of an array to its own type, an
// array type the catalog does not tell of, an untyped NULL of an INTERSECT, and two casts that reach a type by other
// paths those of migration 61 (`s61_*`).

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const FUNCTIONS = [
  's31_star_ordinal',
  's31_star_rollup',
  's31_star_kept',
  's31_case_rows',
  's31_bio_matched_rows',
  's35_star_rollup_matched',
  's35_star_kept_matched',
  's35_case_mixed_types',
  's39_count_bigint_literal',
  's39_count_numeric_literal',
  's39_case_mixed_family',
  's39_star_matched_by_omitted',
  's42_count_spelled_bigint',
  's42_count_spelled_numeric',
  's42_grouped_identity_cast',
  's42_grouped_same_spelling',
  's42_grouped_other_arithmetic',
  's42_case_numeric_vs_bigint',
  's42_where_numeric_vs_bigint',
  's44_grouped_integer_spelling',
  's44_grouped_other_integer',
  's44_grouped_meaningful_cast',
  's44_star_rollup_identity_cast',
  's44_star_rollup_meaningful_cast',
  's46_cast_selected_over_item',
  's46_identity_selected_over_item',
  's46_cast_selected_other_item',
  's46_grouped_inner_identity_cast',
  's46_grouped_inner_meaningful_cast',
  's46_star_enum_identity',
  's46_enum_explicit_identity',
  's46_enum_text_of_item',
  's46_star_scale_change',
  's46_explicit_scale_change',
  's48_cte_typmod_kept',
  's48_cte_typmod_repeated',
  's48_bare_target_shadowed',
  's48_bare_target_qualified',
  's48_bare_target_keyword',
  's48_bare_target_builtin_first',
  's48_bare_target_implicit_builtin',
  's48_typmod_repeated',
  's48_typmod_dropped',
  's48_matview_enum_explicit',
  's48_matview_enum_star',
  's48_computed_enum_explicit',
  's48_case_one_branch',
  's48_coalesce_disjoint_sets',
  's48_coalesce_grand_total',
  's48_case_every_branch',
  's48_user_cast_of_item',
  's48_enum_text_of_item',
  's50_dotted_other_domain',
  's50_dotted_own_domain',
  's50_count_rollup_cast',
  's50_count_kept_by_item',
  's50_values_rollup_cast',
  's50_values_kept_by_item',
  's50_unknown_target_identity',
  's50_enum_text_redundant_cast',
  's50_enum_text_case_without_else',
  's50_coalesce_conditional_case',
  's50_coalesce_case_over_omitted',
  's50_private_domain_cast',
  's50_private_domain_text',
  's52_values_domain_literal',
  's52_values_domain_all',
  's52_values_text_rollup',
  's52_values_text_kept',
  's52_values_numeric_rollup',
  's52_values_numeric_kept',
  's52_coalesce_domain_literal',
  's52_coalesce_text_kept',
  's52_string_agg_bytea',
  's52_string_agg_text',
  's52_array_rank_rollup',
  's52_array_rank_item',
  's52_bare_domain_target',
  's52_bare_builtin_target',
  's52_typed_literal_other_item',
  's52_typed_literal_same_item',
  's52_null_column_fallback',
  's52_value_column_fallback',
  's52_coalesce_two_cases',
  's52_coalesce_null_and_case',
  's52_body_domain_cast',
  's52_bare_domain_target_implicit',
  's52_bare_domain_target_catalog_first',
  's52_bare_builtin_target_implicit',
  's52_coalesce_two_joins',
  's52_coalesce_join_and_case',
  's54_owned_name_implicit',
  's54_owned_name_catalog_first',
  's54_owned_name_after_schema',
  's54_coalesce_text_first',
  's54_coalesce_varchar_first',
  's54_values_text_first',
  's54_values_varchar_first',
  's54_case_else_text',
  's54_case_else_varchar',
  's54_operand_cast_implicit',
  's54_operand_cast_other_type',
  's54_casts_other_type',
  's54_casts_same_type',
  's54_coalesce_nested_cases',
  's54_coalesce_one_case',
  's54_union_conditional_cases',
  's54_union_null_arm',
  's54_values_conditional_cases',
  's54_values_null_row',
  's54_grouped_conditional_omitted',
  's54_grouped_conditional_kept',
  's54_grouped_conditional_star',
  's54_grouped_conditional_star_kept',
  's54_string_agg_domain_delimiter',
  's54_string_agg_domain_kept',
  's54_intersect_null_fallback',
  's54_intersect_value_fallback',
  's57_string_agg_user_bytea',
  's57_string_agg_builtin_bytea',
  's57_string_agg_text',
  's57_arith_other_result',
  's57_arith_same_result',
  's57_function_stacked_cast',
  's57_function_other_hop',
  's57_array_two_spellings',
  's57_array_other_type',
  's57_grouped_complementary_third',
  's57_grouped_complementary_third_star',
  's57_grouped_empty_set',
  's57_grouped_disjoint_sets',
  's57_grouped_cast',
  's57_grouped_operator',
  's57_grouped_nested_coalesce',
  's57_grouped_case',
  's57_grouped_union',
  's57_grouped_self_join',
  's57_grouped_left_join_matched',
  's57_grouped_left_join_matched_lone',
  's57_grouped_left_join_matched_count',
  's57_grouped_cast_empty_set',
  's57_intersect_always_null',
  's57_intersect_conditional_arms',
  's57_pg_prefixed_domain',
  's57_pg_prefixed_domain_rollup',
  's57_array_name_of_void',
  's57_array_name_owned',
  's57_array_agg_domain',
  's57_array_agg_domain_base',
  's59_coalesce_case_fallback',
  's59_coalesce_null_fallback',
  's59_flat_coalesce_lone',
  's59_nested_coalesce_lone',
  's59_nested_coalesce_covered',
  's59_case_over_rollup',
  's59_case_over_rollup_covered',
  's59_case_disjoint_sets',
  's59_coalesce_other_result',
  's59_case_other_result',
  's59_coalesce_same_result',
  's59_array_agg_domain_array_name',
  's59_array_agg_other_domain_array',
  's59_intersect_converting_null',
  's59_intersect_text_null',
  's59_union_disjoint_sets',
  's59_lateral_values_disjoint_sets',
  's59_named_projection_matched',
  's59_view_projection_matched',
  's59_named_projection_lone',
  's59_named_projection_unmatched',
  's61_except_converting_marker',
  's61_except_matching_marker',
  's61_except_grand_total',
  's61_except_grand_total_case',
  's61_except_grand_total_remains',
  's61_array_identity_cast',
  's61_array_identity_cast_covered',
  's61_unlisted_array_name',
  's61_intersect_untyped_null',
  's61_intersect_untyped_value',
  's61_function_cast_path_differs',
  's61_function_cast_path_supplied',
]
const SOURCE = FUNCTIONS.map((f) => `supabase.rpc('${f}')`).join('\n')

async function run(overrides: string): Promise<GenerateDeclarationsResult> {
  const p = await createTempProject(acquired, { 'src/app.ts': SOURCE, [OVERRIDES]: overrides })
  try {
    return await generateDeclarations({
      configFileName: p.configFileName,
      options: { ...p.options, defaultSchema: 'public', unplanned: 'error', overrides: OVERRIDES },
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
  } finally {
    p.remove()
  }
}

/** The row of the planned call `key`, as printed */
function plannedRow(text: string, key: string): string {
  const start = text.indexOf(`'${key}': {`)
  expect(start).toBeGreaterThanOrEqual(0)
  return /row: PgrstObject<\{ (.*?) \}>/.exec(
    text.slice(start, text.indexOf('\n    }', start))
  )![1]!
}

const conflicts = (r: GenerateDeclarationsResult): string[] =>
  r.diagnostics
    .filter((d) => d.code === DiagnosticCode.OverridesConflict)
    .map((d) => String(d.messageText))

const declare = (fn: string, fields: Record<string, string>): string =>
  `    'public.${fn}()': { returns: { fields: { ${Object.keys(fields)
    .map((f) => `${f}: { nullable: false }`)
    .join(', ')} } }, reason: 'r' },\n`

/** The `name: type` pairs of a printed planned row */
function fieldsOf(row: string): Record<string, string> {
  return Object.fromEntries(
    row.split('; ').map((field) => {
      const colon = field.indexOf(': ')
      return [field.slice(0, colon), field.slice(colon + 2)]
    })
  )
}

/**
 * Generation succeeded, and each declared field is no longer nullable in the printed planned row of its function: a
 * declaration that is accepted but not applied, or refused under another diagnostic, is not this.
 */
function expectNarrowed(
  plain: GenerateDeclarationsResult,
  kept: GenerateDeclarationsResult,
  narrowed: Record<string, string[]>
): void {
  expect(kept.diagnostics).toEqual([])
  for (const [fn, fields] of Object.entries(narrowed)) {
    const before = fieldsOf(plannedRow(plain.text, `f|public|${fn}|*`))
    const after = fieldsOf(plannedRow(kept.text, `f|public|${fn}|*`))
    for (const field of fields) {
      expect(before[field]).toMatch(/ \| null$/)
      expect(after[field]).toBe(before[field]!.replace(/ \| null$/, ''))
    }
  }
}

describe('the rows of a function whose query makes a NULL the tracer used to lose', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)

  it('F4: an ordinal counts the columns of a `*` before it, and a column of `*` a set leaves out is NULL', () => {
    expect(rowOf('s31_star_ordinal')).toBe(
      'id: number; bio: string | null; marker: number | null; n: number'
    )
    expect(rowOf('s31_star_rollup')).toBe('id: number | null; bio: string | null; n: number')
    // the control: `id` is in every grouping set
    expect(rowOf('s31_star_kept')).toBe('id: number; bio: string | null; n: number')
  })

  it('F5: a CASE with no ELSE keeps its NULL through || and NOT, an ELSE does not add one', () => {
    expect(rowOf('s31_case_rows')).toBe(
      'id: number; label: string | null; flag: boolean | null; kept: string; secret_label: string | null'
    )
  })

  it('F12: a WHERE on a stored nullable column of the joined table says the join matched', () => {
    expect(rowOf('s31_bio_matched_rows')).toBe('id: number; bio: string')
  })
})

describe('the NULLs of a grouping subtotal and of a CASE of two numeric types (c12a: F2, F6)', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)

  it('F2: a WHERE that says the join matched leaves the NULL a grouping set makes of a column of `*`', () => {
    expect(rowOf('s35_star_rollup_matched')).toBe('id: number | null; bio: string')
    // the control: the column every set keeps is proven by the same kind of WHERE
    expect(rowOf('s35_star_kept_matched')).toBe('id: number; bio: string | null')
  })

  it('F6: a CASE with no ELSE keeps its NULL through a strict operator when its branches differ in type', () => {
    expect(rowOf('s35_case_mixed_types')).toBe('v: number | null; kept: number')
  })

  it('refuses the declarations that remove them', async () => {
    const refused = await run(`export type Overrides = {
  functions: {
${declare('s35_star_rollup_matched', { id: '' })}${declare('s35_case_mixed_types', { v: '' })}  }
}
`)
    // `id` is the omitted item, and the wrapper filter reads `bio` of the same grouping: no NULL of that
    // grouping is refused once a predicate reads it (c24a accepted limit), the CASE keeps its own NULL
    const messages = conflicts(refused)
    expect(messages).toHaveLength(1)
    expect(
      messages.filter((m) => m.includes("'v'") && /CASE without an ELSE/.test(m))
    ).toHaveLength(1)
  }, 360_000)
})

describe('a declaration over these NULLs', () => {
  it('is refused where the query makes the NULL, and accepted where the data does', async () => {
    const refused = await run(`export type Overrides = {
  functions: {
${declare('s31_star_ordinal', { marker: '' })}${declare('s31_star_rollup', { id: '' })}${declare('s31_case_rows', { label: '', flag: '' })}  }
}
`)
    const messages = conflicts(refused)
    expect(messages).toHaveLength(4)
    for (const [field, why] of [
      ['marker', /grouping column under GROUPING SETS, ROLLUP or CUBE/],
      ['id', /grouping column under GROUPING SETS, ROLLUP or CUBE/],
      ['label', /CASE without an ELSE/],
      ['flag', /CASE without an ELSE/],
    ] as const) {
      expect(messages.filter((m) => m.includes(`'${field}'`) && why.test(m))).toHaveLength(1)
    }

    // the NULL of `secret_label` is the stored column's: declarable. The matched join leaves `id` proven, redundantly
    const kept = await run(`export type Overrides = {
  functions: {
${declare('s31_case_rows', { secret_label: '' })}${declare('s31_bio_matched_rows', { id: '' })}  }
}
`)
    expect(kept.diagnostics).toEqual([])
    expect(kept.warnings).toEqual([
      expect.stringMatching(/'id' says what the generator already proves/),
    ])
    expect(plannedRow(kept.text, 'f|public|s31_case_rows|*')).toContain('secret_label: string')
    expect(plannedRow(kept.text, 'f|public|s31_case_rows|*')).not.toContain(
      'secret_label: string | null'
    )
  }, 360_000)
})

describe('literal types, mixed numeric arithmetic and grouped matches (c13a: F1, F3, F5)', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)

  it('F1: an integer literal past int4 is a bigint, which personal.count(bigint) takes in place of the builtin', () => {
    expect(rowOf('s39_count_bigint_literal')).toBe(
      'bare: number | null; via_case: number | null; negative: number | null'
    )
    // the controls: past bigint, with a fraction or with an exponent the literal is numeric and no overload takes it
    expect(rowOf('s39_count_numeric_literal')).toBe(
      'huge: number; fraction: number; exponent: number'
    )
  })

  it('F3: a CASE with no ELSE keeps its NULL through arithmetic between two numeric types', () => {
    // the controls: an ELSE leaves none, and a mixed pair of non-null operands is proven
    expect(rowOf('s39_case_mixed_family')).toBe(
      'v: number | null; kept: number; plain: number; floats: number | null'
    )
  })

  it('F3: a declaration that removes it is refused', async () => {
    const refused = await run(`export type Overrides = {
  functions: {
${declare('s39_case_mixed_family', { v: '', floats: '' })}  }
}
`)
    const messages = conflicts(refused)
    expect(messages).toHaveLength(2)
    for (const field of ['v', 'floats']) {
      expect(
        messages.filter((m) => m.includes(`'${field}'`) && /CASE without an ELSE/.test(m))
      ).toHaveLength(1)
    }
  }, 360_000)

  it('F5: a filter over a grouped output recovers nothing of the join, and every column stays nullable (c24a)', async () => {
    // a grouping with sets has no join recovery: the filter reads the grouping, so no column of it is proven
    expect(rowOf('s39_star_matched_by_omitted')).toBe('id: number | null; bio: string')
    expect(rowOf('s35_star_rollup_matched')).toBe('id: number | null; bio: string')
    expect(rowOf('s35_star_kept_matched')).toBe('id: number; bio: string | null')
    // a declaration the omitted item makes false is an accepted miss, not a refusal
    const kept = await run(`export type Overrides = {
  functions: {
${declare('s35_star_rollup_matched', { id: '' })}  }
}
`)
    expect(conflicts(kept)).toEqual([])
  }, 360_000)
})

describe('integer spellings, grouped identity casts and numeric comparisons (c14a: F1, F2, F3)', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)

  it('F1: an integer past int4 is a bigint however it is spelled, and personal.count(bigint) takes it', () => {
    expect(rowOf('s42_count_spelled_bigint')).toBe(
      'separated: number | null; hex: number | null; octal: number | null; bin: number | null; ' +
        'negative: number | null; sum_separated: number | null; sum_hex: number | null'
    )
    // the controls: past bigint and with a fraction or an exponent the literal is numeric, which no overload takes
    expect(rowOf('s42_count_spelled_numeric')).toBe(
      'separated: number; hex: number; fraction: number; exponent: number; sum_fraction: number'
    )
  })

  it('F2: a product that is a grouping item behind an identity cast is NULL in the subtotal rows', () => {
    expect(rowOf('s42_grouped_identity_cast')).toBe('id: number; amount: number | null')
    // the controls: the same spelling is the item too, another product is not
    expect(rowOf('s42_grouped_same_spelling')).toBe('id: number; amount: number | null')
    expect(rowOf('s42_grouped_other_arithmetic')).toBe('id: number; amount: number')
  })

  it('F3: a numeric CASE compared with a bigint literal keeps its NULL, and a WHERE on it removes it', () => {
    // the control: a comparison of two non-null numeric values is proven
    expect(rowOf('s42_case_numeric_vs_bigint')).toBe('ok: boolean | null; plain: boolean')
    expect(rowOf('s42_where_numeric_vs_bigint')).toBe('x: number')
  })

  it('F3: a declaration that removes the NULL of the CASE is refused', async () => {
    const refused = await run(`export type Overrides = {
  functions: {
${declare('s42_case_numeric_vs_bigint', { ok: '' })}  }
}
`)
    const messages = conflicts(refused)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatch(/CASE without an ELSE/)
  }, 360_000)

  it('F3: the declaration a WHERE on the comparison makes true is not refused', async () => {
    const kept = await run(`export type Overrides = {
  functions: {
${declare('s42_where_numeric_vs_bigint', { x: '' })}  }
}
`)
    expect(conflicts(kept)).toEqual([])
  }, 360_000)
})

describe('grouping items however they are written, and casts that make another expression (c15a: F2, F3, F5)', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)

  it('F2: an integer constant is its value, so another spelling of it is the same grouping item', () => {
    expect(rowOf('s44_grouped_integer_spelling')).toBe('id: number; ok: boolean | null')
    // the control: another integer is another expression
    expect(rowOf('s44_grouped_other_integer')).toBe('id: number; ok: boolean')
  })

  it('F3: a cast that changes the type may match the item, and proves nothing', () => {
    expect(rowOf('s44_grouped_meaningful_cast')).toBe('id: number; amount: number | null')
  })

  it('F5: a column of `*` behind an identity cast of the item is NULL in the subtotal row', () => {
    expect(rowOf('s44_star_rollup_identity_cast')).toBe(
      'id: number | null; bio: string | null; n: number'
    )
  })

  it('refuses the declarations that remove a NULL the query makes', async () => {
    const refused = await run(`export type Overrides = {
  functions: {
${declare('s44_grouped_integer_spelling', { ok: '' })}${declare('s42_grouped_identity_cast', { amount: '' })}${declare('s44_star_rollup_identity_cast', { id: '' })}  }
}
`)
    const messages = conflicts(refused)
    expect(messages).toHaveLength(3)
    for (const field of ['ok', 'amount', 'id']) {
      expect(
        messages.filter(
          (m) => m.includes(`'${field}'`) && /grouping column under GROUPING SETS/.test(m)
        )
      ).toHaveLength(1)
    }
  }, 360_000)

  it('keeps the declarations of NULLs the query does not make', async () => {
    const kept = await run(`export type Overrides = {
  functions: {
${declare('s44_grouped_other_integer', { ok: '' })}${declare('s44_grouped_meaningful_cast', { amount: '' })}${declare('s44_star_rollup_meaningful_cast', { name: '' })}  }
}
`)
    expectNarrowed(plain, kept, {
      s44_grouped_meaningful_cast: ['amount'],
      s44_star_rollup_meaningful_cast: ['name'],
    })
  }, 360_000)
})

describe('one typed key for the grouping items and the selected expressions (c16a: F3, F4, F5, F6)', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)

  it('F3: a cast, or an identity cast, on the selected side of an omitted item is NULL in the subtotal row', () => {
    expect(rowOf('s46_cast_selected_over_item')).toBe('label: string | null; n: number')
    expect(rowOf('s46_identity_selected_over_item')).toBe('id: number | null; n: number')
    // the control: `a.id::varchar` is not the item `a.id::text`, so it only may be it
    expect(rowOf('s46_cast_selected_other_item')).toBe(
      'id: number; label: string | null; n: number'
    )
  })

  it('F4: an identity cast inside a grouping expression is dropped, a converting one is not', () => {
    expect(rowOf('s46_grouped_inner_identity_cast')).toBe('id: number; amount: number | null')
    expect(rowOf('s46_grouped_inner_meaningful_cast')).toBe('id: number; amount: number | null')
  })

  it('F5: the cast of a column to its own schema-qualified type is an identity, behind a star or not', () => {
    const enumRow = "status: SupabaseDatabase['public']['Enums']['user_status'] | null; n: number"
    expect(rowOf('s46_star_enum_identity')).toBe(enumRow)
    expect(rowOf('s46_enum_explicit_identity')).toBe(enumRow)
    expect(rowOf('s46_enum_text_of_item')).toBe('status: string | null; n: number')
  })

  it('F6: a cast that changes the type modifier is no identity, and only may be the item', () => {
    // `id` is in every set; the other columns are not proven to be, and `price` is the one the item may be
    expect(rowOf('s46_star_scale_change')).toBe(
      'id: number; name: string | null; description: string | null; price: number | null; n: number'
    )
    expect(rowOf('s46_explicit_scale_change')).toBe('id: number; price: number | null; n: number')
  })

  it('refuses the declarations that remove a NULL the query makes', async () => {
    const refused = await run(`export type Overrides = {
  functions: {
${declare('s46_cast_selected_over_item', { label: '' })}${declare('s46_identity_selected_over_item', { id: '' })}${declare('s46_grouped_inner_identity_cast', { amount: '' })}${declare('s46_star_enum_identity', { status: '' })}${declare('s46_enum_explicit_identity', { status: '' })}${declare('s46_enum_text_of_item', { status: '' })}  }
}
`)
    const messages = conflicts(refused)
    expect(messages).toHaveLength(6)
    for (const message of messages) expect(message).toMatch(/grouping column under GROUPING SETS/)
    for (const fn of [
      's46_cast_selected_over_item',
      's46_identity_selected_over_item',
      's46_grouped_inner_identity_cast',
      's46_star_enum_identity',
      's46_enum_explicit_identity',
      's46_enum_text_of_item',
    ])
      expect(messages.filter((m) => m.includes(fn))).toHaveLength(1)
  }, 360_000)

  it('keeps the declarations of NULLs the query does not make', async () => {
    const kept = await run(`export type Overrides = {
  functions: {
${declare('s46_cast_selected_other_item', { label: '' })}${declare('s46_grouped_inner_meaningful_cast', { amount: '' })}${declare('s46_star_scale_change', { price: '' })}${declare('s46_explicit_scale_change', { price: '' })}  }
}
`)
    expectNarrowed(plain, kept, {
      s46_cast_selected_other_item: ['label'],
      s46_grouped_inner_meaningful_cast: ['amount'],
      s46_star_scale_change: ['price'],
      s46_explicit_scale_change: ['price'],
    })
  }, 360_000)
})

describe('exact types for the grouping keys, and the NULLs a grouping set makes per set (c17a: F2-F7)', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)
  const status = "SupabaseDatabase['public']['Enums']['user_status']"

  it('F2: a CTE column keeps its type modifier, so a bare cast of it is another grouping item', () => {
    expect(rowOf('s48_cte_typmod_kept')).toBe('x: number | null; n: number')
    // the control: the cast repeats the modifier, and the column is in every set
    expect(rowOf('s48_cte_typmod_repeated')).toBe('x: number; n: number')
  })

  it('F3: a bare type name that a schema before pg_catalog defines is no identity cast', () => {
    expect(rowOf('s48_bare_target_shadowed')).toBe('id: number | null; n: number')
    // the controls: a qualified name, a keyword type, and a path that lists pg_catalog first or not at all
    for (const fn of [
      's48_bare_target_qualified',
      's48_bare_target_keyword',
      's48_bare_target_builtin_first',
      's48_bare_target_implicit_builtin',
    ])
      expect(rowOf(fn)).toBe('id: number; n: number')
  })

  it('F4: a cast that repeats the modifier of the column is an identity, another one is not', () => {
    expect(rowOf('s48_typmod_repeated')).toBe('price: number | null; n: number')
    expect(rowOf('s48_typmod_dropped')).toBe('id: number; price: number | null; n: number')
  })

  it('F5: the declared type of a column the tracer does not follow is still the catalog type', () => {
    for (const fn of [
      's48_matview_enum_explicit',
      's48_matview_enum_star',
      's48_computed_enum_explicit',
    ])
      expect(rowOf(fn)).toBe(`status: ${status} | null; n: number`)
  })

  it('F6 and F7: a conditional expression or a cast function is NULL only where the data says', () => {
    for (const fn of [
      's48_case_one_branch',
      's48_coalesce_disjoint_sets',
      's48_coalesce_grand_total',
      's48_case_every_branch',
    ])
      expect(rowOf(fn)).toBe('k: number | null; n: number')
    expect(rowOf('s48_user_cast_of_item')).toBe('online: boolean | null; n: number')
    expect(rowOf('s48_enum_text_of_item')).toBe('label: string | null; n: number')
  })

  it('refuses the declarations that remove a NULL the query makes', async () => {
    const refused = await run(`export type Overrides = {
  functions: {
${declare('s48_cte_typmod_kept', { x: '' })}${declare('s48_bare_target_shadowed', { id: '' })}${declare('s48_typmod_repeated', { price: '' })}${declare('s48_matview_enum_explicit', { status: '' })}${declare('s48_matview_enum_star', { status: '' })}${declare('s48_computed_enum_explicit', { status: '' })}${declare('s48_enum_text_of_item', { label: '' })}  }
}
`)
    const messages = conflicts(refused)
    expect(messages).toHaveLength(7)
    for (const message of messages) expect(message).toMatch(/grouping column under GROUPING SETS/)
    for (const fn of [
      's48_cte_typmod_kept',
      's48_bare_target_shadowed',
      's48_typmod_repeated',
      's48_matview_enum_explicit',
      's48_matview_enum_star',
      's48_computed_enum_explicit',
      's48_enum_text_of_item',
    ])
      expect(messages.filter((m) => m.includes(fn))).toHaveLength(1)
  }, 360_000)

  it('keeps the declarations of NULLs the query does not make', async () => {
    const kept = await run(`export type Overrides = {
  functions: {
${declare('s48_typmod_dropped', { price: '' })}${declare('s48_case_one_branch', { k: '' })}${declare('s48_coalesce_disjoint_sets', { k: '' })}${declare('s48_user_cast_of_item', { online: '' })}${declare('s48_coalesce_grand_total', { k: '' })}${declare('s48_case_every_branch', { k: '' })}  }
}
`)
    // a COALESCE or CASE over grouped columns is no refusal in a grouping with sets (c24a accepted limit)
    expectNarrowed(plain, kept, {
      s48_typmod_dropped: ['price'],
      s48_case_one_branch: ['k'],
      s48_coalesce_disjoint_sets: ['k'],
      s48_user_cast_of_item: ['online'],
      s48_coalesce_grand_total: ['k'],
      s48_case_every_branch: ['k'],
    })
  }, 360_000)
})

describe('an identity the tracer cannot read, the facts it carries, and the domains it can read (c18a: F2-F7)', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)

  it('F2: two types whose names join to one spelling are two types', () => {
    expect(rowOf('s50_dotted_other_domain')).toBe('x: string | null; n: number')
    // the control: the cast to its own type is the identity
    expect(rowOf('s50_dotted_own_domain')).toBe('x: string; n: number')
  })

  it('F3: count() and the rows of a VALUES column are bigint, so the cast to it is the identity', () => {
    expect(rowOf('s50_count_rollup_cast')).toBe('x: number | null; n: number')
    expect(rowOf('s50_values_rollup_cast')).toBe('x: number | null; n: number')
    // the controls: the item is the column in every set, whichever way the sets are written
    expect(rowOf('s50_count_kept_by_item')).toBe('x: number; n: number')
    expect(rowOf('s50_values_kept_by_item')).toBe('x: number; n: number')
  })

  it('F4: a target the catalog cannot resolve proves nothing, and no NULL', () => {
    expect(rowOf('s50_unknown_target_identity')).toBe('id: number | null; n: number')
  })

  it('F5: an enum keeps its type behind a redundant cast and a CASE with no ELSE', () => {
    expect(rowOf('s50_enum_text_redundant_cast')).toBe('label: string | null; n: number')
    expect(rowOf('s50_enum_text_case_without_else')).toBe('label: string | null; n: number')
  })

  it('F6 and F7: a conditional NULL, and a private domain over an enum with a cast function', () => {
    expect(rowOf('s50_coalesce_conditional_case')).toBe('k: number | null; n: number')
    expect(rowOf('s50_coalesce_case_over_omitted')).toBe('k: number | null; n: number')
    expect(rowOf('s50_private_domain_cast')).toBe('online: boolean | null; n: number')
    expect(rowOf('s50_private_domain_text')).toBe('label: string | null; n: number')
  })

  it('refuses the declarations that remove a NULL the query makes', async () => {
    const refused = await run(`export type Overrides = {
  functions: {
${declare('s50_dotted_other_domain', { x: '' })}${declare('s50_count_rollup_cast', { x: '' })}${declare('s50_values_rollup_cast', { x: '' })}${declare('s50_enum_text_redundant_cast', { label: '' })}${declare('s50_enum_text_case_without_else', { label: '' })}${declare('s50_private_domain_text', { label: '' })}${declare('s48_bare_target_shadowed', { id: '' })}  }
}
`)
    const messages = conflicts(refused)
    expect(messages).toHaveLength(7)
    for (const fn of [
      's50_dotted_other_domain',
      's50_count_rollup_cast',
      's50_values_rollup_cast',
      's50_enum_text_redundant_cast',
      's50_enum_text_case_without_else',
      's50_private_domain_text',
      // the control of F4: `cast_c.int4` is a domain the catalog knows, so the item certainly is another expression
      's48_bare_target_shadowed',
    ])
      expect(messages.filter((m) => m.includes(fn))).toHaveLength(1)
  }, 360_000)

  it('keeps the declarations of NULLs the query does not make, or does not make for certain', async () => {
    const kept = await run(`export type Overrides = {
  functions: {
${declare('s50_unknown_target_identity', { id: '' })}${declare('s50_coalesce_conditional_case', { k: '' })}${declare('s50_private_domain_cast', { online: '' })}${declare('s50_coalesce_case_over_omitted', { k: '' })}  }
}
`)
    expectNarrowed(plain, kept, {
      s50_unknown_target_identity: ['id'],
      s50_coalesce_conditional_case: ['k'],
      s50_private_domain_cast: ['online'],
      // a COALESCE over an omitted item is no refusal in a grouping with sets (c24a accepted limit)
      s50_coalesce_case_over_omitted: ['k'],
    })
  }, 360_000)
})

describe('the exact common type of what a grouping item is compared with, an uncertainty in one subtree, and the NULLs a CTE carries and a COALESCE composes (c19a: F1-F11)', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)

  it('F1 and F9: the rows of VALUES and the arguments of COALESCE are of their common type', () => {
    // a domain that meets a literal is text, so its cast is another expression and the grand total row has no value
    expect(rowOf('s52_values_domain_literal')).toBe('present: boolean | null; n: number')
    expect(rowOf('s52_coalesce_domain_literal')).toBe('label: string | null; n: number')
    // rows that have no type are text, two numeric types are the wider one: the cast to it is the identity
    expect(rowOf('s52_values_text_rollup')).toBe('label: string | null; n: number')
    expect(rowOf('s52_values_numeric_rollup')).toBe('k: number | null; n: number')
    // the controls: the item is the column in every set, or every row is the domain
    expect(rowOf('s52_values_domain_all')).toBe('present: boolean; n: number')
    expect(rowOf('s52_coalesce_text_kept')).toBe('label: string; n: number')
    expect(rowOf('s52_values_text_kept')).toBe('label: string; n: number')
    expect(rowOf('s52_values_numeric_kept')).toBe('k: number; n: number')
  })

  it('F2: an aggregate has the result type that all its arguments give it', () => {
    expect(rowOf('s52_string_agg_bytea')).toBe('label: string | null; n: number')
    expect(rowOf('s52_string_agg_text')).toBe('label: string; n: number')
  })

  it('F11: an array type has no written rank', () => {
    expect(rowOf('s52_array_rank_rollup')).toBe('missing: boolean | null; n: number')
    expect(rowOf('s52_array_rank_item')).toBe('missing: boolean; n: number')
  })

  it('F7 and F8: a bare type name along the search path, and an uncertainty that a difference elsewhere outweighs', () => {
    expect(rowOf('s52_bare_domain_target')).toBe('id: number | null; n: number')
    expect(rowOf('s52_bare_builtin_target')).toBe('id: number; n: number')
    // where the path does not name pg_catalog it is searched first, and no type of it has the name of the domain
    expect(rowOf('s52_bare_domain_target_implicit')).toBe('id: number | null; n: number')
    expect(rowOf('s52_bare_domain_target_catalog_first')).toBe('id: number | null; n: number')
    expect(rowOf('s52_bare_builtin_target_implicit')).toBe('id: number; n: number')
    expect(rowOf('s52_typed_literal_other_item')).toBe('k: number | null; n: number')
    expect(rowOf('s52_typed_literal_same_item')).toBe('k: number; n: number')
  })

  it('F10, F5 and F6: a NULL a CTE carries, a COALESCE of conditional NULLs, a domain no list has', () => {
    expect(rowOf('s52_null_column_fallback')).toBe('k: number | null; n: number')
    expect(rowOf('s52_value_column_fallback')).toBe('k: number | null; n: number')
    expect(rowOf('s52_coalesce_two_cases')).toBe('label: string | null; n: number')
    expect(rowOf('s52_coalesce_null_and_case')).toBe('label: string | null; n: number')
    expect(rowOf('s52_body_domain_cast')).toBe('online: boolean | null; n: number')
  })

  it('F5: the NULLs of two outer joins are no condition NULLs, the CASE of a join is', () => {
    expect(rowOf('s52_coalesce_two_joins')).toBe('label: string | null')
    expect(rowOf('s52_coalesce_join_and_case')).toBe('label: string | null')
  })

  it('refuses the declarations that remove a NULL the query makes', async () => {
    const refused = await run(`export type Overrides = {
  functions: {
${declare('s52_values_domain_literal', { present: '' })}${declare('s52_values_text_rollup', { label: '' })}${declare('s52_values_numeric_rollup', { k: '' })}${declare('s52_coalesce_domain_literal', { label: '' })}${declare('s52_string_agg_bytea', { label: '' })}${declare('s52_array_rank_rollup', { missing: '' })}${declare('s52_bare_domain_target', { id: '' })}${declare('s52_typed_literal_other_item', { k: '' })}${declare('s52_coalesce_null_and_case', { label: '' })}${declare('s52_bare_domain_target_implicit', { id: '' })}${declare('s52_bare_domain_target_catalog_first', { id: '' })}${declare('s52_coalesce_two_joins', { label: '' })}  }
}
`)
    const messages = conflicts(refused)
    expect(messages).toHaveLength(12)
    for (const fn of [
      's52_values_domain_literal',
      's52_values_text_rollup',
      's52_values_numeric_rollup',
      's52_coalesce_domain_literal',
      's52_string_agg_bytea',
      's52_array_rank_rollup',
      's52_bare_domain_target',
      's52_typed_literal_other_item',
      's52_coalesce_null_and_case',
      's52_bare_domain_target_implicit',
      's52_bare_domain_target_catalog_first',
      's52_coalesce_two_joins',
    ])
      expect(messages.filter((m) => m.includes(`'public.${fn}()'`))).toHaveLength(1)
  }, 360_000)

  it('keeps the declarations of NULLs the query does not make', async () => {
    // the control of F10 (a value in every row), F5 (the second CASE has a value where the first has none, and the CASE
    // of a join has one where the join missed) and F6 (the domain is no listed type: the cast function of the enum may be
    // called for the NULL of the grand total row). `s52_null_column_fallback` is the one accepted limit: its COALESCE over
    // the items of the sets has the NULL of a set, and no refusal (c24a)
    const kept = await run(`export type Overrides = {
  functions: {
${declare('s52_value_column_fallback', { k: '' })}${declare('s52_coalesce_two_cases', { label: '' })}${declare('s52_body_domain_cast', { online: '' })}${declare('s52_coalesce_join_and_case', { label: '' })}${declare('s52_null_column_fallback', { k: '' })}  }
}
`)
    expectNarrowed(plain, kept, {
      s52_null_column_fallback: ['k'],
      s52_value_column_fallback: ['k'],
      s52_coalesce_two_cases: ['label'],
      s52_body_domain_cast: ['online'],
      s52_coalesce_join_and_case: ['label'],
    })
  }, 360_000)
})

describe('the names pg_catalog owns, the one type of a column, and the facts a NULL carries across a boundary (c20a: F1, F2, F6-F12)', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)

  it('F1: a bare name pg_catalog owns is its type, unless the path lists the schema of a type of that name first', () => {
    // `xid8` is no type the tracer reads, and the domain of `public` is not it: the cast is no identity of `x`
    expect(rowOf('s54_owned_name_implicit')).toBe('missing: boolean | null; n: number')
    expect(rowOf('s54_owned_name_catalog_first')).toBe('missing: boolean | null; n: number')
    // the control: `public` is before `pg_catalog`, so the name is the domain and the cast the identity
    expect(rowOf('s54_owned_name_after_schema')).toBe('missing: boolean; n: number')
  })

  it('F2 and F11: the first of text, varchar and bpchar is the type of a COALESCE, a VALUES column and a CASE (ELSE first)', () => {
    expect(rowOf('s54_coalesce_text_first')).toBe('missing: boolean | null; n: number')
    expect(rowOf('s54_values_text_first')).toBe('missing: boolean | null; n: number')
    expect(rowOf('s54_case_else_text')).toBe('missing: boolean | null; n: number')
    // the controls: varchar is the first input, so the cast to varchar is the identity
    expect(rowOf('s54_coalesce_varchar_first')).toBe('missing: boolean; n: number')
    expect(rowOf('s54_values_varchar_first')).toBe('missing: boolean; n: number')
    expect(rowOf('s54_case_else_varchar')).toBe('missing: boolean; n: number')
  })

  it('F6, F7, F10 and F12: the rows of grouping items that differ or not, an aggregate over a domain, an INTERSECT', () => {
    expect(rowOf('s54_operand_cast_implicit')).toBe('k: number | null; n: number')
    expect(rowOf('s54_operand_cast_other_type')).toBe('k: number | null; n: number')
    expect(rowOf('s54_casts_other_type')).toBe('k: number | null; n: number')
    expect(rowOf('s54_casts_same_type')).toBe('k: number | null; n: number')
    expect(rowOf('s54_string_agg_domain_delimiter')).toBe('x: string | null; n: number')
    expect(rowOf('s54_string_agg_domain_kept')).toBe('label: string; n: number')
    expect(rowOf('s54_intersect_null_fallback')).toBe('k: number | null; n: number')
    expect(rowOf('s54_intersect_value_fallback')).toBe('k: number | null; n: number')
  })

  it('F8 and F9: the rows of the COALESCE of CASE NULLs through a COALESCE, a UNION, VALUES and a grouping set', () => {
    for (const fn of [
      's54_coalesce_nested_cases',
      's54_coalesce_one_case',
      's54_union_conditional_cases',
      's54_union_null_arm',
      's54_values_conditional_cases',
      's54_values_null_row',
      's54_grouped_conditional_omitted',
      's54_grouped_conditional_kept',
      's54_grouped_conditional_star',
      's54_grouped_conditional_star_kept',
    ])
      expect(rowOf(fn)).toBe('label: string | null')
  })

  it('refuses the declarations that remove a NULL the query makes', async () => {
    const refused = [
      ['s54_coalesce_text_first', { missing: '' }],
      ['s54_values_text_first', { missing: '' }],
      ['s54_case_else_text', { missing: '' }],
      ['s54_operand_cast_other_type', { k: '' }],
      ['s54_casts_other_type', { k: '' }],
      ['s54_coalesce_one_case', { label: '' }],
      ['s54_union_null_arm', { label: '' }],
      ['s54_values_null_row', { label: '' }],
      ['s54_string_agg_domain_delimiter', { x: '' }],
    ] as const
    const result = await run(`export type Overrides = {
  functions: {
${refused.map(([fn, fields]) => declare(fn, fields)).join('')}  }
}
`)
    const messages = conflicts(result)
    expect(messages).toHaveLength(refused.length)
    for (const [fn] of refused)
      expect(messages.filter((m) => m.includes(`'public.${fn}()'`))).toHaveLength(1)
  }, 360_000)

  it('keeps the declarations of NULLs the query does not make, or does not make for certain', async () => {
    // an unread type (F1, F6) proves no difference, and the CASE NULLs of two columns have a value in every row
    const kept = [
      ['s54_owned_name_implicit', { missing: '' }],
      ['s54_owned_name_catalog_first', { missing: '' }],
      ['s54_operand_cast_implicit', { k: '' }],
      ['s54_casts_same_type', { k: '' }],
      ['s54_coalesce_nested_cases', { label: '' }],
      ['s54_union_conditional_cases', { label: '' }],
      ['s54_values_conditional_cases', { label: '' }],
      ['s54_grouped_conditional_kept', { label: '' }],
      ['s54_grouped_conditional_star_kept', { label: '' }],
      ['s54_intersect_value_fallback', { k: '' }],
      // the COALESCE of the items of a grouping with sets has the NULL of a set and no refusal (c24a accepted limit)
      ['s54_grouped_conditional_omitted', { label: '' }],
      ['s54_grouped_conditional_star', { label: '' }],
      ['s54_intersect_null_fallback', { k: '' }],
    ] as const
    const result = await run(`export type Overrides = {
  functions: {
${kept.map(([fn, fields]) => declare(fn, fields)).join('')}  }
}
`)
    expectNarrowed(
      plain,
      result,
      Object.fromEntries(kept.map(([fn, fields]) => [fn, Object.keys(fields)]))
    )
  }, 360_000)
})

describe('what makes grouping expressions differ is their PostgreSQL types, and the NULLs of a set are carried per set (c21a: F1, F3-F8, F11)', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)

  it('F1: a type of an application named like a built-in one is no member of its aggregate family', () => {
    // `public.bytea` is an enum: `string_agg` over it is the text overload, and the cast of `x` to bytea converts it
    expect(rowOf('s57_string_agg_user_bytea')).toBe('missing: boolean | null; n: number')
    // the controls: the built-in bytea and text ones, whose casts are the identity
    expect(rowOf('s57_string_agg_builtin_bytea')).toBe('missing: boolean; n: number')
    expect(rowOf('s57_string_agg_text')).toBe('missing: boolean; n: number')
  })

  it('F8: a type named `pg_...` or like an array name pg_catalog lacks is the type of its own schema', () => {
    expect(rowOf('s57_pg_prefixed_domain')).toBe('missing: boolean; n: number')
    expect(rowOf('s57_pg_prefixed_domain_rollup')).toBe('missing: boolean | null; n: number')
    expect(rowOf('s57_array_name_of_void')).toBe('missing: boolean; n: number')
    // the control: `_int8` is the array type of pg_catalog
    expect(rowOf('s57_array_name_owned')).toBe('missing: boolean; n: number')
  })

  it("F6: a LEFT JOIN that a filter proves matched takes the join's NULL, and leaves the NULL of the sets", () => {
    // the sets' `a` is NULL in the rows of the set that omits it, matched or not
    expect(rowOf('s57_grouped_left_join_matched_lone')).toBe('label: string | null')
    // the control: `count(*)` is in every set, and the filter proves the join matched
    expect(rowOf('s57_grouped_left_join_matched_count')).toBe('total: number')
  })

  it('F11: array_agg over a domain is the array of the domain', () => {
    expect(rowOf('s57_array_agg_domain')).toBe('missing: boolean; n: number')
    expect(rowOf('s57_array_agg_domain_base')).toBe('missing: boolean | null; n: number')
  })

  // the functions whose rows have a NULL in the field, and those whose rows have none
  const refused = [
    ['s57_arith_other_result', { k: '' }],
    // the conversion of `sin(id::numeric)` is the function's own, the one through `float4` is not (c22a: F2)
    ['s57_function_other_hop', { k: '' }],
    ['s57_array_other_type', { k: '' }],
    // the NULL of the sets stays through a LEFT JOIN that matched, which takes the join's own NULL alone
    ['s57_grouped_left_join_matched_lone', { label: '' }],
    ['s57_intersect_always_null', { label: '' }],
    ['s57_pg_prefixed_domain_rollup', { missing: '' }],
    ['s57_array_agg_domain_base', { missing: '' }],
  ] as const
  // the COALESCE of the items of the sets has the NULL of a set, which no refusal says (c24a accepted limit)
  const limits = [
    ['s57_grouped_empty_set', { label: '' }],
    ['s57_grouped_disjoint_sets', { label: '' }],
    ['s57_grouped_cast_empty_set', { label: '' }],
  ] as const
  // every set has the value (a function supplies a conversion, a spelling of one array type, a label in every set)
  const kept = [
    ['s57_arith_same_result', { k: '' }],
    ['s57_function_stacked_cast', { k: '' }],
    ['s57_array_two_spellings', { k: '' }],
    ['s57_grouped_complementary_third', { label: '' }],
    ['s57_grouped_complementary_third_star', { label: '' }],
    // the sets are carried through a cast, an operator and a COALESCE of the columns; a CASE, a UNION, a join of two uses
    // of the SELECT and a LEFT JOIN that matched read them as no more than conditionally NULL
    ['s57_grouped_cast', { label: '' }],
    ['s57_grouped_operator', { label: '' }],
    ['s57_grouped_nested_coalesce', { label: '' }],
    ['s57_grouped_case', { label: '' }],
    ['s57_grouped_union', { label: '' }],
    ['s57_grouped_self_join', { label: '' }],
    ['s57_grouped_left_join_matched', { label: '' }],
    ['s57_intersect_conditional_arms', { label: '' }],
  ] as const

  it('refuses the declarations that remove a NULL the query makes', async () => {
    const result = await run(`export type Overrides = {
  functions: {
${refused.map(([fn, fields]) => declare(fn, fields)).join('')}  }
}
`)
    const messages = conflicts(result)
    expect(messages).toHaveLength(refused.length)
    for (const [fn] of refused)
      expect(messages.filter((m) => m.includes(`'public.${fn}()'`))).toHaveLength(1)
  }, 360_000)

  it('keeps the declarations of NULLs the query does not make, or does not make for certain, and the limits', async () => {
    const result = await run(`export type Overrides = {
  functions: {
${[...kept, ...limits].map(([fn, fields]) => declare(fn, fields)).join('')}  }
}
`)
    expectNarrowed(
      plain,
      result,
      Object.fromEntries([...kept, ...limits].map(([fn, fields]) => [fn, Object.keys(fields)]))
    )
  }, 360_000)

  it('the verdicts are the rows: a refused function runs with a NULL in the field, a kept one with none', async () => {
    const client = new Client({ connectionString: await stackDbUrl() })
    await client.connect()
    try {
      const hasNull = async (fn: string, field: string): Promise<boolean> => {
        const { rows } = await client.query<Record<string, unknown>>(`select * from public.${fn}()`)
        expect(rows.length).toBeGreaterThan(0)
        return rows.some((row) => row[field] === null)
      }
      for (const [fn, fields] of [...refused, ...limits])
        for (const field of Object.keys(fields))
          expect([fn, await hasNull(fn, field)]).toEqual([fn, true])
      for (const [fn, fields] of kept)
        for (const field of Object.keys(fields))
          expect([fn, await hasNull(fn, field)]).toEqual([fn, false])
    } finally {
      await client.end()
    }
  }, 60_000)
})

describe('a NULL made after the grouping, the type a COALESCE and a CASE result in, and a named projection of a matched join (c22a: F1-F6, F8, F12)', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)

  it('F3: the array type of a domain, spelled `_name`, is the array of the domain', () => {
    expect(rowOf('s59_array_agg_domain_array_name')).toBe('missing: boolean; n: number')
    // the control: the array type of another domain is another type
    expect(rowOf('s59_array_agg_other_domain_array')).toBe('missing: boolean | null; n: number')
  })

  it('F4: a COALESCE and a CASE written twice are one expression, one of another result type is another', () => {
    expect(rowOf('s59_coalesce_same_result')).toBe('k: number; n: number')
    expect(rowOf('s59_coalesce_other_result')).toBe('k: number | null; n: number')
    expect(rowOf('s59_case_other_result')).toBe('k: number | null; n: number')
  })

  it('F5: a nested COALESCE has the value of the set that keeps every argument its flat form has', () => {
    expect(rowOf('s59_nested_coalesce_covered')).toBe('label: string')
    expect(rowOf('s59_nested_coalesce_lone')).toBe('label: string | null')
    expect(rowOf('s59_flat_coalesce_lone')).toBe('label: string | null')
  })

  // the functions whose rows have a NULL in the field, and those whose rows have none
  const refused = [
    ['s59_coalesce_other_result', { k: '' }],
    ['s59_case_other_result', { k: '' }],
    ['s59_array_agg_other_domain_array', { missing: '' }],
    ['s59_intersect_text_null', { k: '' }],
    // the sets that omit `a` keep the NULL of the sets, matched or not, and an unmatched join has its own
    ['s59_named_projection_lone', { label: '' }],
    ['s59_named_projection_unmatched', { label: '' }],
  ] as const
  // a COALESCE or a CASE over the items of the sets has the NULL of a set, which no refusal says (c24a accepted limit);
  // a NULL fallback is a NULL, where the CASE one is a value
  const limits = [
    ['s59_coalesce_null_fallback', { k: '' }],
    ['s59_flat_coalesce_lone', { label: '' }],
    ['s59_nested_coalesce_lone', { label: '' }],
    ['s59_case_over_rollup', { k: '' }],
  ] as const
  // every row has a value, where the verdict is no more than a NULL that may not be made (so the field is declared)
  const kept = [
    ['s59_coalesce_case_fallback', { k: '' }],
    ['s59_case_over_rollup_covered', { k: '' }],
    ['s59_case_disjoint_sets', { k: '' }],
    ['s59_intersect_converting_null', { k: '' }],
    // a UNION ALL and a lateral VALUES row carry no facts of the sets: a miss for a grand total, never a refusal here
    ['s59_union_disjoint_sets', { k: '' }],
    ['s59_lateral_values_disjoint_sets', { k: '' }],
    ['s59_named_projection_matched', { label: '' }],
    ['s59_view_projection_matched', { label: '' }],
  ] as const

  it('refuses the declarations that remove a NULL the query makes', async () => {
    const result = await run(`export type Overrides = {
  functions: {
${refused.map(([fn, fields]) => declare(fn, fields)).join('')}  }
}
`)
    const messages = conflicts(result)
    expect(messages).toHaveLength(refused.length)
    for (const [fn] of refused)
      expect(messages.filter((m) => m.includes(`'public.${fn}()'`))).toHaveLength(1)
  }, 360_000)

  it('keeps the declarations of NULLs the query does not make, and the limits', async () => {
    const result = await run(`export type Overrides = {
  functions: {
${[...kept, ...limits].map(([fn, fields]) => declare(fn, fields)).join('')}  }
}
`)
    expectNarrowed(
      plain,
      result,
      Object.fromEntries([...kept, ...limits].map(([fn, fields]) => [fn, Object.keys(fields)]))
    )
  }, 360_000)

  it('the verdicts are the rows: a refused function runs with a NULL in the field, a kept one with none', async () => {
    const client = new Client({ connectionString: await stackDbUrl() })
    await client.connect()
    try {
      const hasNull = async (fn: string, field: string): Promise<boolean> => {
        const { rows } = await client.query<Record<string, unknown>>(`select * from public.${fn}()`)
        expect(rows.length).toBeGreaterThan(0)
        return rows.some((row) => row[field] === null)
      }
      for (const [fn, fields] of [...refused, ...limits])
        for (const field of Object.keys(fields))
          expect([fn, await hasNull(fn, field)]).toEqual([fn, true])
      for (const [fn, fields] of kept)
        for (const field of Object.keys(fields))
          expect([fn, await hasNull(fn, field)]).toEqual([fn, false])
      // the functions whose rows the planner proves have a value
      for (const [fn, field] of [
        ['s59_coalesce_same_result', 'k'],
        ['s59_nested_coalesce_covered', 'label'],
        ['s59_array_agg_domain_array_name', 'missing'],
      ] as const)
        expect([fn, await hasNull(fn, field)]).toEqual([fn, false])
    } finally {
      await client.end()
    }
  }, 60_000)
})

describe('the columns of a set operation, the identity of an array type and an untyped NULL of an INTERSECT (c23a: F1, F4, F8-F11)', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)

  it('F1: an EXCEPT keeps the proof of a matched join only where its arm reaches the common type as it is', () => {
    // the cast function gives the marker of an unmatched row a value, so the filter proves no match
    expect(rowOf('s61_except_converting_marker')).toBe('k: number | null')
    // the control: the arms are of one type
    expect(rowOf('s61_except_matching_marker')).toBe('k: number')
  })

  // the functions whose rows have a NULL in the field, and those whose rows have none
  const refused = [
    // the cast function makes the marker, and the join leaves the id NULL for the item without a status
    ['s61_except_converting_marker', { k: '' }],
    // the right arm has no row of NULLs: the grand total stays, and the CASE gives it a NULL
    ['s61_except_grand_total_remains', { k: '' }],
    // the grand total of the ROLLUP, through the cast of the array to its own type
    ['s61_array_identity_cast', { k: '' }],
    // the NULL of both arms is the one row
    ['s61_intersect_untyped_null', { k: '' }],
    // the grouped expression is another one than the selected
    ['s61_function_cast_path_differs', { k: '' }],
  ] as const
  // every row has a value, where the verdict is no more than a NULL that may not be made (so the field is declared)
  const kept = [
    // F4: the right arm removes the only row of NULLs, which the sets of the grouping no longer tell of
    ['s61_except_grand_total', { k: '' }],
    ['s61_except_grand_total_case', { k: '' }],
    // F10: the array type of the domain is no type the catalog tells of: it may be the one the cast is the identity for
    ['s61_unlisted_array_name', { missing: '' }],
    // the controls of F8, F9 and F11: the same expression through the conversion the function supplies, an array that no
    // grouping makes NULL, and a value that the other arm has next to its NULL
    ['s61_function_cast_path_supplied', { k: '' }],
    ['s61_array_identity_cast_covered', { k: '' }],
    ['s61_intersect_untyped_value', { k: '' }],
  ] as const

  it('refuses the declarations that remove a NULL the query makes', async () => {
    const result = await run(`export type Overrides = {
  functions: {
${refused.map(([fn, fields]) => declare(fn, fields)).join('')}  }
}
`)
    const messages = conflicts(result)
    expect(messages).toHaveLength(refused.length)
    for (const [fn] of refused)
      expect(messages.filter((m) => m.includes(`'public.${fn}()'`))).toHaveLength(1)
  }, 360_000)

  it('keeps the declarations of NULLs the query does not make', async () => {
    const result = await run(`export type Overrides = {
  functions: {
${kept.map(([fn, fields]) => declare(fn, fields)).join('')}  }
}
`)
    expectNarrowed(
      plain,
      result,
      Object.fromEntries(kept.map(([fn, fields]) => [fn, Object.keys(fields)]))
    )
  }, 360_000)

  it('the verdicts are the rows: a refused function runs with a NULL in the field, a kept one with none', async () => {
    const client = new Client({ connectionString: await stackDbUrl() })
    await client.connect()
    try {
      const hasNull = async (fn: string, field: string): Promise<boolean> => {
        const { rows } = await client.query<Record<string, unknown>>(`select * from public.${fn}()`)
        expect(rows.length).toBeGreaterThan(0)
        return rows.some((row) => row[field] === null)
      }
      for (const [fn, fields] of refused)
        for (const field of Object.keys(fields))
          expect([fn, await hasNull(fn, field)]).toEqual([fn, true])
      for (const [fn, fields] of kept)
        for (const field of Object.keys(fields))
          expect([fn, await hasNull(fn, field)]).toEqual([fn, false])
      // the functions whose rows the planner proves have a value
      for (const [fn, field] of [['s61_except_matching_marker', 'k']] as const)
        expect([fn, await hasNull(fn, field)]).toEqual([fn, false])
    } finally {
      await client.end()
    }
  }, 60_000)
})
