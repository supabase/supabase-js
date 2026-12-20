import { Client } from 'pg'
import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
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
supabase.from('s59_matched').select('a, b, c, n')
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

const claimColumn = (column: string): string => `export type Overrides = {
  columns: {
    '${column}': { read: { nullable: false }, reason: 'r' },
  }
}
`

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
    ['public.s29_after_outer_join()'],
  ])(
    'accepts nullable: false for %s: a legal state makes the join miss (a missed refusal)',
    async (signature) => {
      // missed refusal (outside the refusal grammar): the certifier reads no join, so a NULL the join makes is no
      // certificate. The tracer proves nothing here either, and the declaration narrows the generated type
      const r = await run(claim(signature))
      expect(messages(r)).toEqual([])
      // no diagnostic of any other kind suppresses the file, and the declaration is applied
      expect(r.diagnostics).toEqual([])
      const fn = signature.replace(/^public\./, '').replace(/\(\)$/, '')
      expect(plannedRow(r.text, `f|public|${fn}|*`)).toBe('repo_name: string')
    },
    180_000
  )

  // The three joins below find a row in every legal state, but the tracer proves a match only where a plain table is read
  // with the whole key equated. That leaves the NULL in the type (an unknown, kept by the test above), and an unknown is
  // never evidence: a declaration that says what PostgreSQL guarantees is no contradiction (corrected: valid declaration,
  // which the old tracer refused from the NULL of the join).
  //  - s29_one_of_two: the key (org_id, repo_id) is validated and not deferrable, so every connection has a pair row,
  //    and the one column the ON clause equates (org_id) is the same in that row (the check of ri_triggers.c).
  //  - s29_view_side, s29_subquery_side: the view and the subquery are the referenced table, row for row.
  it.each([
    ['public.s29_one_of_two()'],
    ['public.s29_view_side()'],
    ['public.s29_subquery_side()'],
  ])(
    'F5: does not refuse nullable: false for %s, whose join always matches',
    async (signature) => {
      const r = await run(claim(signature))
      expect(messages(r)).toEqual([])
      // no other diagnostic suppresses the file, and the declaration is applied
      expect(r.diagnostics).toEqual([])
      const fn = signature.replace(/^public\./, '').replace(/\(\)$/, '')
      expect(plannedRow(r.text, `f|public|${fn}|*`)).toBe('repo_name: string')
    },
    180_000
  )

  // `s59_matched.n`: the rows of `g` with a NULL `c` (the grouping set (a, b)) satisfy the ON clause of every row of
  // `s59_items`, and `g` has them whenever `s59_items` has a row. The join never NULL-extends, `n` is a count. The
  // columns a, b and c hold the NULLs of the grouping sets and of the CASEs (not refused any more: missed refusals).
  it('F5: does not refuse nullable: false for the count of s59_matched', async () => {
    const r = await run(claimColumn('public.s59_matched.n'))
    expect(messages(r)).toEqual([])
    expect(r.diagnostics).toEqual([])
    expect(plannedRow(r.text, 'r|public|s59_matched|a, b, c, n')).toMatch(/(^|; )n: number(;|$)/)
  }, 180_000)

  it.each(['a', 'b', 'c'])(
    "accepts nullable: false for s59_matched.%s: its NULL is a grouping set's (a missed refusal)",
    async (c) => {
      // missed refusal (outside the refusal grammar): a view gets no refusal, and a grouping set is no literal
      const r = await run(claimColumn(`public.s59_matched.${c}`))
      expect(messages(r)).toEqual([])
    },
    180_000
  )

  it('executes as the verdicts say: the joins find a row, the ones not proved have a NULL row in a legal state', async () => {
    const client = new Client({ connectionString: await stackDbUrl() })
    await client.connect()
    // every row inserted is rolled back: the tables of the migration are empty, and no other test reads them
    const names = async (fn: string): Promise<(string | null)[]> =>
      (
        await client.query<{ repo_name: string | null }>(`select repo_name from public.${fn}`)
      ).rows.map((r) => r.repo_name)
    try {
      await client.query('BEGIN')
      await client.query(
        `INSERT INTO s29_integrations.s29_repositories VALUES (1, 'r1', 'o'), (2, 'r2', 'o')`
      )
      await client.query(
        `INSERT INTO s29_integrations.s29_connections VALUES (1, 'p1', 1), (2, NULL, 2), (5, 'p5', 1)`
      )
      await client.query(
        `INSERT INTO s29_integrations.s29_pair_repositories VALUES (1, 1, 'a'), (1, 2, 'b'), (2, 1, 'c')`
      )
      await client.query(
        `INSERT INTO s29_integrations.s29_pair_connections VALUES (1, 1, 2), (2, 2, 1)`
      )
      await client.query(
        `INSERT INTO s29_integrations.s29_nullable_connections VALUES (1, 1), (2, NULL)`
      )

      // the proofs and the joins F5 is about: a row for every connection, no NULL
      for (const fn of [
        's29_repo_names(0)',
        's29_repo_names_right()',
        's29_pair_names()',
        's29_after_inner_join()',
        's29_aliased_columns()',
        's29_one_of_two()',
        's29_view_side()',
        's29_subquery_side()',
      ]) {
        const found = await names(fn)
        expect([fn, found.length > 0, found.includes(null)]).toEqual([fn, true, false])
      }
      // the missed refusals: a legal state has the NULL
      for (const fn of [
        's29_nullable_key()',
        's29_extra_conjunct()',
        's29_other_column()',
        's29_after_outer_join()',
      ]) {
        expect([fn, (await names(fn)).includes(null)]).toEqual([fn, true])
      }
      // a deferrable key is checked at the end of the transaction: until then a connection may name no repository
      await client.query('SET CONSTRAINTS ALL DEFERRED')
      await client.query(`INSERT INTO s29_integrations.s29_deferrable_connections VALUES (1, 99)`)
      expect((await names('s29_deferrable_key()')).includes(null)).toBe(true)
    } finally {
      await client.query('ROLLBACK')
      await client.end()
    }
  }, 60_000)
})
