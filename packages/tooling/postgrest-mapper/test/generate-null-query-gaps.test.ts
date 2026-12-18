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
// crosses a type conversion, and what a USING column of two types is.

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

  it('refuses the declaration that removes it', async () => {
    const refused = await run(`export type Overrides = {
  functions: {
${declare('s35_case_mixed_types', { v: '' })}  }
}
`)
    const messages = conflicts(refused)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatch(/'v'.*CASE without an ELSE/)
  }, 360_000)
})

describe('a declaration over these NULLs', () => {
  it('is refused where the query makes the NULL, and accepted where the data does', async () => {
    const refused = await run(`export type Overrides = {
  functions: {
${declare('s31_case_rows', { label: '', flag: '' })}  }
}
`)
    const messages = conflicts(refused)
    expect(messages).toHaveLength(2)
    for (const field of ['label', 'flag'])
      expect(
        messages.filter((m) => m.includes(`'${field}'`) && /CASE without an ELSE/.test(m))
      ).toHaveLength(1)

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
      ['s54_coalesce_one_case', { label: '' }],
      ['s54_union_null_arm', { label: '' }],
      ['s54_values_null_row', { label: '' }],
      ['s57_intersect_always_null', { label: '' }],
      ['s59_intersect_text_null', { k: '' }],
      ['s61_except_converting_marker', { k: '' }],
      ['s61_intersect_untyped_null', { k: '' }],
      // c26a: I, J. A NULL row of the type of the parameters, a literal a CTE settled to text and arrays of two integer
      // types
      ['s68_values_null_and_int_param', { k: '' }, 'integer'],
      ['s68_values_null_and_user_params', { k: '' }, 'public.bytea'],
      ['s68_union_settled_literal', { k: '' }],
      ['s68_union_array_widening', { k: '' }],
      // c27: the marker of an unmatched row is NULL until a cast the tracer does not read gives it a value, and a CASE
      // with no ELSE is NULL for the rows it does not name when its output type is its own
      ['s69_except_array_marker', { k: '' }],
      ['s69_case_to_varbits', { k: '' }],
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

  it('refuses the declarations that remove a NULL the query makes', async () => {
    const result = await run(`export type Overrides = {
  functions: {
${refused.map(([fn, fields, args]) => declare(fn, fields, args)).join('')}  }
}
`)
    const messages = conflicts(result)
    for (const [fn, , args = ''] of refused)
      expect([fn, messages.filter((m) => m.includes(`'public.${fn}(${args})'`)).length]).toEqual([
        fn,
        1,
      ])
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
      for (const [fn, fields] of refused)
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

  it('takes a nullable: false declaration over any column of the boundary, and refuses it for a plain GROUP BY CASE', async () => {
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
    // the negative control: the CASE with no ELSE of a plain GROUP BY is the query's NULL
    const refused = await run(`export type Overrides = {
  functions: {
${declare('s68_plain_case_without_else', { k: '' })}  }
}
`)
    const messages = conflicts(refused)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatch(/'k'.*CASE without an ELSE/)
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

    const refused = await run(`export type Overrides = {
  functions: {
${declare('s68_using_converted_marker', { k: '' })}  }
}
`)
    const messages = conflicts(refused)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatch(/'k'.*nullable side of a LEFT JOIN/)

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
