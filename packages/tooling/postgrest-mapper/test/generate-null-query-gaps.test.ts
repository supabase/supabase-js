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
