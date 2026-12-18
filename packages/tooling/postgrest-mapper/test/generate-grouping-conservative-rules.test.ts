import { Client } from 'pg'
import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'

// The conservative rules of the grouping model, one function of migration 66 (`s66_*`, and `s67_*` of migration 67) per case, each one run: two grouping
// items are one only when their trees are equal (no cast is dropped, so an item that differs in a cast is of unknown identity,
// and neither a proof nor a refusal follows from it); a grouping NULL refuses a declaration only on a path no filter, join,
// HAVING, LIMIT, DISTINCT, set operation, aggregate or set-returning function is on (anything else withholds the refusal: an accepted limit); and a
// conversion keeps a NULL where PostgreSQL does. A declaration is refused where the rows of the function have a NULL in the
// field and accepted where they have none; a miss is an accepted limit, named where the rows have a NULL.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const FUNCTIONS = [
  's66_union_literal_domain',
  's66_union_literal_domain_same_tree',
  's66_int_to_bit_typmod',
  's66_int_to_bit_same_tree',
  's66_using_unchanged_side',
  's66_using_converted_filter',
  's66_having_above_grouping',
  's66_outer_join_on_grouping',
  's66_using_join_on_grouping',
  's66_join_null_in_operator',
  's66_projection_two_origins',
  's66_lateral_projection',
  's66_exists_filter_over_sets',
  's66_union_arm_over_sets',
  's66_order_by_over_sets',
  's66_textual_three_arms',
  's66_coalesce_array_elements',
  's66_values_converted_null',
  's66_output_converted_null',
  's67_srf_projection_over_sets',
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

describe('the conservative rules of the grouping model', () => {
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
    // the grouping SELECT is the body and an ORDER BY removes no row: the grand total's NULL is the query's
    's66_order_by_over_sets',
    // B25 F9: the first arm's NULL is the NULL of the next, whose `text` and `varchar` resolve to `text` once
    's66_textual_three_arms',
    // B25 F10: the elements of a NULL array are converted, and a NULL array stays NULL
    's66_coalesce_array_elements',
  ]
  // the rows have no NULL in the field, and the declaration is accepted
  const accepted = [
    // B25 F4, F5, F6, F8: a filter, a join, a HAVING or a set operation above the grouping withholds the refusal
    's66_having_above_grouping',
    's66_outer_join_on_grouping',
    's66_using_join_on_grouping',
    's66_join_null_in_operator',
    's66_projection_two_origins',
    's66_lateral_projection',
    's66_union_arm_over_sets',
    // B25 F3: the merged `id` is the unchanged column of a side, which the tracer does not know (a merged column is of
    // unknown identity against either side's): it is no longer refused, and no longer proven (an accepted limit)
    's66_using_unchanged_side',
    // B25 F11: the cast function of migration 59 is called for NULL, in the VALUES rows and in the output coercion
    's66_values_converted_null',
    's66_output_converted_null',
    // a set-returning function in the target list can return no row for the grand total, like a filter (migration 67)
    's67_srf_projection_over_sets',
  ]
  // the rows have a NULL in the field, and the declaration is accepted: an accepted limit (B25 F7: a filter above the
  // grouping withholds the refusal, whether or not it reads the grouping)
  const limits = ['s66_exists_filter_over_sets']
  // the planner proves the field non-null with no declaration
  const proven: [string, string][] = [
    // equal trees are one item, whatever the type of the column: both sets keep it
    ['s66_union_literal_domain_same_tree', 'present'],
    ['s66_int_to_bit_same_tree', 'present'],
    // B25 F3: a merged column that PostgreSQL converts is a column of its own, which a predicate on it proves
    ['s66_using_converted_filter', 'k'],
  ]
  // the planner proves nothing, and the rows have a NULL: an item that differs in a cast is of unknown identity
  const unproven: [string, string][] = [
    // B25 F1: `x::public.s52_tag` is not `x`, as the untyped arm makes `x` a `text`
    ['s66_union_literal_domain', 'present'],
    // B25 F2: `id::pg_catalog."bit"::bit(8)` is not `id::bit(8)`
    ['s66_int_to_bit_typmod', 'present'],
  ]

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

  it('proves a column that every set keeps, and a merged column by its own predicate', () => {
    for (const [fn, field] of proven)
      expect([fn, fieldOf(fn, field)]).toEqual([fn, expect.not.stringMatching(/null/)])
  })

  it('proves nothing for an item that differs from another in a cast', () => {
    for (const [fn, field] of unproven)
      expect([fn, fieldOf(fn, field)]).toEqual([fn, expect.stringMatching(/ \| null$/)])
  })

  it('the verdicts are the rows: a refused function runs with a NULL in the field, an accepted one with none', async () => {
    const client = new Client({ connectionString: await stackDbUrl() })
    await client.connect()
    try {
      const hasNull = async (fn: string, field = 'k'): Promise<boolean> => {
        const { rows } = await client.query<Record<string, unknown>>(`select * from public.${fn}()`)
        expect(rows.length).toBeGreaterThan(0)
        return rows.some((row) => row[field] === null)
      }
      for (const fn of [...refused, ...limits]) expect([fn, await hasNull(fn)]).toEqual([fn, true])
      for (const [fn, field] of unproven) expect([fn, await hasNull(fn, field)]).toEqual([fn, true])
      for (const fn of accepted) expect([fn, await hasNull(fn)]).toEqual([fn, false])
      for (const [fn, field] of proven) expect([fn, await hasNull(fn, field)]).toEqual([fn, false])
    } finally {
      await client.end()
    }
  }, 60_000)
})
