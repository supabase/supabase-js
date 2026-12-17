import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject } from './support/project'

// A NULL the query makes itself is no declaration's to remove, through a `*` under grouping sets, a CASE with no ELSE
// under a strict operator or NOT; a stored nullable column of a LEFT JOIN's table that a WHERE rejects NULL for proves
// the join matched. The functions are those of migration 31 (`s31_*`), over the tables of migrations 20 and 28.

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
    const messages = conflicts(refused)
    expect(messages).toHaveLength(2)
    expect(
      messages.filter((m) => m.includes("'id'") && /grouping column under GROUPING SETS/.test(m))
    ).toHaveLength(1)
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

  it('F5: a non-null grouped output says the join matched, and recovers the column every set keeps', async () => {
    expect(rowOf('s39_star_matched_by_omitted')).toBe('id: number; bio: string')
    // the controls: the original counterexamples stay as they were
    expect(rowOf('s35_star_rollup_matched')).toBe('id: number | null; bio: string')
    expect(rowOf('s35_star_kept_matched')).toBe('id: number; bio: string | null')
    const refused = await run(`export type Overrides = {
  functions: {
${declare('s35_star_rollup_matched', { id: '' })}  }
}
`)
    expect(conflicts(refused)).toEqual([
      expect.stringMatching(/grouping column under GROUPING SETS/),
    ])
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
    expect(conflicts(kept)).toEqual([])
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
    expect(conflicts(kept)).toEqual([])
  }, 360_000)
})
