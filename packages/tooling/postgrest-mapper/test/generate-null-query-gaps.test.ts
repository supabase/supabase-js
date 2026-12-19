import { Client } from 'pg'
import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'

// A NULL the query makes itself is no declaration's to remove: a CASE with no ELSE under a strict operator or NOT, the
// NULL of a set operation arm, of a VALUES row and of the unmatched side of a LEFT JOIN; a stored nullable column of a
// LEFT JOIN's table that a WHERE rejects NULL for proves the join matched. The functions are those of the migrations
// `s31_*` to `s61_*` that grouping sets do not touch, and those of migration 68 (`s68_*`): GROUPING SETS, ROLLUP and CUBE
// are an opaque boundary, a USING column of two types is the value of a conversion, a parameter has its declared type,
// a value of a type the tracer does not read is still converted to the output type, and a settled literal and a numeric
// array have the type they have in a UNION. Migration 69 (`s69_*`) is the conversion rules: what a value keeps when it
// crosses a type conversion, and what a USING column of two types is. Migration 70 (`s70_*`) is the NULL-ness a conversion
// that may call a cast function keeps, a routine output that is a composite type, and the row guarantee of a query that
// sorts or partitions by a set-returning function. Migration 71 (`s71_*`) is what a routine that returns a row type is
// (a domain over one is one whole datum, and a whole datum that is NULL has NULL attributes), the rows a scalar subquery
// is sure to return, the operand an inner USING column and an aggregate read through their conversion, the outer join a
// column recovers through a cast, a CTE and a subquery, and the NULL an outer join after an EXCEPT makes. Migration 72
// (`s72_*`) is the rows a user operator may take from a hidden sort, the outer join a refusal stands for and the one a
// proof needs, a column of an enclosing query, the NULLs of two VALUES columns and two UNION arms that no row has together,
// a record of declared columns over one composite, and a domain chain of any length.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const FUNCTIONS = [
  's31_case_rows',
  's31_bio_matched_rows',
  's35_case_mixed_types',
  's39_count_bigint_literal',
  's39_count_numeric_literal',
  's39_case_mixed_family',
  's42_count_spelled_bigint',
  's42_count_spelled_numeric',
  's42_case_numeric_vs_bigint',
  's42_where_numeric_vs_bigint',
  's52_coalesce_two_joins',
  's52_coalesce_join_and_case',
  's54_coalesce_nested_cases',
  's54_coalesce_one_case',
  's54_union_conditional_cases',
  's54_union_null_arm',
  's54_values_conditional_cases',
  's54_values_null_row',
  's57_intersect_always_null',
  's57_intersect_conditional_arms',
  's59_intersect_converting_null',
  's59_intersect_text_null',
  's59_view_projection_matched',
  's61_except_converting_marker',
  's61_except_matching_marker',
  's61_array_identity_cast_covered',
  's61_intersect_untyped_null',
  's61_intersect_untyped_value',
  's66_using_converted_filter',
  's68_rollup_not_null',
  's68_single_set',
  's68_case_under_rollup',
  's68_plain_group_by',
  's68_plain_case_without_else',
  's68_using_converted_marker',
  's68_using_same_type_marker',
  's68_values_null_and_int_param',
  's68_values_null_and_user_params',
  's68_case_param_to_status',
  's68_call_case_to_status',
  's68_call_case_to_marker',
  's68_union_settled_literal',
  's68_union_array_widening',
  's69_except_array_marker',
  's69_except_array_marker_same_type',
  's69_case_to_statuses',
  's69_case_to_varbits',
  's69_using_converted_rid',
  's69_values_user_types',
  's69_union_user_types',
  's69_union_array_widening_non_null',
  's70_read_statuses',
  's70_read_statuses_same',
  's70_read_values',
  's70_read_case',
  's70_read_coalesce',
  's70_read_intersect',
  's70_read_intersect_same',
  's70_read_except',
  's70_read_except_same',
  's70_read_using',
  's70_read_using_same',
  's70_except_recovered_marker',
  's70_except_recovered_rid',
  's70_except_user_cast_marker',
  's70_boxed_name',
  's70_boxed_row',
  's70_rows_of_composite',
  's70_table_of_composite',
  's70_boxed_status',
  's70_plain_boxed_status',
  's70_status_for',
  's70_int_for',
  's70_count_for',
  's70_status_for_distinct',
  's70_status_windowed',
  's70_status_ordered',
  's70_count_ordered',
  's70_status_windowed_plain',
  's71_label',
  's71_label_of_composite',
  's71_null_box',
  's71_null_domain_box',
  's71_case_box',
  's71_exists_sorted_by_srf',
  's71_exists_distinct_on_srf',
  's71_exists_windowed_by_srf',
  's71_exists_sorted',
  's71_exists_plain',
  's71_bool_and_converted',
  's71_string_agg_converted',
  's71_bool_and_plain',
  's71_string_agg_plain',
  's71_using_right_null',
  's71_using_both_non_null',
  's71_using_left_null',
  's71_cast_after_join',
  's71_cast_after_join_subquery',
  's71_cast_after_join_all',
  's71_cast_may_null',
  's71_cast_may_null_finite',
  's71_except_then_join',
  's71_except_then_join_matched',
  's71_case_implicit',
  's71_coalesce_implicit',
  's71_case_same',
  's71_coalesce_same',
  's72_exists_sorted_by_operator',
  's72_status_for_operator',
  's72_exists_sorted_by_builtin',
  's72_status_for_builtin',
  's72_except_then_join_filtered',
  's72_except_then_join_all',
  's72_lateral_whole_row',
  's72_plain_whole_row_matched',
  's72_plain_whole_row_all',
  's72_coalesce_complementary',
  's72_coalesce_complementary_arms',
  's72_coalesce_same_row',
  's72_coalesce_same_arm',
  's72_null_users',
  's72_value_users',
  's72_name',
  's72_near',
]
const SOURCE = FUNCTIONS.map((f) => `supabase.rpc('${f}')`).join('\n')
/** The `user_status` enum, as a planned row prints it */
const USER_STATUS = "SupabaseDatabase['public']['Enums']['user_status']"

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

/** The scalar a planned call of the routine `key` returns, as printed */
function plannedScalar(text: string, key: string): string {
  const start = text.indexOf(`'${key}': {`)
  expect(start).toBeGreaterThanOrEqual(0)
  return /form: 'single-scalar'\s+row: (.*)\n/.exec(
    text.slice(start, text.indexOf('\n    }', start))
  )![1]!
}

const conflicts = (r: GenerateDeclarationsResult): string[] =>
  r.diagnostics
    .filter((d) => d.code === DiagnosticCode.OverridesConflict)
    .map((d) => String(d.messageText))

const declare = (fn: string, fields: Record<string, string>, args = ''): string =>
  `    'public.${fn}(${args})': { returns: { fields: { ${Object.keys(fields)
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

/** Whether `field` of a row of the function is NULL, per function; each has a row, and its rows decide */
async function nullsOf(calls: Record<string, string>): Promise<Record<string, boolean>> {
  const client = new Client({ connectionString: await stackDbUrl() })
  await client.connect()
  try {
    const found: Record<string, boolean> = {}
    for (const [call, field] of Object.entries(calls)) {
      const { rows } = await client.query<Record<string, unknown>>(`select * from public.${call}`)
      expect([call, rows.length > 0]).toEqual([call, true])
      found[call] = rows.some((row) => row[field] === null)
    }
    return found
  } finally {
    await client.end()
  }
}

/**
 * Generation succeeded, and each declared field of the printed planned row of its function is its exact type: nullable
 * in the plain run, `type` in the run that declares it. A declaration that is accepted but not applied, a field that is
 * missing and one of another type are none of this.
 */
function expectNarrowed(
  plain: GenerateDeclarationsResult,
  kept: GenerateDeclarationsResult,
  narrowed: Record<string, Record<string, string>>
): void {
  expect(kept.diagnostics).toEqual([])
  for (const [fn, fields] of Object.entries(narrowed)) {
    const before = fieldsOf(plannedRow(plain.text, `f|public|${fn}|*`))
    const after = fieldsOf(plannedRow(kept.text, `f|public|${fn}|*`))
    for (const [field, type] of Object.entries(fields)) {
      expect([fn, field, before[field]]).toEqual([fn, field, `${type} | null`])
      expect([fn, field, after[field]]).toEqual([fn, field, type])
    }
  }
}

describe('the rows of a function whose query makes a NULL the tracer used to lose', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)

  it('F5: a CASE with no ELSE keeps its NULL through || and NOT, an ELSE does not add one', () => {
    expect(rowOf('s31_case_rows')).toBe(
      'id: number; label: string | null; flag: boolean | null; kept: string; secret_label: string | null'
    )
  })

  it('F12: a WHERE on a stored nullable column of the joined table says the join matched', () => {
    expect(rowOf('s31_bio_matched_rows')).toBe('id: number; bio: string')
  })
})

describe('the NULL of a CASE of two numeric types (c12a: F6)', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)

  it('F6: a CASE with no ELSE keeps its NULL through a strict operator when its branches differ in type', () => {
    expect(rowOf('s35_case_mixed_types')).toBe('v: number | null; kept: number')
  })

  // precision loss (round 9 F6): the NULL of a CASE is the data's choice of a row that takes no branch, so the tracer
  // withholds it and the declaration is accepted: a documented missed refusal
  it('does not refuse the declaration that removes it (missed refusal)', async () => {
    const accepted = await run(`export type Overrides = {
  functions: {
${declare('s35_case_mixed_types', { v: '' })}  }
}
`)
    expect(conflicts(accepted)).toEqual([])
  }, 360_000)
})

describe('a declaration over these NULLs', () => {
  it('is accepted where the data makes the NULL, and where a CASE does (missed refusal)', async () => {
    // precision loss (round 9 F6): the NULL of a CASE with no ELSE is withheld, so `label` and `flag` are not refused
    const accepted = await run(`export type Overrides = {
  functions: {
${declare('s31_case_rows', { label: '', flag: '' })}  }
}
`)
    expect(conflicts(accepted)).toEqual([])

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
    expect(fieldsOf(plannedRow(kept.text, 'f|public|s31_case_rows|*')).secret_label).toBe('string')
  }, 360_000)
})

describe('literal types and mixed numeric arithmetic (c13a: F1, F3)', () => {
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

  // precision loss (round 9 F6): the NULL of a CASE with no ELSE is withheld: a documented missed refusal
  it('F3: a declaration that removes it is not refused (missed refusal)', async () => {
    const accepted = await run(`export type Overrides = {
  functions: {
${declare('s39_case_mixed_family', { v: '', floats: '' })}  }
}
`)
    expect(conflicts(accepted)).toEqual([])
  }, 360_000)
})

describe('integer spellings and numeric comparisons (c14a: F1, F3)', () => {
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

  it('F3: a numeric CASE compared with a bigint literal keeps its NULL, and a WHERE on it removes it', () => {
    // the control: a comparison of two non-null numeric values is proven
    expect(rowOf('s42_case_numeric_vs_bigint')).toBe('ok: boolean | null; plain: boolean')
    expect(rowOf('s42_where_numeric_vs_bigint')).toBe('x: number')
  })

  // precision loss (round 9 F6): the NULL of a CASE with no ELSE is withheld: a documented missed refusal
  it('F3: a declaration that removes the NULL of the CASE is not refused (missed refusal)', async () => {
    const accepted = await run(`export type Overrides = {
  functions: {
${declare('s42_case_numeric_vs_bigint', { ok: '' })}  }
}
`)
    expect(conflicts(accepted)).toEqual([])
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

describe('the NULLs of set operations, VALUES, COALESCE and outer joins the query makes (c18a-c23a)', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)

  it('an EXCEPT keeps the proof of a matched join only where its arm reaches the common type as it is', () => {
    // the cast function gives the marker of an unmatched row a value, so the filter proves no match
    expect(rowOf('s61_except_converting_marker')).toBe('k: number | null')
    // the control: the arms are of one type
    expect(rowOf('s61_except_matching_marker')).toBe('k: number')
  })

  // the functions whose rows have a NULL in the field, and those whose rows have none
  // the declaration of a function with arguments names them (`args`)
  const refused: readonly (readonly [fn: string, fields: Record<string, string>, args?: string])[] =
    [
      ['s52_coalesce_two_joins', { label: '' }],
      ['s54_union_null_arm', { label: '' }],
      ['s54_values_null_row', { label: '' }],
      ['s59_intersect_text_null', { k: '' }],
      ['s61_intersect_untyped_null', { k: '' }],
      // c26a: I, J. A NULL row of the type of the parameters, a literal a CTE settled to text and arrays of two integer
      // types
      ['s68_values_null_and_int_param', { k: '' }, 'integer'],
      ['s68_values_null_and_user_params', { k: '' }, 'public.bytea'],
      ['s68_union_settled_literal', { k: '' }],
      ['s68_union_array_widening', { k: '' }],
    ]
  // precision losses (round 9), the declarations the tracer no longer refuses: a documented missed refusal each. The NULL of
  // a CASE depends on the condition of the data (F6), a filter that reads a column carrying the NULL of an outer join may
  // reject the rows of any NULL of the query (F5), and the rows of an INTERSECT of two columns are not told by the NULLs of
  // each column (F7)
  const missed: typeof refused = [
    // F6: a CASE with no ELSE is NULL for the rows it does not name, and so is the output cast of one
    ['s54_coalesce_one_case', { label: '' }],
    ['s69_case_to_varbits', { k: '' }],
    // F7: each column of the INTERSECT is NULL in the rows of its arm, and no row has both
    ['s57_intersect_always_null', { label: '' }],
    // F5: the marker of an unmatched row is NULL until a cast the tracer does not read gives it a value, and the filter
    // on it reads a column that carries the NULL of the join
    ['s61_except_converting_marker', { k: '' }],
    ['s69_except_array_marker', { k: '' }],
  ]
  // the type each declared field has, once the declaration is applied
  const kept: typeof refused = [
    ['s52_coalesce_join_and_case', { label: 'string' }],
    ['s54_coalesce_nested_cases', { label: 'string' }],
    ['s54_union_conditional_cases', { label: 'string' }],
    ['s54_values_conditional_cases', { label: 'string' }],
    ['s57_intersect_conditional_arms', { label: 'string' }],
    ['s59_intersect_converting_null', { k: USER_STATUS }],
    ['s59_view_projection_matched', { label: 'string' }],
    ['s61_array_identity_cast_covered', { k: 'string[]' }],
    // c26a: I. The conversion to `user_status` is a function called for NULL, of a parameter and of an unread value
    ['s68_case_param_to_status', { k: USER_STATUS }, 'public.bytea'],
    ['s68_call_case_to_status', { k: USER_STATUS }],
    // c27: the output cast is a function called for NULL (a type the tracer reads, on both sides), and the NULL of the
    // first join is cleared by the filter on the key of the row it matched, the merged column being a conversion of it
    ['s69_case_to_statuses', { k: `${USER_STATUS}[]` }],
    ['s69_using_converted_rid', { k: 'number' }],
  ]

  it('refuses the declarations that remove a NULL the query makes, and no longer the missed ones', async () => {
    const result = await run(`export type Overrides = {
  functions: {
${[...refused, ...missed].map(([fn, fields, args]) => declare(fn, fields, args)).join('')}  }
}
`)
    const messages = conflicts(result)
    const countOf = (fn: string, args = ''): number =>
      messages.filter((m) => m.includes(`'public.${fn}(${args})'`)).length
    for (const [fn, , args = ''] of refused) expect([fn, countOf(fn, args)]).toEqual([fn, 1])
    for (const [fn, , args = ''] of missed) expect([fn, countOf(fn, args)]).toEqual([fn, 0])
    expect(messages).toHaveLength(refused.length)
  }, 360_000)

  it('keeps the declarations of NULLs the query does not make', async () => {
    const result = await run(`export type Overrides = {
  functions: {
${kept.map(([fn, fields, args]) => declare(fn, fields, args)).join('')}  }
}
`)
    expectNarrowed(plain, result, Object.fromEntries(kept.map(([fn, fields]) => [fn, fields])))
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
      // the missed refusals return their NULL too: the tracer only withholds the evidence of it
      for (const [fn, fields] of [...refused, ...missed])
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

describe('GROUPING SETS, ROLLUP and CUBE are an opaque boundary (c26a: G)', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)

  it('makes every column nullable, and a plain GROUP BY keeps its proof', () => {
    // a ROLLUP over a NOT NULL column, a single set, and a CASE with no ELSE under a ROLLUP
    expect(rowOf('s68_rollup_not_null')).toBe('account_id: number | null; n: number | null')
    expect(rowOf('s68_single_set')).toBe('account_id: number | null; n: number | null')
    expect(rowOf('s68_case_under_rollup')).toBe('k: number | null; n: number | null')
    // the control: the same query with no sets proves the grouped column and the count
    expect(rowOf('s68_plain_group_by')).toBe('account_id: number; n: number')
    expect(rowOf('s68_plain_case_without_else')).toBe('k: number | null; n: number')
  })

  it('takes a nullable: false declaration over any column of the boundary, and over a plain GROUP BY CASE (missed refusal)', async () => {
    // `n` is never NULL; `account_id` is NULL in the grand total row, and a CASE with no ELSE is NULL too: the documented
    // misses, which the boundary does not tell of
    const kept = await run(`export type Overrides = {
  functions: {
${declare('s68_rollup_not_null', { account_id: '', n: '' })}${declare('s68_single_set', { account_id: '' })}${declare('s68_case_under_rollup', { k: '' })}  }
}
`)
    expectNarrowed(plain, kept, {
      s68_rollup_not_null: { account_id: 'number', n: 'number' },
      s68_single_set: { account_id: 'number' },
      s68_case_under_rollup: { k: 'number' },
    })
    // precision loss (round 9 F6): the CASE with no ELSE of a plain GROUP BY is withheld like any other, so it is no
    // longer refused (a documented missed refusal, `s68_plain_case_without_else` returns the NULL: see the rows below)
    const accepted = await run(`export type Overrides = {
  functions: {
${declare('s68_plain_case_without_else', { k: '' })}  }
}
`)
    expect(conflicts(accepted)).toEqual([])
  }, 360_000)

  it('the rows have the NULLs the boundary leaves in the type', async () => {
    const client = new Client({ connectionString: await stackDbUrl() })
    await client.connect()
    try {
      const hasNull = async (fn: string, field: string): Promise<boolean> => {
        const { rows } = await client.query<Record<string, unknown>>(`select * from public.${fn}()`)
        expect(rows.length).toBeGreaterThan(0)
        return rows.some((row) => row[field] === null)
      }
      for (const fn of ['s68_rollup_not_null', 's68_single_set'])
        expect([fn, await hasNull(fn, 'account_id')]).toEqual([fn, fn === 's68_rollup_not_null'])
      expect(await hasNull('s68_case_under_rollup', 'k')).toBe(true)
      expect(await hasNull('s68_plain_group_by', 'account_id')).toBe(false)
      expect(await hasNull('s68_plain_case_without_else', 'k')).toBe(true)
    } finally {
      await client.end()
    }
  }, 60_000)
})

describe('a USING column of two types is the value of a conversion (c26a: H)', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)

  it('F3: a predicate on it proves the merged value only, never the earlier join; one type keeps the proof', async () => {
    // the cast function turns the NULL of the unmatched row into `ONLINE`, so the filter keeps a row whose `id` is NULL
    expect(rowOf('s68_using_converted_marker')).toBe('k: number | null')
    // the control: both sides are `user_status`, the merged column is the left one, and its WHERE says the join matched
    expect(rowOf('s68_using_same_type_marker')).toBe('k: number')

    // precision loss (round 9 F5): the filter reads the merged column, which carries the NULL of the join, so it may
    // reject the rows of that NULL: the tracer withholds the evidence and no longer refuses (a missed refusal; the rows
    // below do hold the NULL)
    const accepted = await run(`export type Overrides = {
  functions: {
${declare('s68_using_converted_marker', { k: '' })}  }
}
`)
    expect(conflicts(accepted)).toEqual([])

    const client = new Client({ connectionString: await stackDbUrl() })
    await client.connect()
    try {
      const rows = (fn: string) =>
        client.query<{ k: unknown }>(`select * from public.${fn}()`).then((r) => r.rows)
      expect((await rows('s68_using_converted_marker')).some((row) => row.k === null)).toBe(true)
      expect((await rows('s68_using_same_type_marker')).some((row) => row.k === null)).toBe(false)
    } finally {
      await client.end()
    }
  }, 360_000)
})

describe('a value that crosses a type conversion (c27: M-R)', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)

  it('F2: a cast the tracer cannot read is a cast, so a marker it gives a value proves no join match', () => {
    // `bit varying[]` to `user_status[]` is implicit and gives `{ONLINE}` to a NULL marker, the filter keeps the row
    expect(rowOf('s69_except_array_marker')).toBe('k: number | null')
    // the control: both arms are `public.bytea[]`, and a marker that is not NULL is one the join matched
    expect(rowOf('s69_except_array_marker_same_type')).toBe('k: number')
  })

  it('F6: a filter on a USING column of two types proves the column and nothing else', () => {
    // `id` of the NULL row is filtered out by the predicate on the merged column, which is its own value: no NULL left
    expect(rowOf('s66_using_converted_filter')).toBe('k: number')
  })

  it('F7: integer[] and bigint[] meet in bigint[] and the rows of two arrays that are not NULL are not', () => {
    expect(rowOf('s69_union_array_widening_non_null')).toBe('k: number[]')
  })

  it('a value of the type the output declares arrives as it is, with the proof it had', () => {
    // the arms meet in `s57_tag[]`, which is the output type: nothing converts, and the row of the right arm that is
    // NULL is not the left one's
    expect(rowOf('s61_intersect_untyped_value')).toBe('k: string[]')
  })

  it('F4: a NULL that meets a type the tracer cannot follow it into is no NULL it tells of, an accepted miss', async () => {
    // the first row of the two is the NULL of `NULL::user_status`, which no conversion touches, and the other one is a
    // CASE with no ELSE over a function the tracer does not read: the type says nullable, and the declaration is no
    // contradiction the tracer can name, though the rows have a NULL
    const BYTEA = "SupabaseDatabase['public']['Enums']['bytea']"
    const misses = {
      s69_values_user_types: USER_STATUS,
      s69_union_user_types: USER_STATUS,
      s68_call_case_to_marker: BYTEA,
    }
    for (const [fn, type] of Object.entries(misses))
      expect([fn, rowOf(fn)]).toEqual([fn, `k: ${type} | null`])
    const kept = await run(`export type Overrides = {
  functions: {
${Object.keys(misses)
  .map((fn) => declare(fn, { k: '' }))
  .join('')}  }
}
`)
    expectNarrowed(
      plain,
      kept,
      Object.fromEntries(Object.entries(misses).map(([fn, type]) => [fn, { k: type }]))
    )
  }, 360_000)

  it('the rows of the proofs have no NULL, and those of the misses and the refusals have one', async () => {
    const client = new Client({ connectionString: await stackDbUrl() })
    await client.connect()
    try {
      const hasNull = async (fn: string, field: string): Promise<boolean> => {
        const { rows } = await client.query<Record<string, unknown>>(`select * from public.${fn}()`)
        expect(rows.length).toBeGreaterThan(0)
        return rows.some((row) => row[field] === null)
      }
      for (const fn of [
        's69_except_array_marker_same_type',
        's66_using_converted_filter',
        's69_union_array_widening_non_null',
        's61_intersect_untyped_value',
      ])
        expect([fn, await hasNull(fn, 'k')]).toEqual([fn, false])
      for (const fn of ['s69_values_user_types', 's69_union_user_types', 's68_call_case_to_marker'])
        expect([fn, await hasNull(fn, 'k')]).toEqual([fn, true])
    } finally {
      await client.end()
    }
  }, 60_000)
})

describe('a value that a cast function may convert, and the output of a routine (c28a: F1-F6)', () => {
  const DST = "SupabaseDatabase['public']['Enums']['s70_dst']"
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)
  const scalarOf = (fn: string): string => plannedScalar(plain.text, `f|public|${fn}|*`)

  it('F2: a view whose arm a cast function converts is nullable where it meets it, and not where nothing converts', async () => {
    // `bad` of `s70_src` is NULL in `s70_dst`: the view of a UNION, VALUES, CASE, COALESCE, INTERSECT, EXCEPT or a
    // USING column of two types has the NULL its conversion makes, and the tracer must not call the literal non-null
    expect(rowOf('s70_read_statuses')).toBe(`k: ${DST} | null`)
    expect(rowOf('s70_read_values')).toBe(`k: ${DST} | null; kept: ${DST}`)
    expect(rowOf('s70_read_case')).toBe(`k: ${DST} | null; kept: ${DST}`)
    expect(rowOf('s70_read_coalesce')).toBe(`k: ${DST} | null; kept: ${DST}`)
    expect(rowOf('s70_read_intersect')).toBe(`k: ${DST} | null`)
    expect(rowOf('s70_read_except')).toBe(`k: ${DST} | null`)
    expect(rowOf('s70_read_using')).toBe(`k: ${DST} | null`)
    // the controls: nothing converts, so each keeps what it proves
    for (const fn of [
      's70_read_statuses_same',
      's70_read_intersect_same',
      's70_read_except_same',
      's70_read_using_same',
    ])
      expect([fn, rowOf(fn)]).toEqual([fn, `k: ${DST}`])

    expect(
      await nullsOf({
        's70_read_statuses()': 'k',
        's70_read_values()': 'k',
        's70_read_case()': 'k',
        's70_read_coalesce()': 'k',
        's70_read_intersect()': 'k',
        's70_read_except()': 'k',
        's70_read_using()': 'k',
      })
    ).toEqual({
      's70_read_statuses()': true,
      's70_read_values()': true,
      's70_read_case()': true,
      's70_read_coalesce()': true,
      's70_read_intersect()': true,
      's70_read_except()': true,
      's70_read_using()': true,
    })
    const nullFree = await nullsOf({
      's70_read_statuses_same()': 'k',
      's70_read_values()': 'kept',
      's70_read_case()': 'kept',
      's70_read_coalesce()': 'kept',
      's70_read_intersect_same()': 'k',
      's70_read_except_same()': 'k',
      's70_read_using_same()': 'k',
    })
    expect(Object.values(nullFree)).toEqual(Object.values(nullFree).map(() => false))
  }, 60_000)

  it('F2: a declaration over the NULL of a cast function is a miss the tracer does not tell of: accepted, and applied', async () => {
    const misses = [
      's70_read_statuses',
      's70_read_values',
      's70_read_case',
      's70_read_coalesce',
      's70_read_intersect',
      's70_read_except',
      's70_read_using',
    ]
    const kept = await run(`export type Overrides = {
  functions: {
${misses.map((fn) => declare(fn, { k: '' })).join('')}  }
}
`)
    expectNarrowed(plain, kept, Object.fromEntries(misses.map((fn) => [fn, { k: DST }])))
  }, 360_000)

  it('F5: an EXCEPT that widens an integer keeps the join its marker recovers, and a cast function drops both', async () => {
    // `int` to `bigint` keeps NULL and a value, so a filter on the one proves the join matched for the other
    expect(rowOf('s70_except_recovered_marker')).toBe('k: number')
    expect(rowOf('s70_except_recovered_rid')).toBe('k: number')
    // a cast function converts the marker: nothing proves the value, and no refusal is left that nothing can qualify
    expect(rowOf('s70_except_user_cast_marker')).toBe(`k: ${DST} | null`)

    const kept = await run(`export type Overrides = {
  functions: {
${['s70_except_recovered_marker', 's70_except_recovered_rid']
  .map((fn) => declare(fn, { k: '' }))
  .join('')}${declare('s70_except_user_cast_marker', { k: '' })}  }
}
`)
    // the declarations over the first two are redundant, and all three are valid: the only row of each is not NULL
    expect(conflicts(kept)).toEqual([])
    expectNarrowed(plain, kept, { s70_except_user_cast_marker: { k: DST } })
    const found = await nullsOf({
      's70_except_recovered_marker()': 'k',
      's70_except_recovered_rid()': 'k',
      's70_except_user_cast_marker()': 'k',
    })
    expect(Object.values(found)).toEqual([false, false, false])
  }, 360_000)

  it('F1: a composite OUT column is the composite: a proof of the whole row is none of its attributes', async () => {
    // the body is one whole row of a type of two attributes: `{ id: 1, name: null }`, whatever the output is named
    expect(rowOf('s70_boxed_name')).toBe('id: number | null; name: string | null')
    expect(rowOf('s70_boxed_row')).toBe('id: number | null; name: string | null')
    // the controls: a body that names each attribute is traced attribute by attribute, however the output is declared
    expect(rowOf('s70_rows_of_composite')).toBe('id: number; name: string')
    expect(rowOf('s70_table_of_composite')).toBe('id: number; name: string')

    const found = await nullsOf({
      's70_boxed_name()': 'name',
      's70_boxed_row()': 'name',
      's70_rows_of_composite()': 'name',
      's70_table_of_composite()': 'name',
    })
    expect(Object.values(found)).toEqual([true, true, false, false])
  }, 60_000)

  it('F3: a cast to the composite a function returns may convert the one expression of its body first', async () => {
    // `s70_dst` to `s70_box` is an assignment cast through a function that returns the row `(NULL)`, so `k` is NULL
    expect(rowOf('s70_boxed_status')).toBe(`k: ${DST} | null`)
    // the control: no such cast, so the expression is the attribute
    expect(rowOf('s70_plain_boxed_status')).toBe(`k: ${DST}`)
    const kept = await run(`export type Overrides = {
  functions: {
${declare('s70_boxed_status', { k: '' })}  }
}
`)
    expectNarrowed(plain, kept, { s70_boxed_status: { k: DST } })
    expect(await nullsOf({ 's70_boxed_status()': 'k', 's70_plain_boxed_status()': 'k' })).toEqual({
      's70_boxed_status()': true,
      's70_plain_boxed_status()': false,
    })
  }, 360_000)

  it('F4: a set-returning function that sorts, selects distinct or partitions by has no row for an empty set', async () => {
    expect(scalarOf('s70_status_for')).toBe(`${DST} | null`)
    expect(scalarOf('s70_status_for_distinct')).toBe(`${DST} | null`)
    expect(scalarOf('s70_int_for')).toBe('number | null')
    expect(scalarOf('s70_count_for')).toBe('number | null')
    expect(scalarOf('s70_status_windowed')).toBe(`${DST} | null`)
    // the controls: the sort names the one column, or the window partitions by a parameter
    expect(scalarOf('s70_status_ordered')).toBe(DST)
    expect(scalarOf('s70_count_ordered')).toBe('number')
    expect(scalarOf('s70_status_windowed_plain')).toBe(DST)

    const client = new Client({ connectionString: await stackDbUrl() })
    await client.connect()
    try {
      const value = async (call: string): Promise<unknown> =>
        (await client.query<{ v: unknown }>(`select public.${call} as v`)).rows[0]!.v
      for (const call of [
        's70_status_for(0)',
        's70_status_for_distinct(0)',
        's70_int_for(0)',
        's70_count_for(0)',
        's70_status_windowed(0)',
      ])
        expect([call, await value(call)]).toEqual([call, null])
      for (const call of [
        's70_status_ordered(0)',
        's70_count_ordered(0)',
        's70_status_windowed_plain(0)',
      ])
        expect([call, (await value(call)) !== null]).toEqual([call, true])
    } finally {
      await client.end()
    }
  }, 60_000)
})

describe('a whole row, an implicit conversion and an outer join the tracer reads through (c29a: F1-F7, F12)', () => {
  const DST = "SupabaseDatabase['public']['Enums']['s70_dst']"
  let plain: GenerateDeclarationsResult
  let refused: GenerateDeclarationsResult
  let kept: GenerateDeclarationsResult
  // every declaration of a field that the query makes NULL, and every one of a field that it does not
  const REFUSED: Record<string, string[]> = {
    s71_null_box: ['id', 'name'],
    s71_null_domain_box: ['id', 's71_label'],
    s71_cast_after_join_all: ['v'],
    s71_except_then_join: ['k'],
  }
  const KEPT: Record<string, string[]> = {
    s71_cast_after_join: ['id', 'v'],
    s71_cast_after_join_subquery: ['id', 'v'],
    s71_cast_may_null_finite: ['t'],
    s71_using_both_non_null: ['id'],
    s71_using_left_null: ['id'],
    s71_except_then_join_matched: ['k'],
  }
  const declarations = (declared: Record<string, string[]>): string =>
    `export type Overrides = {
  functions: {
${Object.entries(declared)
  .map(([fn, fields]) => declare(fn, Object.fromEntries(fields.map((f) => [f, '']))))
  .join('')}  }
}
`
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
    refused = await run(declarations(REFUSED))
    kept = await run(declarations(KEPT))
  }, 900_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)
  const scalarOf = (fn: string): string => plannedScalar(plain.text, `f|public|${fn}|*`)
  /** The `field: reason` of each declaration the run refused */
  const refusals = (r: GenerateDeclarationsResult): string[] =>
    conflicts(r)
      .map((m) => /'returns\.fields\.(\w+)'.*\((.*)\)$/.exec(m)!.slice(1, 3).join(': '))
      .sort()

  async function value(call: string): Promise<unknown> {
    const client = new Client({ connectionString: await stackDbUrl() })
    await client.connect()
    try {
      return (await client.query<{ v: unknown }>(`select public.${call} as v`)).rows[0]!.v
    } finally {
      await client.end()
    }
  }

  it('F1: a domain over a row type is one whole datum: the name of the function is none of its attributes', async () => {
    // the body is one whole row, `{ id: 1, s71_label: null }`, and the function is named as the second attribute. It has
    // no proof of any attribute, and the rows of the composite itself are read attribute by attribute
    expect(rowOf('s71_label')).toBe('id: number | null; s71_label: string | null')
    expect(rowOf('s71_label_of_composite')).toBe('id: number; s71_label: string')
    expect(
      await nullsOf({ 's71_label()': 's71_label', 's71_label_of_composite()': 's71_label' })
    ).toEqual({ 's71_label()': true, 's71_label_of_composite()': false })
  }, 60_000)

  it('F6: a whole datum that is NULL, or that the query makes NULL, gives every attribute the NULL: refused', async () => {
    // the body is NULL, a row type's or a domain's, or a CASE that never has a row: PostgreSQL expands it to a row of NULLs.
    // The CASE is a missed refusal, accepted: its NULL is the tracer's only where the condition is false, which it does not
    // decide (`CASE WHEN true THEN row END` returns the row, and its declaration is valid), so a whole datum takes the NULL
    // of no CASE and of no LIMIT (`s85_whole_case_true`, `s85_whole_null_limit0`)
    for (const fn of ['s71_null_box', 's71_null_domain_box', 's71_case_box'])
      expect([fn, rowOf(fn)]).toEqual([
        fn,
        fn === 's71_null_domain_box'
          ? 'id: number | null; s71_label: string | null'
          : 'id: number | null; name: string | null',
      ])
    expect(
      refusals(refused).filter((m) =>
        /^(id|name|s71_label): (NULL constant|CASE without an ELSE)$/.test(m)
      )
    ).toEqual([
      'id: NULL constant',
      'id: NULL constant',
      'name: NULL constant',
      's71_label: NULL constant',
    ])
    expect(
      await nullsOf({
        's71_null_box()': 'name',
        's71_null_domain_box()': 's71_label',
        's71_case_box()': 'id',
      })
    ).toEqual({ 's71_null_box()': true, 's71_null_domain_box()': true, 's71_case_box()': true })
  }, 60_000)

  it('F2: a scalar subquery that selects EXISTS has no row where its sort, DISTINCT ON or window has no row', async () => {
    for (const fn of [
      's71_exists_sorted_by_srf',
      's71_exists_distinct_on_srf',
      's71_exists_windowed_by_srf',
    ])
      expect([fn, rowOf(fn)]).toEqual([fn, 'id: number; name: string | null'])
    // the controls: the sort names the one column, or nothing is hidden
    for (const fn of ['s71_exists_sorted', 's71_exists_plain'])
      expect([fn, rowOf(fn)]).toEqual([fn, 'id: number; name: string'])

    const found = await nullsOf({
      's71_exists_sorted_by_srf()': 'name',
      's71_exists_distinct_on_srf()': 'name',
      's71_exists_windowed_by_srf()': 'name',
      's71_exists_sorted()': 'name',
      's71_exists_plain()': 'name',
    })
    expect(Object.values(found)).toEqual([true, true, true, false, false])
  }, 60_000)

  it('F3: an aggregate that skips NULL inputs skips the NULL of the implicit cast that converts its argument', async () => {
    // `no` of `s71_flag` is NULL as a boolean or as text: the group's only input is skipped, and the aggregate is NULL
    expect(rowOf('s71_bool_and_converted')).toBe('g: number; v: string | null')
    expect(rowOf('s71_string_agg_converted')).toBe('g: number; v: string | null')
    // the controls: nothing is converted
    expect(rowOf('s71_bool_and_plain')).toBe('g: number; v: string')
    expect(rowOf('s71_string_agg_plain')).toBe('g: number; v: string')

    const found = await nullsOf({
      's71_bool_and_converted()': 'v',
      's71_string_agg_converted()': 'v',
      's71_bool_and_plain()': 'v',
      's71_string_agg_plain()': 'v',
    })
    expect(Object.values(found)).toEqual([true, true, false, false])
  }, 60_000)

  it('F4: an inner USING column of two types is non-null only where both sides are', async () => {
    // the operator is not STRICT and a NULL right key is the key 1: the row joins, and the right side's NULL is the column
    expect(rowOf('s71_using_right_null')).toBe('id: number | null; name: string')
    // the controls: both sides are not NULL, and a left join is its left side
    expect(rowOf('s71_using_both_non_null')).toBe('id: number; name: string')
    expect(rowOf('s71_using_left_null')).toBe('id: number; name: string')

    const found = await nullsOf({
      's71_using_right_null()': 'id',
      's71_using_both_non_null()': 'id',
      's71_using_left_null()': 'id',
    })
    expect(Object.values(found)).toEqual([true, false, false])
  }, 60_000)

  it('F5: a cast, a CTE and a subquery keep the outer join that recovers a column with the NULL it makes', async () => {
    // the filter on `id` says the join matched, so the cast of the other column is its value too, however it is selected
    expect(rowOf('s71_cast_after_join')).toBe('id: number; v: string')
    expect(rowOf('s71_cast_after_join_subquery')).toBe('id: number; v: string')
    // the control: no filter, so the NULL stays. Precision loss (round 9 F3): the other side of the join is a VALUES list,
    // which is never empty, and the ON reads constants only, so the NULL it makes is not one the tracer evaluates: the
    // declaration that removes it is no longer refused (a documented missed refusal, the rows below do hold the NULL)
    expect(rowOf('s71_cast_after_join_all')).toBe('id: number | null; v: string | null')
    expect(refusals(refused).filter((m) => m.startsWith('v: '))).toEqual([])
    // the control: a cast that may return NULL for a value (`timestamptz` to `time` for infinity) recovers nothing
    expect(rowOf('s71_cast_may_null')).toBe('id: number; t: string | null')
    // the same cast of a finite value is a value: the plan keeps the NULL, and the declaration that removes it is valid
    expect(rowOf('s71_cast_may_null_finite')).toBe('id: number; t: string | null')

    // both columns of the filtered rows are declarable, and so is the one of the cast that may make a NULL when the data
    // has none: the declarations are valid and not refused
    expect(conflicts(kept)).toEqual([])
    expect(kept.diagnostics).toEqual([])
    const found = await nullsOf({
      's71_cast_after_join()': 'v',
      's71_cast_after_join_subquery()': 'v',
      's71_cast_after_join_all()': 'v',
      's71_cast_may_null()': 't',
      's71_cast_may_null_finite()': 't',
    })
    expect(Object.values(found)).toEqual([false, false, true, true, false])
  }, 60_000)

  it('F7: an outer join after an EXCEPT makes its own NULL, and a filter on the column says both joins matched', async () => {
    expect(rowOf('s71_except_then_join')).toBe('k: number | null')
    expect(rowOf('s71_except_then_join_matched')).toBe('k: number')
    // precision loss (round 9 F3): the joins are over VALUES lists, so the NULL of the second is not one the tracer
    // evaluates, and the declaration that removes it is no longer refused (a documented missed refusal)
    expect(refusals(refused).filter((m) => m.startsWith('k: '))).toEqual([])
    const found = await nullsOf({
      's71_except_then_join()': 'k',
      's71_except_then_join_matched()': 'k',
    })
    expect(Object.values(found)).toEqual([true, false])
  }, 60_000)

  it('F12: a CASE and a COALESCE read an implicit conversion in their raw body: the cast function may return NULL', async () => {
    // `bad` of `s70_src` is NULL as `s70_dst`, and the body has no cast to it: the branch and the argument are converted
    expect(scalarOf('s71_case_implicit')).toBe(`${DST} | null`)
    expect(scalarOf('s71_coalesce_implicit')).toBe(`${DST} | null`)
    // the controls: nothing converts
    expect(scalarOf('s71_case_same')).toBe(DST)
    expect(scalarOf('s71_coalesce_same')).toBe(DST)

    expect(await value('s71_case_implicit(true)')).toBeNull()
    expect(await value('s71_coalesce_implicit(null)')).toBeNull()
    expect(await value('s71_case_same(true)')).not.toBeNull()
    expect(await value('s71_coalesce_same(null)')).not.toBeNull()
  }, 60_000)
})

describe('an operator, an outer join, a VALUES list and a whole row the tracer reads through (c30a: F1-F6)', () => {
  const DST = "SupabaseDatabase['public']['Enums']['s70_dst']"
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 300_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)
  const scalarOf = (fn: string): string => plannedScalar(plain.text, `f|public|${fn}|*`)

  /** The result of declaring every field of each function in `declared` not nullable */
  const declaring = (declared: Record<string, string[]>): Promise<GenerateDeclarationsResult> =>
    run(`export type Overrides = {
  functions: {
${Object.entries(declared)
  .map(([fn, fields]) => declare(fn, Object.fromEntries(fields.map((f) => [f, '']))))
  .join('')}  }
}
`)
  /** The `field: reason` of each declaration the run refused */
  const refusals = (r: GenerateDeclarationsResult): string[] =>
    conflicts(r)
      .map((m) => /'returns\.fields\.(\w+)'.*\((.*)\)$/.exec(m)!.slice(1, 3).join(': '))
      .sort()
  /** The declarations are valid: not one is refused, and the run has no diagnostic */
  const expectAccepted = async (fn: string, fields: string[]): Promise<void> => {
    const accepted = await declaring({ [fn]: fields })
    expect([fn, conflicts(accepted), accepted.diagnostics]).toEqual([fn, [], []])
  }

  async function value(call: string): Promise<unknown> {
    const client = new Client({ connectionString: await stackDbUrl() })
    await client.connect()
    try {
      return (await client.query<{ v: unknown }>(`select public.${call} as v`)).rows[0]!.v
    } finally {
      await client.end()
    }
  }

  it('F1: a user operator may return a set: a hidden sort by it can leave no row, as a builtin operator cannot', async () => {
    // `1 ## 0` is `generate_series(1, 0)`: the sort has no row, and the scalar subquery and the function have none
    expect(rowOf('s72_exists_sorted_by_operator')).toBe('id: number; name: string | null')
    expect(scalarOf('s72_status_for_operator')).toBe(`${DST} | null`)
    // the controls: a builtin operator in the same position
    expect(rowOf('s72_exists_sorted_by_builtin')).toBe('id: number; name: string')
    expect(scalarOf('s72_status_for_builtin')).toBe(DST)

    const found = await nullsOf({
      's72_exists_sorted_by_operator()': 'name',
      's72_exists_sorted_by_builtin()': 'name',
    })
    expect(Object.values(found)).toEqual([true, false])
    expect(await value('s72_status_for_operator(0)')).toBeNull()
    expect(await value('s72_status_for_builtin(0)')).not.toBeNull()
  }, 60_000)

  it('F2: the outer join a refusal stands for is not the one a proof needs: a match removes its NULL, not the other join', async () => {
    // `k` is not NULL in any row. The tracer cannot prove it (that needs the first join matched), and the declaration is
    // valid: the filter on `j.n` says the second join matched, and the NULL it made is the one refusal there was
    expect(rowOf('s72_except_then_join_filtered')).toBe('k: number | null')
    await expectAccepted('s72_except_then_join_filtered', ['k'])
    // the control, with no filter: the second join's NULL is there. A missed refusal, accepted (round 9 F3): the join is
    // over VALUES lists, whose match the tracer does not evaluate
    expect(rowOf('s72_except_then_join_all')).toBe('k: number | null')
    expect(refusals(await declaring({ s72_except_then_join_all: ['k'] }))).toEqual([])
    const found = await nullsOf({
      's72_except_then_join_filtered()': 'k',
      's72_except_then_join_all()': 'k',
    })
    expect(Object.values(found)).toEqual([false, true])
  }, 120_000)

  it('F3: a column of an enclosing query read in a lateral subquery keeps no NULL of the join it came through', async () => {
    // the filter says `r` matched, so the whole row `s.p` is a value and the declarations of its two fields are valid
    expect(rowOf('s72_lateral_whole_row')).toBe('id: number | null; s71_label: string | null')
    await expectAccepted('s72_lateral_whole_row', ['id', 's71_label'])
    // the control: the same row read without the subquery is recovered by the filter
    await expectAccepted('s72_plain_whole_row_matched', ['id', 's71_label'])
    // without the filter the row is NULL in the unmatched row, which the declaration contradicts. A missed refusal, accepted:
    // the NULL of a whole datum is told only where it is NULL whatever the data holds, of a query that returns its row
    // for any data (`runTrace`), and this one is NULL where the join does not match
    expect(refusals(await declaring({ s72_plain_whole_row_all: ['id', 's71_label'] }))).toEqual([])
    const found = await nullsOf({
      's72_lateral_whole_row()': 'id',
      's72_plain_whole_row_matched()': 'id',
      's72_plain_whole_row_all()': 'id',
    })
    expect(Object.values(found)).toEqual([false, false, true])
  }, 120_000)

  it('F4: the NULLs of two VALUES columns and two UNION arms are one NULL only where one row has both', async () => {
    // each row has a composite in one column: the COALESCE is never NULL, and its two fields are valid declarations
    for (const fn of ['s72_coalesce_complementary', 's72_coalesce_complementary_arms'])
      await expectAccepted(fn, ['id', 's71_label'])
    // the controls: a row and an arm with both NULLs make the COALESCE NULL, whatever the other rows hold. The declaration
    // is contradicted, and a missed refusal, accepted: the NULL of a whole datum is told only where it is NULL in every
    // row (`alwaysNull`) of a query that returns its row for any data (`runTrace`), and this one is NULL in one row
    for (const fn of ['s72_coalesce_same_row', 's72_coalesce_same_arm'])
      expect([fn, refusals(await declaring({ [fn]: ['id', 's71_label'] }))]).toEqual([fn, []])
    const found = await nullsOf({
      's72_coalesce_complementary()': 'id',
      's72_coalesce_complementary_arms()': 'id',
      's72_coalesce_same_row()': 'id',
      's72_coalesce_same_arm()': 'id',
    })
    expect(Object.values(found)).toEqual([false, false, true, true])
  }, 180_000)

  it("F5: a record of declared columns over one composite is one whole datum: its NULL is every column's", async () => {
    // PostgreSQL expands the NULL composite to a row of two NULLs, and the declaration that says otherwise is refused. The
    // attributes of a datum are not followed, so the plan keeps them nullable
    expect(rowOf('s72_null_users')).toBe('id: number | null; name: string | null')
    expect(refusals(await declaring({ s72_null_users: ['id', 'name'] }))).toEqual([
      'id: NULL constant',
      'name: NULL constant',
    ])
    // the control: the datum is a value, and the declarations are valid
    expect(rowOf('s72_value_users')).toBe('id: number | null; name: string | null')
    await expectAccepted('s72_value_users', ['id', 'name'])
    const found = await nullsOf({ 's72_null_users()': 'name', 's72_value_users()': 'name' })
    expect(Object.values(found)).toEqual([true, false])
  }, 120_000)

  it('F6: a domain chain is followed to its row however long it is: the name of the function is none of its attributes', async () => {
    // the function is named as an attribute of the row, which is NULL in the body. Nine domains are one link more than the
    // eight the printer followed; the control, with eight, always was one whole datum
    const attributes = 'id: number | null; s72_name: string | null; s72_near: string | null'
    expect(rowOf('s72_name')).toBe(attributes)
    expect(rowOf('s72_near')).toBe(attributes)
    const found = await nullsOf({ 's72_name()': 's72_name', 's72_near()': 's72_near' })
    expect(Object.values(found)).toEqual([true, true])
    // the control: `id` is an attribute of the row at either depth, and declaring it is valid
    for (const fn of ['s72_name', 's72_near']) await expectAccepted(fn, ['id'])
  }, 180_000)
})
