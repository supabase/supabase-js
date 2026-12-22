import { Client } from 'pg'
import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'

// The tenth conformance round of the routine descriptor (migration 88, `s88_*`). Each case has the rows PostgreSQL
// returns, what the generator publishes for the call, and the declaration it takes or refuses, with its control.
//
// Two sides of the tracer are at stake. The proof side (F1, F2) says a column is never NULL only where it is the
// expression it names: a column the tracer cannot place is as nullable as it was. The refusal side (F3-F8) is an
// underapproximation: a NULL the query makes is evidence only where the tracer has established the row that has it, the
// condition that gives it, the conversion that keeps it and the other NULLs of that row. What it has not established it
// withholds, and the controls keep every NULL that stands established.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const FUNCTIONS = [
  's88_cte_search',
  's88_cte_cycle',
  's88_cte_plain',
  's88_name_cast_chain',
  's88_name_alias',
  's88_name_single_cast',
  's88_join_count',
  's88_join_limit',
  's88_join_table',
  's88_join_lateral',
  's88_join_on_data',
  's88_union_like_join',
  's88_union_one_column',
  's88_union_fallback_table',
  's88_filter_probe',
  's88_filter_not_null',
  's88_filter_join_not_null',
  's88_filter_is_null',
  's88_filter_or',
  's88_filter_keeps',
  's88_filter_not_null_keeps',
  's88_case_count_table',
  's88_case_count_scalar',
  's88_case_key_table',
  's88_case_tag_table',
  's88_intersect_columns',
  's88_except_same',
  's88_except_top',
  's88_except_keeps',
  's88_distinct_on',
  's88_srf_column',
  's88_distinct_plain',
  's88_srf_constant',
  's88_distinct_on_null',
  's88_srf_column_keeps',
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

/** The entry printed for the planned call of `name` */
function entryOf(text: string, name: string): string {
  const start = text.indexOf(`'f|public|${name}|*': {`)
  expect(start).toBeGreaterThanOrEqual(0)
  return text.slice(start, text.indexOf('\n    }', start))
}

/** The row the planned call of `name` returns, as printed: `v: string | null` */
function rowOf(text: string, name: string): string {
  const row = /row: (?:PgrstObject<\{ (.*?) \}>|(.*))\n/.exec(entryOf(text, name))
  expect(row).not.toBeNull()
  return (row![1] ?? row![2])!.trim()
}

/** The `Returns` the generator publishes for `name` in `Database['public']['Functions']` */
function returnsOf(text: string, name: string): string {
  const m = new RegExp(`\\n\\s+${name}: \\{\\n[\\s\\S]*?\\n\\s+(?:SetofOptions|\\}\\n)`).exec(text)
  expect(m).not.toBeNull()
  return m![0]
}

/** The refusals of a declaration of `signature` */
const refusals = (r: GenerateDeclarationsResult, signature: string): string[] =>
  r.diagnostics
    .filter((d) => d.code === DiagnosticCode.OverridesConflict)
    .map((d) => String(d.messageText))
    .filter((m) => m.includes(`'${signature}'`))

/** `field` is a column of the table the function returns, or `'*'` for the value of a scalar one */
const declaring = (fns: Record<string, string>): string => `export type Overrides = {
  functions: {
${Object.entries(fns)
  .map(
    ([signature, field]) =>
      `    'public.${signature}()': { returns: ${
        field === '*' ? '{ nullable: false }' : `{ fields: { ${field}: { nullable: false } } }`
      }, reason: 'r' },\n`
  )
  .join('')}  }
}
`

// a refused declaration spoils the file: nothing of it is applied. Every declaration of a group is made together, so a
// group has no refusal at all, or says which one it refused
const NEVER_NULL: Record<string, string> = {
  s88_join_count: 'n',
  s88_join_limit: 'v',
  s88_union_like_join: 'v',
  s88_union_one_column: 'v',
  s88_filter_probe: 'v',
  s88_filter_not_null: 'v',
  s88_filter_join_not_null: 'v',
  s88_filter_is_null: 'v',
  s88_filter_or: 'v',
  s88_case_count_table: 'v',
  s88_case_count_scalar: '*',
  s88_case_key_table: 'v',
  s88_intersect_columns: 'v',
  s88_except_same: 'v',
  s88_except_top: 'n',
  s88_distinct_on: 'v',
  s88_srf_column: 'v',
}
const NULL_RETURNED: Record<string, string> = {
  s88_join_table: 'v',
  s88_join_lateral: 'v',
  s88_union_fallback_table: 'v',
  s88_filter_keeps: 'v',
  s88_filter_not_null_keeps: 'v',
  s88_except_keeps: 'v',
  s88_distinct_plain: 'v',
}
// the documented missed refusals: PostgreSQL returns the NULL, and the generator accepts the declaration that there is none
const MISSED: Record<string, string> = {
  s88_join_on_data: 'v',
  s88_case_tag_table: 'v',
  s88_distinct_on_null: 'v',
  s88_srf_column_keeps: 'v',
  s88_srf_constant: 'v',
}

let plain: GenerateDeclarationsResult
let valid: GenerateDeclarationsResult
let refused: GenerateDeclarationsResult
let missed: GenerateDeclarationsResult
beforeAll(async () => {
  plain = await run('export type Overrides = {}\n')
  valid = await run(declaring(NEVER_NULL))
  refused = await run(declaring(NULL_RETURNED))
  missed = await run(declaring(MISSED))
}, 480_000)

let db: Client
beforeAll(async () => {
  db = new Client({ connectionString: await stackDbUrl() })
  await db.connect()
}, 60_000)
afterAll(async () => {
  await db.end()
})

// no ORDER BY anywhere: the rows are compared as a set, the NULL last
const order = (a: unknown, b: unknown): number =>
  a === b ? 0 : a === null ? 1 : b === null ? -1 : String(a) < String(b) ? -1 : 1

/** The column `column` of the rows of `select * from public.<fn>()`, in no order */
async function values(fn: string, column = 'v'): Promise<unknown[]> {
  const result = await db.query<Record<string, unknown>>(`select * from public.${fn}()`)
  return result.rows.map((r) => r[column]).sort(order)
}

/** The value of the scalar function `fn` */
async function scalar(fn: string): Promise<unknown> {
  return (await db.query<{ v: unknown }>(`select public.${fn}() as v`)).rows[0]!.v
}

/** The values of `fn` while `table` has no row (the change is rolled back) */
async function emptied(table: string, fn: string): Promise<unknown[]> {
  await db.query('begin')
  try {
    await db.query(`delete from public.${table}`)
    return await values(fn)
  } finally {
    await db.query('rollback')
  }
}

describe('F1: a recursive CTE with SEARCH or CYCLE has columns the tracer does not count', () => {
  const CLAUSED = ['s88_cte_search', 's88_cte_cycle']

  it('returns the NULL of the column that follows the ones the clause adds', async () => {
    for (const fn of CLAUSED) expect(await values(fn)).toEqual(['x', null, null])
    expect(await values('s88_cte_plain')).toEqual(['ok', 'ok', 'x'])
  })

  it('publishes the field as nullable in the call and in `Returns`', () => {
    for (const fn of CLAUSED) {
      expect(rowOf(plain.text, fn)).toBe('v: string | null')
      expect(returnsOf(plain.text, fn)).toContain('v: string | null')
    }
  })

  it('proves the field where the CTE has no clause (control)', () => {
    expect(rowOf(plain.text, 's88_cte_plain')).toBe('v: string')
  })
})

describe('F2: a derived column is the expression PostgreSQL names it for', () => {
  it('returns the NULL: an outer cast renames the value of an inner one', async () => {
    expect(await values('s88_name_cast_chain')).toEqual(['x', null])
    expect(await values('s88_name_alias')).toEqual(['ok', 'x'])
    expect(await values('s88_name_single_cast')).toEqual(['ok', 'x'])
  })

  it('publishes the field as nullable in the call and in `Returns`', () => {
    expect(rowOf(plain.text, 's88_name_cast_chain')).toBe('v: string | null')
    expect(returnsOf(plain.text, 's88_name_cast_chain')).toContain('v: string | null')
  })

  it('proves the field where the name is an alias or the name of a single cast (controls)', () => {
    expect(rowOf(plain.text, 's88_name_alias')).toBe('v: string')
    expect(rowOf(plain.text, 's88_name_single_cast')).toBe('v: string')
  })
})

describe('F3: a preserved row is NULL-extended only where the other side can have no match', () => {
  it('returns no NULL: the other side has a row for every one', async () => {
    expect((await values('s88_join_count', 'n')).map(Number)).toEqual([1, 2])
    expect(await values('s88_join_limit')).toEqual(['b', 'b'])
  })

  it('accepts the declaration that the field is never NULL', () => {
    expect(refusals(valid, 'public.s88_join_count()')).toEqual([])
    expect(refusals(valid, 'public.s88_join_limit()')).toEqual([])
  })

  // a filtered list of refusals could stay green while an unrelated error suppresses the whole file: the group has no
  // diagnostic at all, and each of its declarations is applied
  it('accepts every valid declaration of the group with no diagnostic at all, and applies each', () => {
    expect(valid.diagnostics).toEqual([])
    for (const [fn, field] of Object.entries(NEVER_NULL)) {
      const row = rowOf(valid.text, fn)
      const printed = field === '*' ? row : row.split('; ').find((c) => c.startsWith(`${field}: `))
      expect([fn, printed]).not.toEqual([fn, undefined])
      expect([fn, printed]).not.toEqual([fn, expect.stringContaining('| null')])
    }
  })

  // the table has no row in some state, and every owner is then NULL-extended: a side that can be empty keeps the NULL
  it('does not refuse it where the other side reads a table, which has no row in some state (missed refusals)', async () => {
    expect(await emptied('s74_item', 's88_join_table')).toEqual([null, null])
    expect(await values('s88_join_lateral')).toContain(null)
    // missed refusals (outside the refusal grammar): the certifier reads no join and no stored relation
    expect(refusals(refused, 'public.s88_join_table()')).toEqual([])
    expect(refusals(refused, 'public.s88_join_lateral()')).toEqual([])
  })

  // a precision loss, accepted: the other side is one row, and the owner `2` does not match the condition, so the NULL
  // is returned. A condition that reads the data does not establish that it fails for a row
  it('does not refuse the declaration where only the join condition fails for a row (missed refusal)', async () => {
    expect(await values('s88_join_on_data')).toEqual(['b', null])
    expect(refusals(missed, 'public.s88_join_on_data()')).toEqual([])
  })
})

describe('F4: the NULL of a partial row combines with another NULL only where one row has both', () => {
  it('returns no NULL: the fallback joins the row whose label is NULL', async () => {
    expect(await values('s88_union_like_join')).toEqual(['b', 'one'])
    expect(await values('s88_union_one_column')).toEqual(['a', 'b'])
  })

  it('accepts the declaration that the field is never NULL', () => {
    expect(refusals(valid, 'public.s88_union_like_join()')).toEqual([])
    expect(refusals(valid, 'public.s88_union_one_column()')).toEqual([])
  })

  it('does not refuse it where the fallback reads a table that has no row in some state (missed refusal)', async () => {
    expect(await values('s88_union_fallback_table')).toEqual(['a', 'b'])
    expect(await emptied('s74_item', 's88_union_fallback_table')).toEqual(['a', null])
    // missed refusal (outside the refusal grammar): the statement reads a stored relation
    expect(refusals(refused, 'public.s88_union_fallback_table()')).toEqual([])
  })
})

describe('F5: a filter keeps a row by the evidence its columns carried before it', () => {
  const FILTERED = [
    's88_filter_probe',
    's88_filter_not_null',
    's88_filter_join_not_null',
    's88_filter_is_null',
    's88_filter_or',
  ]

  it('returns no NULL: the filter removes the row that has it', async () => {
    for (const fn of ['s88_filter_probe', 's88_filter_join_not_null', 's88_filter_or']) {
      expect(await values(fn)).toEqual(['b'])
    }
    for (const fn of ['s88_filter_not_null', 's88_filter_is_null']) {
      expect(await values(fn)).toEqual(['ok'])
    }
  })

  it('accepts the declaration that the field is never NULL', () => {
    for (const fn of FILTERED) expect(refusals(valid, `public.${fn}()`)).toEqual([])
  })

  it('does not refuse it where the filter keeps the row that has the NULL (missed refusals)', async () => {
    expect(await values('s88_filter_keeps')).toEqual(['b', 'b', null])
    expect(await values('s88_filter_not_null_keeps')).toEqual(['b', 'b', null])
    // missed refusals (outside the refusal grammar): the certifier reads no filter
    expect(refusals(refused, 'public.s88_filter_keeps()')).toEqual([])
    expect(refusals(refused, 'public.s88_filter_not_null_keeps()')).toEqual([])
  })
})

describe('F6: a CASE with no ELSE is a NULL of the query only where a row takes no branch', () => {
  it('returns the one value, which is not NULL: the condition holds for every row', async () => {
    expect(await values('s88_case_count_table')).toEqual(['ok'])
    expect(await scalar('s88_case_count_scalar')).toBe('ok')
    expect(await values('s88_case_key_table')).toEqual(['ok', 'ok'])
  })

  it('accepts the declaration that the value is never NULL, in the table and in the scalar', () => {
    expect(refusals(valid, 'public.s88_case_count_table()')).toEqual([])
    expect(refusals(valid, 'public.s88_case_count_scalar()')).toEqual([])
    expect(refusals(valid, 'public.s88_case_key_table()')).toEqual([])
  })

  // a precision loss, accepted: the item with no tag takes no branch and the value is NULL, but the tracer does not
  // establish which branch a row takes, however much its condition reads the data: a NULL that a CASE makes is withheld
  it('does not refuse the declaration where the condition fails for an item (missed refusal)', async () => {
    expect(await values('s88_case_tag_table')).toEqual(['ok', null])
    expect(refusals(missed, 'public.s88_case_tag_table()')).toEqual([])
  })
})

describe('F7: an intersection or a difference keeps a row by its whole tuple', () => {
  it('returns no row of the set operation, so no NULL', async () => {
    expect(await values('s88_intersect_columns')).toEqual(['x'])
    expect(await values('s88_except_same')).toEqual(['x'])
    expect(await values('s88_except_top', 'n')).toEqual([])
  })

  it('accepts the declaration that the field is never NULL', () => {
    expect(refusals(valid, 'public.s88_intersect_columns()')).toEqual([])
    expect(refusals(valid, 'public.s88_except_same()')).toEqual([])
    expect(refusals(valid, 'public.s88_except_top()')).toEqual([])
  })

  // the difference of the NULL row and a column that is never NULL is the NULL row: a tuple the right arm cannot have
  it('does not refuse it where the difference keeps the NULL row (missed refusal)', async () => {
    expect(await values('s88_except_keeps')).toEqual(['x', null])
    // missed refusal (outside the refusal grammar): the certifier reads no EXCEPT
    expect(refusals(refused, 'public.s88_except_keeps()')).toEqual([])
  })
})

describe('F8: DISTINCT ON and a set-returning call select among the rows that carry a NULL', () => {
  it('returns no NULL: the group keeps its first row, the NULL row generates none', async () => {
    expect(await values('s88_distinct_on')).toEqual(['ok', 'x'])
    expect(await values('s88_srf_column')).toEqual(['ok'])
  })

  it('accepts the declaration that the field is never NULL', () => {
    expect(refusals(valid, 'public.s88_distinct_on()')).toEqual([])
    expect(refusals(valid, 'public.s88_srf_column()')).toEqual([])
  })

  it('does not refuse it where DISTINCT keeps the NULL (missed refusal)', async () => {
    expect(await values('s88_distinct_plain')).toEqual(['ok', 'x', null])
    // missed refusal (outside the refusal grammar): the certifier reads no DISTINCT
    expect(refusals(refused, 'public.s88_distinct_plain()')).toEqual([])
  })

  // precision losses, accepted: the NULL row is the group's first, or generates a row of the series (of any bounds, for
  // a call is a set the tracer cannot tell from a function that returns one value). Neither is established, so neither
  // declaration is refused
  it('does not refuse the declaration where the NULL row is selected or generates a row (missed refusals)', async () => {
    expect(await values('s88_distinct_on_null')).toEqual(['x', null])
    expect(await values('s88_srf_column_keeps')).toEqual(['ok', null])
    expect(await values('s88_srf_constant')).toEqual(['ok', 'ok', null, null])
    expect(refusals(missed, 'public.s88_distinct_on_null()')).toEqual([])
    expect(refusals(missed, 'public.s88_srf_column_keeps()')).toEqual([])
    expect(refusals(missed, 'public.s88_srf_constant()')).toEqual([])
  })
})
