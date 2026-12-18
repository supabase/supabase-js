import { Client } from 'pg'
import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'

// What the sets of a grouping make a NULL of, read the way a column reads them: an output is refused where it reads an item
// some set leaves out (directly, through a conversion that keeps NULL, or through a strict operator), and everything else
// the sets and the filters above them do is a NULL that may be made, which a declaration may remove. The functions are those
// of migration 64 (`s64_*`), over the tables of migrations 61 and 62, and each one is run: a declaration is refused where
// the rows of the function have a NULL in the field, and accepted where they have none; a miss is an accepted limit, named
// where the rows have a NULL.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const FUNCTIONS = [
  's64_using_mixed_type',
  's64_case_else_after_filter',
  's64_join_over_sets_filter',
  's64_named_rollup_set_filter',
  's64_coalesce_null_converted',
  's64_case_null_converted',
  's64_except_removes_total',
  's64_union_three_arms',
  's64_typmod_identity_double',
  's64_typmod_identity_single',
  's64_having_over_sets',
  's64_filter_on_grouping',
  's64_omitted_item',
  's64_omitted_item_operator',
  's64_omitted_item_cast',
  's64_coalesce_over_omitted',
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

const declare = (fn: string): string =>
  `    'public.${fn}()': { returns: { fields: { k: { nullable: false } } }, reason: 'r' },\n`

/** The `name: type` pairs of a printed planned row */
function fieldsOf(row: string): Record<string, string> {
  return Object.fromEntries(
    row.split('; ').map((field) => {
      const colon = field.indexOf(': ')
      return [field.slice(0, colon), field.slice(colon + 2)]
    })
  )
}

describe('the NULLs of the sets of a grouping, by what the column reads', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)
  const fieldOf = (fn: string, field = 'k'): string =>
    fieldsOf(plannedRow(plain.text, `f|public|${fn}|*`))[field]!

  const overrides = (fns: readonly string[]): string => `export type Overrides = {
  functions: {
${fns.map(declare).join('')}  }
}
`

  // the rows have a NULL in the field, and the declaration is refused
  const refused = [
    // the item itself, through a strict operator, and through a conversion that keeps NULL: the grand total omits `id`
    's64_omitted_item',
    's64_omitted_item_operator',
    's64_omitted_item_cast',
    // B24 F7: the NULL of an absent ELSE is the CASE's own, and no filter on the sets removes it
    's64_case_else_after_filter',
    // B24 F5: the NULL of the first arm is the query's, and the resolved array type keeps it through the next arm
    's64_union_three_arms',
  ]
  // the rows have no NULL in the field, and the declaration is accepted
  const accepted = [
    // B24 F9: a filter on the sets that proves the join matched, and a filter on a column of the sets
    's64_join_over_sets_filter',
    's64_named_rollup_set_filter',
    // B24 F3: a typed NULL that a cast function that is called for NULL converts to a value
    's64_coalesce_null_converted',
    's64_case_null_converted',
    // B24 F4: the EXCEPT removes the grand total, and the join's copy of the NULL is gone with it
    's64_except_removes_total',
    // a HAVING of the grouping SELECT and a filter on `grouping()` remove the sets that omit the item
    's64_having_over_sets',
    's64_filter_on_grouping',
  ]
  // the rows have a NULL in the field, and the declaration is accepted: an accepted limit (a COALESCE over the items is a NULL
  // that may be made, with no refusal)
  const limits = ['s64_coalesce_over_omitted']
  // the planner proves the field non-null with no declaration (B24 F2: both casts to `numeric(12, 2)` are one item)
  const proven = ['s64_typmod_identity_double', 's64_typmod_identity_single']
  // the planner proves nothing, and the rows have a NULL (B24 F1: `id` is the `numeric` that PostgreSQL merges, not `r.id`)
  const unproven = ['s64_using_mixed_type']

  it('refuses the declarations that remove a NULL the query makes', async () => {
    const result = await run(overrides(refused))
    const messages = conflicts(result)
    expect(messages).toHaveLength(refused.length)
    for (const fn of refused)
      expect(messages.filter((m) => m.includes(`'public.${fn}()'`))).toHaveLength(1)
  }, 360_000)

  it('accepts the declarations of NULLs the query does not make, and the limits', async () => {
    const result = await run(overrides([...accepted, ...limits]))
    expect(result.diagnostics).toEqual([])
    for (const fn of [...accepted, ...limits]) {
      const before = fieldOf(fn)
      expect([fn, before]).toEqual([fn, expect.stringMatching(/ \| null$/)])
      expect([fn, fieldsOf(plannedRow(result.text, `f|public|${fn}|*`)).k]).toEqual([
        fn,
        before.replace(/ \| null$/, ''),
      ])
    }
  }, 360_000)

  it('proves a column that every set keeps, whichever way its casts are spelled', () => {
    for (const fn of proven)
      expect([fn, fieldOf(fn)]).toEqual([fn, expect.not.stringMatching(/null/)])
  })

  it('proves nothing for a column that a rolled-up item of another type may stand for', () => {
    for (const fn of unproven)
      expect([fn, fieldOf(fn)]).toEqual([fn, expect.stringMatching(/ \| null$/)])
  })

  it('the verdicts are the rows: a refused function runs with a NULL in the field, an accepted one with none', async () => {
    const client = new Client({ connectionString: await stackDbUrl() })
    await client.connect()
    try {
      const hasNull = async (fn: string): Promise<boolean> => {
        const { rows } = await client.query<Record<string, unknown>>(`select * from public.${fn}()`)
        expect(rows.length).toBeGreaterThan(0)
        return rows.some((row) => row.k === null)
      }
      for (const fn of [...refused, ...limits, ...unproven])
        expect([fn, await hasNull(fn)]).toEqual([fn, true])
      for (const fn of [...accepted, ...proven])
        expect([fn, await hasNull(fn)]).toEqual([fn, false])
    } finally {
      await client.end()
    }
  }, 60_000)
})
