import { Client } from 'pg'
import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'

// The ninth conformance round of the routine descriptor (migration 87, `s87_*`). Each case has the rows PostgreSQL
// returns, what the generator publishes for the call, and the declaration it takes or refuses, with its control.
//
// The refusal side of the tracer is an underapproximation: a NULL the query makes is evidence only where the tracer has
// established the row that has it, the condition that gives it, and the conversion that keeps it. What it has not
// established it withholds, and the column stays as nullable as it was. The cases below are such withholdings, and the
// controls keep every NULL that stands established.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const FUNCTIONS = [
  's87_alias_width',
  's87_star_composite',
  's87_values_star_composite',
  's87_values_star_relation',
  's87_filter_interval',
  's87_filter_interval_direct',
  's87_filter_interval_none',
  's87_filter_other_side',
  's87_union_partial_row',
  's87_values_partial_row',
  's87_union_partial_row_func',
  's87_union_both_null',
  's87_case_const_table',
  's87_case_const_scalar',
  's87_case_const_text',
  's87_case_data_table',
  's87_case_data_scalar',
  's87_target_srf',
  's87_where_false',
  's87_tablesample',
  's87_matview',
  's87_intersect_empty',
  's87_intersect_tuples',
  's87_intersect_same_tuple',
  's87_empty_survivor',
  's87_ordered_scalar',
  's87_scalar_null',
  's87_using_filter',
  's87_using_preserved',
  's87_composite_first',
  's87_composite_null',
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
  s87_filter_interval: 'v',
  s87_filter_interval_direct: 'v',
  s87_union_partial_row: 'v',
  s87_values_partial_row: 'v',
  s87_union_partial_row_func: 'v',
  s87_case_const_table: 'v',
  s87_case_const_scalar: '*',
  s87_case_const_text: 'v',
  s87_target_srf: 'v',
  s87_where_false: 'v',
  s87_tablesample: 'v',
  s87_matview: 'v',
  s87_intersect_empty: 'v',
  s87_intersect_tuples: 'v',
  s87_ordered_scalar: '*',
  s87_using_filter: 'v',
}
const NULL_RETURNED: Record<string, string> = {
  s87_filter_interval_none: 'v',
  s87_filter_other_side: 'v',
  s87_union_both_null: 'v',
  s87_case_data_table: 'v',
  s87_empty_survivor: 'v',
  s87_scalar_null: '*',
  s87_using_preserved: 'v',
  s87_composite_null: 'v',
}

let plain: GenerateDeclarationsResult
let valid: GenerateDeclarationsResult
let refused: GenerateDeclarationsResult
let caseData: GenerateDeclarationsResult
let sameTuple: GenerateDeclarationsResult
let composite: GenerateDeclarationsResult
beforeAll(async () => {
  plain = await run('export type Overrides = {}\n')
  valid = await run(declaring(NEVER_NULL))
  refused = await run(declaring(NULL_RETURNED))
  caseData = await run(declaring({ s87_case_data_scalar: '*' }))
  sameTuple = await run(declaring({ s87_intersect_same_tuple: 'v' }))
  composite = await run(declaring({ s87_composite_first: 'v' }))
}, 480_000)

let db: Client
beforeAll(async () => {
  db = new Client({ connectionString: await stackDbUrl() })
  await db.connect()
}, 60_000)
afterAll(async () => {
  await db.end()
})

/** The rows of `select * from public.<fn>()`, in no order the query decides: by their values, the NULL last */
async function rows(fn: string): Promise<Record<string, unknown>[]> {
  const key = (r: Record<string, unknown>): string =>
    Object.values(r)
      .map((v) => (v === null ? '\uffff' : String(v)))
      .join('\u0000')
  return (await db.query<Record<string, unknown>>(`select * from public.${fn}()`)).rows.sort(
    (a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)
  )
}

/** The value of the scalar function `fn` */
async function scalar(fn: string): Promise<unknown> {
  return (await db.query<{ v: unknown }>(`select public.${fn}() as v`)).rows[0]!.v
}

describe('F1: a position the tracer cannot count is no position it proves', () => {
  const POSITIONAL = [
    's87_alias_width',
    's87_star_composite',
    's87_values_star_composite',
    's87_values_star_relation',
  ]

  it('returns the NULL of the second field: `f(v)` renames one column of two, a composite star is its attributes', async () => {
    for (const fn of POSITIONAL) expect((await rows(fn)).map((r) => r.v)).toContain(null)
  })

  it('publishes the field as nullable in the call and in `Returns`, where the tracer cannot count the columns', () => {
    for (const fn of POSITIONAL) {
      expect(rowOf(plain.text, fn)).toBe('v: string | null')
      expect(returnsOf(plain.text, fn)).toContain('v: string | null')
    }
  })
})

describe('F2: a filter that reads a column whose type the tracer does not read removes no NULL it cannot name', () => {
  it('returns no NULL label: the comparison removes the NULL-extended row', async () => {
    expect((await rows('s87_filter_interval')).map((r) => r.v)).toEqual(['b', 'x'])
    expect((await rows('s87_filter_interval_direct')).map((r) => r.v)).toEqual(['b'])
  })

  it('accepts the declaration that the field is never NULL', () => {
    expect(refusals(valid, 'public.s87_filter_interval()')).toEqual([])
    expect(refusals(valid, 'public.s87_filter_interval_direct()')).toEqual([])
  })

  // the table has no row in some state, and the join then gives the label NULL: a filter that removes nothing of it, or
  // does not read it, leaves the NULL
  it('does not refuse it where no filter reads the nullable side (missed refusal)', () => {
    // missed refusal (outside the refusal grammar): the statement joins a stored relation
    expect(refusals(refused, 'public.s87_filter_interval_none()')).toEqual([])
  })

  // precision loss (round 9 F5): a filter that reads only the columns of a VALUES list selects among rows no data
  // changes, and the tracer does not evaluate it (`WHERE l.n = 1` over `(VALUES (1))` may remove every row), so it
  // withholds the NULL of the join. A missed refusal, accepted: the contrived filter over constants
  it('does not refuse it where the filter reads only a VALUES list (missed refusal)', () => {
    expect(refusals(refused, 'public.s87_filter_other_side()')).toEqual([])
  })
})

describe('F3: a column that lost its NULL evidence does not make the NULL of another unconditional', () => {
  it('returns no NULL: the fallback joins the row whose label is NULL', async () => {
    for (const fn of [
      's87_union_partial_row',
      's87_values_partial_row',
      's87_union_partial_row_func',
    ])
      expect((await rows(fn)).map((r) => r.v)).toEqual(['a', 'b'])
  })

  it('accepts the declaration that the field is never NULL', () => {
    for (const fn of [
      's87_union_partial_row',
      's87_values_partial_row',
      's87_union_partial_row_func',
    ])
      expect(refusals(valid, `public.${fn}()`)).toEqual([])
  })

  it('does not refuse it where one row of the union has both NULLs (missed refusal)', async () => {
    expect((await rows('s87_union_both_null')).map((r) => r.v)).toEqual(['a', null])
    // missed refusal (outside the refusal grammar): the union reads a stored relation, under a COALESCE
    expect(refusals(refused, 'public.s87_union_both_null()')).toEqual([])
  })
})

describe('F4: a CASE with no ELSE is a NULL of the query only where its condition reads the data', () => {
  it('returns the one value, which is not NULL, where the condition is a constant', async () => {
    expect((await rows('s87_case_const_table')).map((r) => r.v)).toEqual(['ok'])
    expect((await rows('s87_case_const_text')).map((r) => r.v)).toEqual(['ok'])
    expect(await scalar('s87_case_const_scalar')).toBe('ok')
  })

  it('accepts the declaration that the value is never NULL, in the table and in the scalar', () => {
    expect(refusals(valid, 'public.s87_case_const_table()')).toEqual([])
    expect(refusals(valid, 'public.s87_case_const_scalar()')).toEqual([])
    expect(refusals(valid, 'public.s87_case_const_text()')).toEqual([])
  })

  // precision loss (round 9 F6): a CASE with no ELSE gives NULL in the rows that take no branch, and whether a row does is
  // the data's choice: the tracer withholds the NULL of every CASE, however its condition reads the data, so the
  // declaration is not refused. A missed refusal, accepted
  it('does not refuse it where the condition reads the data, and an item takes no branch (missed refusal)', async () => {
    expect((await rows('s87_case_data_table')).map((r) => r.v)).toEqual(['x', null])
    expect(refusals(refused, 'public.s87_case_data_table()')).toEqual([])
  })

  // a precision loss, accepted: the scalar consumes the first row (F6), so the NULL of a CASE that some rows have is no
  // NULL of the value: its first row is the item whose tag is `x`, which takes no branch, and the value is NULL. The
  // refusal the first-row model of slice 3 recovers
  it('does not refuse the scalar whose first row is the NULL of a CASE (missed refusal)', async () => {
    expect(await scalar('s87_case_data_scalar')).toBeNull()
    expect(refusals(caseData, 'public.s87_case_data_scalar()')).toEqual([])
  })
})

describe('F5: an input that returns no row contributes no NULL', () => {
  const EMPTY = [
    's87_target_srf',
    's87_where_false',
    's87_tablesample',
    's87_matview',
    's87_intersect_empty',
  ]

  it('returns the one value of the other arm', async () => {
    for (const fn of EMPTY) expect((await rows(fn)).map((r) => r.v)).toEqual(['x'])
    expect(await rows('s87_intersect_tuples')).toEqual([{ v: 'x', n: 0 }])
  })

  it('accepts the declaration that the field is never NULL', () => {
    for (const fn of [...EMPTY, 's87_intersect_tuples'])
      expect(refusals(valid, `public.${fn}()`)).toEqual([])
  })

  it('does not refuse it where an arm that nothing empties returns its NULL (missed refusal)', async () => {
    expect((await rows('s87_empty_survivor')).map((r) => r.v)).toEqual(['x', null])
    // missed refusal (outside the refusal grammar): the first arm casts to a domain, and the others read FROM lists
    expect(refusals(refused, 'public.s87_empty_survivor()')).toEqual([])
  })

  // a precision loss, accepted: two arms of an INTERSECT meet in a row where one of the columns they share is a stored
  // column or both can be NULL (`meets`); two constants that happen to be equal are no such column, and the tracer does
  // not compare them. The intersection is the NULL row, and the declaration that the field is never NULL is not refused
  it('does not refuse the intersection of two equal rows of constants (missed refusal)', async () => {
    expect(await rows('s87_intersect_same_tuple')).toEqual([
      { v: 'x', n: 0 },
      { v: null, n: 1 },
    ])
    expect(refusals(sameTuple, 'public.s87_intersect_same_tuple()')).toEqual([])
  })
})

describe('F6: a scalar function returns the first row of its query', () => {
  it('returns the first row, which the ORDER BY makes `x`', async () => {
    expect(await scalar('s87_ordered_scalar')).toBe('x')
  })

  it('accepts the declaration that the value is never NULL', () => {
    expect(refusals(valid, 'public.s87_ordered_scalar()')).toEqual([])
  })

  it('refuses it where every row of the query is the NULL (control)', async () => {
    expect(await scalar('s87_scalar_null')).toBeNull()
    expect(refusals(refused, 'public.s87_scalar_null()')).toHaveLength(1)
  })
})

describe('a join that equates the columns it merges rejects the rows an outer join NULL-extended', () => {
  it("returns the one row where the merged column is the nullable side's, and the NULL row where it is not", async () => {
    expect((await rows('s87_using_filter')).map((r) => r.v)).toEqual(['x'])
    const kept = (await rows('s87_using_preserved')).map((r) => r.v)
    expect(kept).toHaveLength(2)
    expect(kept).toContain(null)
  })

  it('accepts the declaration that the field is never NULL', () => {
    expect(refusals(valid, 'public.s87_using_filter()')).toEqual([])
  })

  // precision loss (round 9 F3): the NULL of an outer join is evidence only where the other side may be empty (reads a
  // table or a function) and the ON is what makes it NULL. Where the other side is a VALUES list the match is decided by
  // constants that the tracer does not evaluate (`r.k2 = a.k` over two lists), so the NULL is withheld. A missed
  // refusal, accepted: the contrived join over constants
  it("does not refuse it where the merged column is the preserved side's (missed refusal)", () => {
    expect(refusals(refused, 'public.s87_using_preserved()')).toEqual([])
  })
})

describe('a function that returns one row type returns the first row of its query', () => {
  it('returns the first row, which has no NULL', async () => {
    expect(await rows('s87_composite_first')).toEqual([{ v: 'x', n: 1 }])
  })

  // the second arm is a row the function never returns: the NULL of a row of the query is the field's only where that
  // row is the first, so only a NULL that every row has is told. A missed refusal, accepted: the NULL of the first row
  it('does not refuse the declaration that the field is never NULL', () => {
    expect(refusals(composite, 'public.s87_composite_first()')).toEqual([])
  })

  it('refuses it where every row of the query has the NULL (control)', async () => {
    expect(await rows('s87_composite_null')).toEqual([{ v: null, n: 1 }])
    expect(refusals(refused, 'public.s87_composite_null()')).toHaveLength(1)
  })
})
