import { Client } from 'pg'
import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'

// Three defects of the NULL tracer, with the rows PostgreSQL returns for each: the functions are those of migration 73
// (`s73_*`). A test that fails today is marked `it.failing` and names the finding of the redesign review (F1, F2, F4):
// it passes once the finding is fixed, and the marker is then removed. The controls beside it pass today and must keep
// passing: they are what a fix must not give up.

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

let plain: GenerateDeclarationsResult
let storedLabel: GenerateDeclarationsResult
let firstRow: GenerateDeclarationsResult
let firstNull: GenerateDeclarationsResult
let allRows: GenerateDeclarationsResult
// the URL of the stack's database, resolved once with the generations: `supabase status` is a process of its own, and
// a test that spawns it twice (a client and `execute`) outlasts the default 5s timeout on a loaded machine
let dbUrl: string
beforeAll(async () => {
  dbUrl = await stackDbUrl()
  plain = await run('export type Overrides = {}\n')
  storedLabel = await run(column('public.s73_parent.label'))
  firstRow = await run(returns('public.s73_scalar_first_row()', '{ nullable: false }'))
  firstNull = await run(returns('public.s73_scalar_first_null()', '{ nullable: false }'))
  allRows = await run(
    returns('public.s73_table_all_rows()', '{ fields: { x: { nullable: false } } }')
  )
}, 360_000)

/** The values of `column` in the rows of `select * from public.<fn>()`, with the number of rows */
async function execute(fn: string, column: string): Promise<{ rows: number; nulls: number }> {
  const client = new Client({ connectionString: dbUrl })
  await client.connect()
  try {
    const { rows } = await client.query<Record<string, unknown>>(`select * from public.${fn}()`)
    return { rows: rows.length, nulls: rows.filter((r) => r[column] === null).length }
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

  it('F1: does not prove a user equality operator true or false', () => {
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
    const client = new Client({ connectionString: dbUrl })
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

  it('refuses the declaration where the set has a NULL row (control)', () => {
    expect(refusals(allRows, 'public.s73_table_all_rows()')).toHaveLength(1)
  })

  // a precision loss, accepted: a scalar function returns the first row of its query, and the tracer follows neither the
  // order nor which row that is. It tells the NULL of a scalar only where the query makes it in every row
  // (`alwaysNull`), so the NULL that the ORDER BY puts first is a refusal missed, which the first-row model of slice 3
  // recovers. The same rule keeps the declaration of `s73_scalar_first_row` (F4), whose NULL is the second row
  it('does not refuse the declaration where the first row is NULL (missed refusal)', () => {
    expect(refusals(firstNull, 'public.s73_scalar_first_null()')).toEqual([])
  })

  it('F4: does not refuse nullable: false for a scalar whose first row is not NULL', () => {
    expect(refusals(firstRow, 'public.s73_scalar_first_row()')).toEqual([])
  })
})
