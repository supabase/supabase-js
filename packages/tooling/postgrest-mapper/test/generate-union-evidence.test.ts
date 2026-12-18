import { Client } from 'pg'
import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'

// What a UNION proves, and what it makes NULL, once a domain chain of any length no longer hides its common type
// (migration 77, `s77_*`, with the chain and the user equality operator of migrations 73 and 74). Each case has the rows
// PostgreSQL returns, the type the generator publishes and the declaration of the field, and its control.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'

const FUNCTIONS = [
  // the proofs the deep chain gained (migration 74), and the control that stays nullable
  's74_deep_far',
  's74_deep_near',
  's74_deep_set',
  's74_deep_null',
  's77_distinct_union',
  's77_distinct_builtin_union',
  's77_distinct_enum',
  's77_limited_union',
  's77_offset_union',
  's77_fetch_union',
  's77_ordered_union',
  's77_limited_null_first',
  's77_limited_values',
  's77_limited_outer_join',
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

/** What the planned call of `name` returns per row, as printed: `v: string | null`, or `string[]` for a set of scalars */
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

/** An overrides file that declares the field `field` of each function not nullable (a refused one spoils the file) */
const declaring = (fns: Record<string, string>): string => `export type Overrides = {
  functions: {
${Object.entries(fns)
  .map(
    ([signature, field]) =>
      `    'public.${signature}()': { returns: { fields: { ${field}: { nullable: false } } }, reason: 'r' },\n`
  )
  .join('')}  }
}
`

// the declarations that are valid: the rows that PostgreSQL returns have no NULL (or the field is not declared)
const VALID = {
  s77_limited_union: 'v',
  s77_offset_union: 'v',
  s77_fetch_union: 'v',
  s77_limited_values: 'v',
  // the controls: a UNION of a deep chain and a constant, with no NULL arm
  s74_deep_far: 'v',
}
// the declarations that are false: a row has a NULL the declaration says it has not. The NULL here is the query's own
const REFUSED = {
  s77_ordered_union: 'v',
  s74_deep_null: 'v',
}

let plain: GenerateDeclarationsResult
let valid: GenerateDeclarationsResult
let refused: GenerateDeclarationsResult
let unknown: GenerateDeclarationsResult
beforeAll(async () => {
  plain = await run('export type Overrides = {}\n')
  valid = await run(declaring(VALID))
  refused = await run(declaring(REFUSED))
  unknown = await run(declaring({ s77_distinct_union: 'v' }))
}, 480_000)

let db: Client
beforeAll(async () => {
  db = new Client({ connectionString: await stackDbUrl() })
  await db.connect()
})
afterAll(async () => {
  await db.end()
})

/** The values of `column` in the rows of `select * from public.<fn>()`, with the number of rows */
async function execute(fn: string, column: string): Promise<{ rows: number; nulls: number }> {
  const { rows } = await db.query<Record<string, unknown>>(`select * from public.${fn}()`)
  return { rows: rows.length, nulls: rows.filter((r) => r[column] === null).length }
}

describe('IS DISTINCT FROM calls the equality operator of the types it compares', () => {
  it('returns NULL behind a UNION where a user operator does, and never where the operators are the builtin ones', async () => {
    expect(await execute('s77_distinct_union', 'v')).toEqual({ rows: 3, nulls: 1 })
    expect(await execute('s77_distinct_builtin_union', 'v')).toEqual({ rows: 3, nulls: 0 })
    expect(await execute('s77_distinct_enum', 'differs')).toEqual({ rows: 1, nulls: 0 })
  })

  it('publishes the NULL arm of the user operator and keeps what the deep UNIONs proved', () => {
    expect(rowOf(plain.text, 's77_distinct_union')).toBe('v: string | null')
    // the controls: the proof of the builtin operators, of a type with no operator of its own, and of the deep chains
    expect(rowOf(plain.text, 's77_distinct_builtin_union')).toBe('v: string')
    expect(rowOf(plain.text, 's77_distinct_enum')).toBe('differs: boolean')
    expect(rowOf(plain.text, 's74_deep_far')).toBe('v: string')
    expect(rowOf(plain.text, 's74_deep_near')).toBe('v: string')
    expect(rowOf(plain.text, 's74_deep_set')).toBe('string')
    expect(rowOf(plain.text, 's74_deep_null')).toBe('v: string | null')
  })

  it('gives no NULL evidence for it: an unknown is not one, so no declaration is refused for it', () => {
    expect(unknown.diagnostics).toEqual([])
  })
})

describe('a NULL the query makes in a row that LIMIT, OFFSET or FETCH leaves out refuses nothing', () => {
  it('returns the one row `x` where the NULL arm is left out, and the NULL where it is kept or the sort alone is applied', async () => {
    for (const fn of [
      's77_limited_union',
      's77_offset_union',
      's77_fetch_union',
      's77_limited_values',
    ])
      expect([fn, await execute(fn, 'v')]).toEqual([fn, { rows: 1, nulls: 0 }])
    expect(await execute('s77_ordered_union', 'v')).toEqual({ rows: 2, nulls: 1 })
    expect(await execute('s77_limited_null_first', 'v')).toEqual({ rows: 1, nulls: 1 })
  })

  it('keeps the field nullable without the declaration', () => {
    for (const fn of [
      's77_limited_union',
      's77_offset_union',
      's77_fetch_union',
      's77_limited_values',
    ])
      expect([fn, rowOf(plain.text, fn)]).toEqual([fn, 'v: string | null'])
    expect(rowOf(plain.text, 's77_limited_null_first')).toBe('v: string | null')
  })

  it('accepts the declaration that the field is never NULL, and applies it', () => {
    expect(valid.diagnostics).toEqual([])
    for (const fn of [
      's77_limited_union',
      's77_offset_union',
      's77_fetch_union',
      's77_limited_values',
    ])
      expect([fn, rowOf(valid.text, fn)]).toEqual([fn, 'v: string'])
  })

  it('still refuses the declaration where nothing leaves the NULL out (controls)', () => {
    // the sort alone returns the NULL, and so does the unbounded UNION of the deep chain
    expect(refusals(refused, 'public.s77_ordered_union()')).toHaveLength(1)
    expect(refusals(refused, 'public.s74_deep_null()')).toHaveLength(1)
    expect(refused.diagnostics).toHaveLength(2)
  })
})

describe('residual: a NULL the query makes in a row that a LIMIT leaves out, outside a set operation', () => {
  // `Run.simple` reads LIMIT for the row guarantee only: the NULL of an outer join's nullable side refuses the
  // declaration of a query whose ORDER BY and LIMIT return the one row that matched (the same defect as above, not one
  // of a set operation arm or a VALUES row, and older than the routine descriptor)
  it('returns the matched row', async () => {
    expect(await execute('s77_limited_outer_join', 'id')).toEqual({ rows: 1, nulls: 0 })
  })

  it.failing(
    'accepts the declaration that the field is never NULL',
    async () => {
      const declared = await run(declaring({ s77_limited_outer_join: 'id' }))
      expect(declared.diagnostics).toEqual([])
    },
    120_000
  )
})
