import { Client } from 'pg'
import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'

// Three defects of the NULL tracer, with the rows PostgreSQL returns for each: the functions are those of migration 73
// (`s73_*`). A test that fails today is marked `it.failing` and names the finding of the redesign review (F1, F2, F4):
// it passes once the finding is fixed, and the marker is then removed. The controls beside it pass today and must keep
// passing: they are what a fix must not give up. The functions of migration 75 (`s75_*`) are the consumption modes of a
// result and the cases of d1 section 4.3, 4.4 and 4.6: each is pinned as it is today with the rows it returns, and only
// where today's answer breaks the error direction (a proof of what can be NULL, a refusal of a declaration that is true)
// is the answer marked `it.failing`. An honest unknown is pinned as the type it is; a declaration that is false and
// accepted is a missed refusal the redesign owes nobody, and no test requires its outcome. The marker of a finding asserts
// a generation that succeeds with no diagnostic and the declared type, and what must hold for the marker to mean anything
// (the plain type, the planned call) is asserted by a test of its own, outside the expected failure.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'

const FUNCTIONS = [
  's73_distinct_user_equality',
  's73_distinct_builtin',
  's73_child_labels',
  's73_required_child_labels',
  's73_scalar_first_row',
  's73_scalar_first_null',
  's73_table_all_rows',
  's75_setof_all_rows',
  's75_setof_empty',
  's75_scalar_empty',
  's75_lateral_whole_row_all',
  's75_cte_two_aliases',
  's75_cte_one_alias',
  's75_coalesce_full_join',
  's75_coalesce_full_join_nullable_key',
  's75_intersect_tuples',
  's75_intersect_common_null_tuple',
  's75_subquery_no_row',
  's75_subquery_two_rows',
  's75_unequal_srfs',
  's75_equal_srfs',
]
const SOURCE = FUNCTIONS.map((f) => `supabase.rpc('${f}')`).join('\n') + '\n'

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

/** What the planned call of `name` returns per row, as printed: `repo_name: string | null`, or `number | null` */
function rowOf(text: string, name: string): string {
  const key = `f|public|${name}|*`
  const start = text.indexOf(`'${key}': {`)
  expect(start).toBeGreaterThanOrEqual(0)
  const entry = text.slice(start, text.indexOf('\n    }', start))
  const row = /row: (?:PgrstObject<\{ (.*?) \}>|(.*))\n/.exec(entry)
  expect(row).not.toBeNull()
  return (row![1] ?? row![2])!.trim()
}

/** The messages of the diagnostics that refuse a declaration, those of `signature` only */
const refusals = (r: GenerateDeclarationsResult, signature: string): string[] =>
  r.diagnostics
    .filter((d) => d.code === DiagnosticCode.OverridesConflict)
    .map((d) => String(d.messageText))
    .filter((m) => m.includes(`'${signature}'`))

// a refused declaration spoils the file: nothing of it is applied. Each declaration is generated alone
const column = (key: string): string => `export type Overrides = {
  columns: { '${key}': { read: { nullable: false }, reason: 'r' } }
}
`
const returns = (signature: string, returns: string): string => `export type Overrides = {
  functions: { '${signature}': { returns: ${returns}, reason: 'r' } }
}
`
/** `returns: { fields: { <field>: { nullable: false } } }` */
const field = (signature: string, name: string): string =>
  returns(signature, `{ fields: { ${name}: { nullable: false } } }`)

let plain: GenerateDeclarationsResult
let storedLabel: GenerateDeclarationsResult
let firstRow: GenerateDeclarationsResult
let firstNull: GenerateDeclarationsResult
let allRows: GenerateDeclarationsResult
let setofAll: GenerateDeclarationsResult
let setofEmpty: GenerateDeclarationsResult
let cteIdA: GenerateDeclarationsResult
let cteIdB: GenerateDeclarationsResult
let fullJoin: GenerateDeclarationsResult
let fullJoinNullKey: GenerateDeclarationsResult
let intersectA: GenerateDeclarationsResult
let intersectCommonA: GenerateDeclarationsResult
beforeAll(async () => {
  plain = await run('export type Overrides = {}\n')
  storedLabel = await run(column('public.s73_parent.label'))
  firstRow = await run(returns('public.s73_scalar_first_row()', '{ nullable: false }'))
  firstNull = await run(returns('public.s73_scalar_first_null()', '{ nullable: false }'))
  allRows = await run(
    returns('public.s73_table_all_rows()', '{ fields: { x: { nullable: false } } }')
  )
  setofAll = await run(returns('public.s75_setof_all_rows()', '{ nullable: false }'))
  setofEmpty = await run(returns('public.s75_setof_empty()', '{ nullable: false }'))
  cteIdA = await run(field('public.s75_cte_two_aliases()', 'id_a'))
  cteIdB = await run(field('public.s75_cte_two_aliases()', 'id_b'))
  fullJoin = await run(field('public.s75_coalesce_full_join()', 'id'))
  fullJoinNullKey = await run(field('public.s75_coalesce_full_join_nullable_key()', 'id'))
  intersectA = await run(field('public.s75_intersect_tuples()', 'a'))
  intersectCommonA = await run(field('public.s75_intersect_common_null_tuple()', 'a'))
}, 900_000)

/** The values of `column` in the rows of `select * from public.<fn>()`, with the number of rows */
async function execute(fn: string, column: string): Promise<{ rows: number; nulls: number }> {
  const client = new Client({ connectionString: await stackDbUrl() })
  await client.connect()
  try {
    const { rows } = await client.query<Record<string, unknown>>(`select * from public.${fn}()`)
    return { rows: rows.length, nulls: rows.filter((r) => r[column] === null).length }
  } finally {
    await client.end()
  }
}

/** The rows of `select * from public.<call>`, every column as the driver returns it */
async function rowsOf(call: string): Promise<Record<string, unknown>[]> {
  const client = new Client({ connectionString: await stackDbUrl() })
  await client.connect()
  try {
    return (await client.query<Record<string, unknown>>(`select * from public.${call}`)).rows
  } finally {
    await client.end()
  }
}

/** The elements of a set-returning function of one scalar, in the order it returns them */
async function elementsOf(fn: string): Promise<unknown[]> {
  return (await rowsOf(`${fn}() as t(x)`)).map((r) => r.x)
}

/** The value of the scalar function `fn`, or the SQLSTATE of the error it raises */
async function valueOf(fn: string): Promise<unknown> {
  const client = new Client({ connectionString: await stackDbUrl() })
  await client.connect()
  try {
    return (await client.query<{ v: unknown }>(`select public.${fn}() as v`)).rows[0]!.v
  } catch (e) {
    return { sqlstate: (e as { code?: string }).code }
  } finally {
    await client.end()
  }
}

describe('F1: IS DISTINCT FROM calls the equality operator of the type', () => {
  it('returns NULL where a user operator does, for two values that are not NULL', async () => {
    expect(await execute('s73_distinct_user_equality', 'differs')).toEqual({ rows: 1, nulls: 1 })
    expect(await execute('s73_distinct_builtin', 'differs')).toEqual({ rows: 1, nulls: 0 })
  })

  it('keeps the proof of the builtin operators (control)', () => {
    expect(rowOf(plain.text, 's73_distinct_builtin')).toBe('differs: boolean')
  })

  it.failing('F1: does not prove a user equality operator true or false', () => {
    expect(rowOf(plain.text, 's73_distinct_user_equality')).toBe('differs: boolean | null')
  })
})

describe('F2: a declaration about a stored column removes that column, not the NULL of a join', () => {
  it('returns the NULL of the join (a NULL key is legal), and none where every child has a parent', async () => {
    expect(await execute('s73_child_labels', 'label')).toEqual({ rows: 2, nulls: 1 })
    expect(await execute('s73_required_child_labels', 'label')).toEqual({ rows: 2, nulls: 0 })
  })

  it('keeps both NULLs without the declaration (control)', () => {
    expect(rowOf(plain.text, 's73_child_labels')).toBe('label: string | null')
    expect(rowOf(plain.text, 's73_required_child_labels')).toBe('label: string | null')
  })

  it('applies the declaration where nothing but the stored column makes the NULL (control)', () => {
    expect(storedLabel.diagnostics).toEqual([])
    expect(rowOf(storedLabel.text, 's73_required_child_labels')).toBe('label: string')
  })

  it.failing('F2: keeps the NULL of the left join through a nullable foreign key', () => {
    expect(rowOf(storedLabel.text, 's73_child_labels')).toBe('label: string | null')
  })
})

describe('F4: a scalar SQL function returns the first row of its query', () => {
  it('returns 1, a NULL where the NULL is the first row, and the NULL row where the function is a set', async () => {
    const client = new Client({ connectionString: await stackDbUrl() })
    await client.connect()
    try {
      const value = async (fn: string): Promise<unknown> =>
        (await client.query<{ v: unknown }>(`select public.${fn}() as v`)).rows[0]!.v
      expect(await value('s73_scalar_first_row')).toBe(1)
      expect(await value('s73_scalar_first_null')).toBeNull()
    } finally {
      await client.end()
    }
    expect(await execute('s73_table_all_rows', 'x')).toEqual({ rows: 2, nulls: 1 })
  })

  it('refuses the declaration where the first row is NULL, and where the set has a NULL row (controls)', () => {
    expect(refusals(firstNull, 'public.s73_scalar_first_null()')).toHaveLength(1)
    expect(refusals(allRows, 'public.s73_table_all_rows()')).toHaveLength(1)
  })

  it('plans the call, with a nullable result, in the plain run and in the run that declares it', () => {
    expect(rowOf(plain.text, 's73_scalar_first_row')).toBe('number | null')
    expect(rowOf(firstRow.text, 's73_scalar_first_row')).not.toBe('')
  })

  it.failing(
    'F4: accepts nullable: false for a scalar whose first row is not NULL, and types it number',
    () => {
      expect(firstRow.diagnostics).toEqual([])
      expect(rowOf(firstRow.text, 's73_scalar_first_row')).toBe('number')
    }
  )
})

describe('F5 (consumption): a set of scalars is judged per element, not as a scalar or as a table', () => {
  it('returns both elements, in the order of the body, the second NULL; the table returns the same rows', async () => {
    expect(await elementsOf('s75_setof_all_rows')).toEqual([1, null])
    expect(await elementsOf('s73_table_all_rows')).toEqual([1, null])
  })

  it('types the element nullable, as the table is (control)', () => {
    expect(rowOf(plain.text, 's75_setof_all_rows')).toBe('number | null')
    expect(rowOf(plain.text, 's73_table_all_rows')).toBe('x: number | null')
  })

  it('refuses nullable: false for the set of scalars, as for the table (control)', () => {
    expect(refusals(setofAll, 'public.s75_setof_all_rows()')).toHaveLength(1)
    expect(refusals(allRows, 'public.s73_table_all_rows()')).toHaveLength(1)
  })

  it('proves no NULL element in a set that has no element, and says so redundantly (control)', async () => {
    expect(await elementsOf('s75_setof_empty')).toEqual([])
    expect(rowOf(plain.text, 's75_setof_empty')).toBe('number')
    expect(setofEmpty.diagnostics).toEqual([])
  })
})

describe('4.3: outer-join evidence crosses a lateral subquery, and one alias of a CTE is not another', () => {
  it('returns the NULL row of the join through the lateral subquery, whole, when no filter says it matched', async () => {
    expect(await rowsOf('s75_lateral_whole_row_all()')).toEqual([
      { id: 1, s71_label: 'Ada' },
      { id: null, s71_label: null },
    ])
    // an honest unknown today; the declaration of its fields is false, a missed refusal the tracer owes nothing for. The
    // redesign should refuse it (the join's miss is certain): the filtered twin is s72_lateral_whole_row
    expect(rowOf(plain.text, 's75_lateral_whole_row_all')).toBe(
      'id: number | null; s71_label: string | null'
    )
  })

  it('returns a NULL for the alias nothing filters, and none for the alias the filter reads', async () => {
    const rows = await rowsOf('s75_cte_two_aliases()')
    expect(rows).toEqual([
      { id_a: 1, id_b: 1 },
      { id_a: 1, id_b: null },
    ])
    expect(rowOf(plain.text, 's75_cte_two_aliases')).toBe('id_a: number; id_b: number | null')
    expect(await rowsOf('s75_cte_one_alias()')).toEqual([{ id_a: 1 }, { id_a: 1 }])
    expect(rowOf(plain.text, 's75_cte_one_alias')).toBe('id_a: number')
  })

  it('accepts nullable: false for the filtered alias, and refuses it for the other (controls)', () => {
    expect(cteIdA.diagnostics).toEqual([])
    expect(refusals(cteIdB, 'public.s75_cte_two_aliases()')).toHaveLength(1)
  })
})

describe('4.4: two NULLs a row never has together', () => {
  it('has a value in every row of a COALESCE over the two sides of a FULL JOIN of keys that are not NULL', async () => {
    expect((await rowsOf('s75_coalesce_full_join()')).map((r) => r.id).sort()).toEqual([1, 2, 3])
    // the tracer cannot prove it: the honest type
    expect(rowOf(plain.text, 's75_coalesce_full_join')).toBe('id: number | null')
    expect(rowOf(fullJoin.text, 's75_coalesce_full_join')).not.toBe('')
  })

  it.failing('4.4: accepts nullable: false for it, and types the column number', () => {
    expect(fullJoin.diagnostics).toEqual([])
    expect(rowOf(fullJoin.text, 's75_coalesce_full_join')).toBe('id: number')
  })

  it('has a NULL where a key of the FULL JOIN can be NULL, and refuses the declaration (control)', async () => {
    expect((await rowsOf('s75_coalesce_full_join_nullable_key()')).map((r) => r.id)).toContain(null)
    expect(refusals(fullJoinNullKey, 'public.s75_coalesce_full_join_nullable_key()')).toHaveLength(
      1
    )
  })

  it('keeps one row of an INTERSECT whose arms are NULL in `a` in different tuples, so no NULL', async () => {
    expect(await rowsOf('s75_intersect_tuples()')).toEqual([{ a: 7, b: 0 }])
    expect(rowOf(plain.text, 's75_intersect_tuples')).toBe('a: number | null; b: number')
    expect(rowOf(intersectA.text, 's75_intersect_tuples')).not.toBe('')
  })

  it.failing('4.4: accepts nullable: false for `a` of that INTERSECT, and types it number', () => {
    expect(intersectA.diagnostics).toEqual([])
    expect(rowOf(intersectA.text, 's75_intersect_tuples')).toBe('a: number; b: number')
  })

  it('keeps the NULL tuple both arms hold, and refuses the declaration (control)', async () => {
    expect(await rowsOf('s75_intersect_common_null_tuple()')).toEqual([{ a: null, b: 1 }])
    expect(refusals(intersectCommonA, 'public.s75_intersect_common_null_tuple()')).toHaveLength(1)
  })
})

describe('4.6: the rows a result is sure to have', () => {
  it('is NULL for a scalar function that finds no row, and nullable in the plain type', async () => {
    expect(await valueOf('s75_scalar_empty')).toBeNull()
    expect(rowOf(plain.text, 's75_scalar_empty')).toBe('number | null')
  })

  it('is NULL for a scalar subquery with no row, an error (21000) for one with two, never the second one', async () => {
    expect(await rowsOf('s75_subquery_no_row()')).toEqual([{ n: null }])
    expect(rowOf(plain.text, 's75_subquery_no_row')).toBe('n: number | null')
    expect(await valueOf('s75_subquery_two_rows')).toEqual({ sqlstate: '21000' })
    // a call that never returns a row has no NULL one: `n: number` is provable, an honest unknown today
    expect(rowOf(plain.text, 's75_subquery_two_rows')).toBe('n: number | null')
  })

  it('pads the shorter set-returning function with NULL, and nothing where they are of one length', async () => {
    expect(await rowsOf('s75_unequal_srfs()')).toEqual([
      { a: 1, b: 1 },
      { a: 2, b: 2 },
      { a: null, b: 3 },
    ])
    expect(await rowsOf('s75_equal_srfs()')).toEqual([
      { a: 1, b: 4 },
      { a: 2, b: 5 },
      { a: 3, b: 6 },
    ])
    // both are unknowns today: for the unequal pair that is the truth (`a` is NULL in the last row), for the equal pair a
    // precision loss the redesign should prove
    expect(rowOf(plain.text, 's75_unequal_srfs')).toBe('a: number | null; b: number | null')
    expect(rowOf(plain.text, 's75_equal_srfs')).toBe('a: number | null; b: number | null')
  })
})
