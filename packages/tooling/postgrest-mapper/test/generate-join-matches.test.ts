import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject } from './support/project'

// A LEFT JOIN makes the columns of its nullable side NULL for a row that finds no match, unless the schema proves it
// finds one: the ON clause equates every column of a foreign key that is validated and not deferrable, the columns are
// NOT NULL, and the table the key points at is read plainly and has no row security. The tables are those of migration
// 29 (`s29_*`): in a schema the API does not expose, which the catalog has because an exposed view selects from it.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'

/** Every function of the migration that has a field to read, called once */
const FUNCTIONS = [
  's29_repo_names',
  's29_repo_names_right',
  's29_pair_names',
  's29_after_inner_join',
  's29_aliased_columns',
  's29_nullable_key',
  's29_unvalidated_key',
  's29_deferrable_key',
  's29_guarded_key',
  's29_extra_conjunct',
  's29_other_column',
  's29_view_side',
  's29_subquery_side',
  's29_one_of_two',
  's29_after_outer_join',
  's30_cross_join_one_alias',
  's30_split_aliases',
  's30_self_join_subquery',
  's31_two_rows_one_column',
  's31_one_row_twice',
  's31_partitioned_parent',
  's31_only_parent',
  's31_partition_child',
]
const SOURCE = `
supabase.rpc('s29_repo_names', { p: 1 })
${FUNCTIONS.slice(1)
  .map((f) => `supabase.rpc('${f}')`)
  .join('\n')}
`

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

const messages = (r: GenerateDeclarationsResult): string[] =>
  r.diagnostics
    .filter((d) => d.code === DiagnosticCode.OverridesConflict)
    .map((d) => String(d.messageText))

const claim = (signature: string): string => `export type Overrides = {
  functions: {
    '${signature}': { returns: { fields: { repo_name: { nullable: false } } }, reason: 'r' },
  }
}
`

describe('a LEFT JOIN on a foreign key that always matches', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)

  const rowOf = (name: string): string => plannedRow(plain.text, `f|public|${name}|*`)

  it.each([
    ['a key of one column', 's29_repo_names'],
    ['a RIGHT JOIN, the operands the other way round', 's29_repo_names_right'],
    ['a key of two columns, both equated, in any order', 's29_pair_names'],
    ['a preserved side an inner join before it left whole', 's29_after_inner_join'],
    ['a table read through column aliases', 's29_aliased_columns'],
    [
      'a key of two columns read from one alias of a table that is also joined to itself',
      's30_cross_join_one_alias',
    ],
    ['a column equated twice from one row', 's31_one_row_twice'],
    ['a partitioned referenced table read whole', 's31_partitioned_parent'],
  ])('does not NULL-extend the table of %s', (_name, fn) => {
    expect(rowOf(fn)).toBe('repo_name: string')
  })

  it.each([
    ['a foreign key column that can be NULL', 's29_nullable_key'],
    ['a key that is not validated', 's29_unvalidated_key'],
    ['a key that is deferrable', 's29_deferrable_key'],
    ['a referenced table with row security', 's29_guarded_key'],
    ['an ON clause with one more condition', 's29_extra_conjunct'],
    ['an ON clause that is no foreign key', 's29_other_column'],
    ['a view over the referenced table', 's29_view_side'],
    ['a subquery over the referenced table', 's29_subquery_side'],
    ['a key of two columns with one of them equated', 's29_one_of_two'],
    ['a column an earlier LEFT JOIN made NULL', 's29_after_outer_join'],
    ['a key of two columns read from two aliases of the table', 's30_split_aliases'],
    [
      'a key of two columns read from a subquery that joins the table to itself',
      's30_self_join_subquery',
    ],
    ['a column equated twice from two rows of the table', 's31_two_rows_one_column'],
    ['a partitioned referenced table read with ONLY', 's31_only_parent'],
    ['one partition of the referenced table', 's31_partition_child'],
  ])('keeps the NULL of the nullable side for %s', (_name, fn) => {
    expect(rowOf(fn)).toBe('repo_name: string | null')
  })

  it('accepts the declaration of what it now proves, as redundant', async () => {
    const r = await run(claim('public.s29_repo_names(bigint)'))
    expect(r.diagnostics).toEqual([])
    expect(r.warnings).toEqual([
      expect.stringMatching(/'repo_name' says what the generator already proves/),
    ])
  }, 180_000)

  it.each([
    ['public.s29_nullable_key()'],
    ['public.s29_unvalidated_key()'],
    ['public.s29_deferrable_key()'],
    ['public.s29_guarded_key()'],
    ['public.s29_extra_conjunct()'],
    ['public.s29_view_side()'],
    ['public.s29_one_of_two()'],
    ['public.s29_after_outer_join()'],
  ])(
    'still refuses nullable: false for %s',
    async (signature) => {
      const r = await run(claim(signature))
      expect(messages(r)).toEqual([
        expect.stringMatching(
          /'repo_name' NULL whatever the data holds \(nullable side of a LEFT JOIN\)/
        ),
      ])
    },
    180_000
  )
})
