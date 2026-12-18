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
supabase.rpc('s59_named_projection_unmatched')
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

/** The `name: type` pairs of a printed planned row */
function fieldsOf(row: string): Record<string, string> {
  return Object.fromEntries(
    row.split('; ').map((f) => [f.slice(0, f.indexOf(': ')), f.slice(f.indexOf(': ') + 2)])
  )
}

const claimLabel = (signature: string): string => `export type Overrides = {
  functions: {
    '${signature}': { returns: { fields: { label: { nullable: false } } }, reason: 'r' },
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
    'refuses nullable: false for %s: a legal state makes the join miss',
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

  // The joins below find a row in every legal state, but the tracer proves a match only where a plain table is read with
  // the whole key equated. That leaves the NULL in the type (an unknown, kept by the test above), and an unknown is never
  // evidence: a declaration that says what PostgreSQL guarantees is no contradiction.
  //  - s29_one_of_two: the key (org_id, repo_id) is validated and not deferrable, so every connection has a pair row,
  //    and the one column the ON clause equates (org_id) is the same in that row (the check of ri_triggers.c).
  //  - s29_view_side, s29_subquery_side: the view and the subquery are the referenced table, row for row.
  //  - s59_matched.n: the rows of `g` with a NULL `c` (the grouping set (a, b)) satisfy the ON clause of every row of
  //    `s59_items`, and `g` has them whenever `s59_items` has a row. The join never NULL-extends, `n` is a count.
  // A marker asserts a generation with no diagnostic and the type the declaration gives. Its setup is a test of its own:
  // the declaration is generated, the call is planned, and the type without the declaration is the nullable one.
  describe('F5: a join that always matches', () => {
    const SIGNATURES = [
      'public.s29_one_of_two()',
      'public.s29_view_side()',
      'public.s29_subquery_side()',
    ]
    const callOf = (signature: string): string => `f|public|${signature.slice(7, -2)}|*`
    let declared: Record<string, GenerateDeclarationsResult>
    let declaredN: GenerateDeclarationsResult
    beforeAll(async () => {
      declared = {}
      for (const signature of SIGNATURES) declared[signature] = await run(claim(signature))
      declaredN = await run(claimColumn('public.s59_matched.n'))
    }, 900_000)

    it.each(SIGNATURES)(
      'plans %s with a nullable repo_name, with and without the declaration',
      (signature) => {
        expect(fieldsOf(plannedRow(plain.text, callOf(signature)))).toEqual({
          repo_name: 'string | null',
        })
        expect(plannedRow(declared[signature]!.text, callOf(signature))).not.toBe('')
      }
    )

    it.failing.each(SIGNATURES)(
      'F5: accepts nullable: false for %s, whose join always matches, and types repo_name string',
      (signature) => {
        const r = declared[signature]!
        expect(r.diagnostics).toEqual([])
        expect(fieldsOf(plannedRow(r.text, callOf(signature)))).toEqual({ repo_name: 'string' })
      }
    )

    it('plans the read of s59_matched with the four columns nullable, with and without the declaration', () => {
      const key = 'r|public|s59_matched|a, b, c, n'
      expect(fieldsOf(plannedRow(plain.text, key))).toEqual({
        a: 'string | null',
        b: 'string | null',
        c: 'string | null',
        n: 'number | null',
      })
      expect(plannedRow(declaredN.text, key)).not.toBe('')
    })

    it.failing(
      'F5: accepts nullable: false for the count of s59_matched, and types n number',
      () => {
        expect(declaredN.diagnostics).toEqual([])
        expect(
          fieldsOf(plannedRow(declaredN.text, 'r|public|s59_matched|a, b, c, n'))
        ).toMatchObject({
          n: 'number',
        })
      }
    )
  })

  // The columns a, b and c of `s59_matched` hold the NULLs of the grouping sets and of the CASEs, which are inside the
  // opaque boundary of a grouping set. Their declarations are false, and refusing them (the tracer does, on the join's
  // witness, which cannot make a NULL here) is an unsupported refusal: a missed one is a documented miss, and no
  // conforming tracer owes it. Nothing below requires a refusal or an acceptance of them: the plain types and the rows
  // are what is asserted. The positive control of a refusal over this shape is s59_named_projection_unmatched: the row
  // of `s59_items` whose status is NULL cannot match, so its three COALESCE arguments are NULL in one row.
  it('types a, b and c of s59_matched nullable, as the rows have a NULL in each, and n has none', async () => {
    const key = 'r|public|s59_matched|a, b, c, n'
    expect(fieldsOf(plannedRow(plain.text, key))).toMatchObject({
      a: 'string | null',
      b: 'string | null',
      c: 'string | null',
    })
    const client = new Client({ connectionString: await stackDbUrl() })
    await client.connect()
    try {
      const { rows } = await client.query<Record<string, unknown>>(
        'select * from public.s59_matched'
      )
      expect(rows.length).toBeGreaterThan(0)
      for (const c of ['a', 'b', 'c'])
        expect([c, rows.some((r) => r[c] === null)]).toEqual([c, true])
      expect(rows.some((r) => r.n === null)).toBe(false)
    } finally {
      await client.end()
    }
  }, 60_000)

  it('refuses nullable: false for s59_named_projection_unmatched: the unmatched row has no label (control)', async () => {
    const r = await run(claimLabel('public.s59_named_projection_unmatched()'))
    expect(messages(r)).toEqual([
      expect.stringMatching(
        /'label' NULL whatever the data holds \(nullable side of a LEFT JOIN\)/
      ),
    ])
    const client = new Client({ connectionString: await stackDbUrl() })
    await client.connect()
    try {
      const { rows } = await client.query<{ label: string | null }>(
        'select label from public.s59_named_projection_unmatched()'
      )
      expect(rows.some((row) => row.label === null)).toBe(true)
    } finally {
      await client.end()
    }
  }, 180_000)

  it('executes as the verdicts say: the joins find a row, the ones refused have a NULL row in a legal state', async () => {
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
      // the refusals: a legal state has the NULL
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
