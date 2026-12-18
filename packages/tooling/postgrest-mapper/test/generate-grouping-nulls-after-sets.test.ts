import { Client } from 'pg'
import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'

// The NULLs of a grouping's sets and the ones made after them: a NULL an outer join makes after the sets that a COALESCE
// has a value for, a filter on a column the sets omit, a CASE and a COALESCE over an argument a cast function converts, a
// CASE-made key that every set keeps, and a named projection of a matched LEFT JOIN over a grouping that keeps some of its
// columns. The functions are those of migration 62 (`s62_*`), over its table; the cast function that is called for NULL
// is the one of migration 59. A grouped output is refused only where it reads an item that a set omits (c24a): every
// other NULL of a set, whatever a COALESCE, a CASE, a filter or a join does to it, is a declarable limit, and the rows
// are run to say which functions have a NULL in the field.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const FUNCTIONS = [
  's62_join_after_sets_value',
  's62_join_after_sets_null',
  's62_where_status_case',
  's62_where_status_coalesce',
  's62_where_status_null',
  's62_where_none',
  's62_case_converted_arm',
  's62_coalesce_converted_arm',
  's62_case_same_type_arm',
  's62_coalesce_same_type_arm',
  's62_case_key_kept',
  's62_case_key_kept_star',
  's62_case_key_stored',
  's62_case_key_fallback',
  's62_named_keys_kept',
  's62_named_rollup_kept',
  's62_named_keys_unmatched',
  's62_named_rollup_omitted',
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

describe('the NULLs of the sets, read after the grouping (c23c: F2, F3, F5, F6, F7)', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)
  const rowOf = (fn: string): string => plannedRow(plain.text, `f|public|${fn}|*`)

  // the functions whose rows have a NULL in the field, and the output reads an item that a set omits
  const refused = [
    // F7, the control: no filter says the join matched, and the match gives no value to the column a set omits
    ['s62_named_keys_unmatched', { k: '' }],
  ] as const
  // the rows have a NULL in the field, and no refusal says so: a COALESCE, a CASE, a filter or a join over the sets is
  // nullable and declarable (c24a accepted limit)
  const limits = [
    // F2, the control: a NULL fallback leaves the grand total NULL
    ['s62_join_after_sets_null', { k: '' }],
    // F3, the controls: the filter keeps the grand total, or there is none
    ['s62_where_status_null', { k: '' }],
    ['s62_where_none', { k: '' }],
    // F5, the controls: the arguments are of one type, so nothing converts a NULL into a value
    ['s62_case_same_type_arm', { k: '' }],
    ['s62_coalesce_same_type_arm', { k: '' }],
    // F6: the NULL group of a key has no `c` in its subtotal, and the key is NULL there
    ['s62_case_key_kept', { k: '' }],
    ['s62_case_key_kept_star', { k: '' }],
    // F7, the control: the match gives no value to the column a set omits
    ['s62_named_rollup_omitted', { k: '' }],
  ] as const
  // every row has a value, where the verdict is no more than a NULL that may not be made (so the field is declared)
  const kept = [
    // F2: the join gives the grand total a value, in the row where the CASE has none
    ['s62_join_after_sets_value', { k: '' }],
    // F3: the filter removes the grand total, the only set that omits the status
    ['s62_where_status_case', { k: '' }],
    ['s62_where_status_coalesce', { k: '' }],
    // F5: the cast function gives the NULL of the grand total a value
    ['s62_case_converted_arm', { k: '' }],
    ['s62_coalesce_converted_arm', { k: '' }],
    // F6, the control: the NULLs of the key are those of a stored column
    ['s62_case_key_stored', { k: '' }],
    // F7: the sets keep the columns of the match and the filter says it matched, which a grouping with sets proves nothing
    // of (c24a): nullable, and declarable
    ['s62_named_keys_kept', { k: '' }],
    ['s62_named_rollup_kept', { k: '' }],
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

  // the functions whose rows the planner proves have a value, with no declaration
  const proven = [
    // F6, the control: a value in every row next to the NULL group
    ['s62_case_key_fallback', 'k: string'],
  ] as const

  it('proves the rows of a function whose fallback is a value, and nothing of a matched join over sets', () => {
    for (const [fn, row] of proven) expect([fn, rowOf(fn)]).toEqual([fn, row])
    // a named projection of a matched join has no recovery through a grouping with sets (c24a)
    for (const fn of [
      's62_named_keys_kept',
      's62_named_rollup_kept',
      's62_named_keys_unmatched',
      's62_named_rollup_omitted',
    ])
      expect([fn, rowOf(fn)]).toEqual([fn, 'k: number | null'])
  })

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
      for (const [fn] of proven) expect([fn, await hasNull(fn, 'k')]).toEqual([fn, false])
    } finally {
      await client.end()
    }
  }, 60_000)
})
