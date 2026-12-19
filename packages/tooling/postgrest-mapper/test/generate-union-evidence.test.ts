import { Client } from 'pg'
import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'

// What a UNION proves, and what it makes NULL, once a domain chain of any length no longer hides its common type
// (migrations 77 and 80, `s77_*` and `s80_*`, with the chain and the user equality operator of migrations 73 and 74). Each
// case has the rows PostgreSQL returns, the type the generator publishes and the declaration of the field, and its control.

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
  // migration 80
  's80_distinct_view_union',
  's80_distinct_builtin_view_union',
  's80_limited_arm',
  's80_limited_arm_null',
  's80_limited_except',
  's80_unlimited_except',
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
  // a LIMIT on an arm leaves the NULL arm out, and a LIMIT on an EXCEPT leaves every row out
  s80_limited_arm: 'v',
  s80_limited_except: 'x',
  // the controls: a UNION of a deep chain and a constant, with no NULL arm
  s74_deep_far: 'v',
}
// the declarations that are false: a row has a NULL the declaration says it has not. The NULL here is the query's own, and
// each is a missed refusal now (outside the refusal grammar): the first arm casts to a domain, or the statement reads a table
const REFUSED = {
  s77_ordered_union: 'v',
  s74_deep_null: 'v',
  // the NULL of an outer join's match, which no LIMIT leaves out
  s80_unlimited_except: 'x',
}

let plain: GenerateDeclarationsResult
let valid: GenerateDeclarationsResult
let refused: GenerateDeclarationsResult
let unknown: GenerateDeclarationsResult
beforeAll(async () => {
  plain = await run('export type Overrides = {}\n')
  valid = await run(declaring(VALID))
  refused = await run(declaring(REFUSED))
  unknown = await run(declaring({ s77_distinct_union: 'v', s80_distinct_view_union: 'v' }))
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

describe('the IS DISTINCT FROM of a view is no proof for a type that can have an operator of its own', () => {
  // `pg_get_viewdef` writes the keyword alone, and the operator of a domain is chosen before the domain is reduced to its
  // base type: the NULL of the operator of `s74_t10` is behind the view
  it('returns the NULL of the operator of the domain through the view, and never the NULL of the builtin ones', async () => {
    expect(await execute('s80_distinct_view_union', 'v')).toEqual({ rows: 4, nulls: 2 })
    expect(await execute('s80_distinct_builtin_view_union', 'v')).toEqual({ rows: 4, nulls: 0 })
  })

  it('publishes the NULL, and keeps the proof of the builtin operands', () => {
    expect(rowOf(plain.text, 's80_distinct_view_union')).toBe('v: string | null')
    // the text of a view keeps no operator, and an application's `=(integer, integer)` exists (migration 82, `s82_ops`):
    // the integers of this view are compared by the builtin operator, but nothing in the view says so. The proof of operands
    // that no operator of the application is the equality of is the control of `generate-routine-controls-4.test.ts`
    expect(rowOf(plain.text, 's80_distinct_builtin_view_union')).toBe('v: string | null')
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

  it('accepts the declaration where nothing leaves the NULL out (missed refusals)', () => {
    // the sort alone returns the NULL, and so does the unbounded UNION of the deep chain. Missed refusals (outside the
    // refusal grammar): the first arm of the sort casts to a domain, and the deep chain reads a stored table
    expect(refusals(refused, 'public.s77_ordered_union()')).toEqual([])
    expect(refusals(refused, 'public.s74_deep_null()')).toEqual([])
    expect(refused.diagnostics).toEqual([])
    expect(rowOf(refused.text, 's77_ordered_union')).toBe('v: string')
  })
})

describe('a LIMIT on an arm of a UNION, or on an EXCEPT, leaves the rows it removes out of the evidence too', () => {
  it('returns no NULL where the limited arm has no row, and the NULL where it keeps one', async () => {
    expect(await execute('s80_limited_arm', 'v')).toEqual({ rows: 1, nulls: 0 })
    expect(await execute('s80_limited_arm_null', 'v')).toEqual({ rows: 2, nulls: 1 })
    // the EXCEPT keeps no row at all, and the control returns the NULL of the constant for each owner that matched
    expect(await execute('s80_limited_except', 'x')).toEqual({ rows: 0, nulls: 0 })
    expect(await execute('s80_unlimited_except', 'x')).toEqual({ rows: 2, nulls: 2 })
  })

  it('keeps the field nullable without the declaration, and accepts the declaration that is valid', () => {
    for (const fn of ['s80_limited_arm', 's80_limited_arm_null', 's80_limited_except'])
      expect([fn, rowOf(plain.text, fn).replace(/^\w+: /, '')]).toEqual([
        fn,
        fn === 's80_limited_except' ? 'number | null' : 'string | null',
      ])
    expect(valid.diagnostics).toEqual([])
    expect(rowOf(valid.text, 's80_limited_arm')).toBe('v: string')
    expect(rowOf(valid.text, 's80_limited_except')).toBe('x: number')
  })

  // missed refusal (outside the refusal grammar): the statement joins and filters stored relations, which the certifier does
  // not read (`s80_unlimited_except` does return the NULL of the constant, per the test above)
  it('does not refuse the declaration where a WHERE reads a column the outer join made NULL (missed refusal)', () => {
    expect(refusals(refused, 'public.s80_unlimited_except()')).toHaveLength(0)
  })
})

describe('a NULL the query makes in a row that a LIMIT leaves out, outside a set operation', () => {
  // the NULL of an outer join's nullable side is no certificate. An owner may have no item (the foreign key runs the other
  // way), so while `s74_item` is empty every row of the join has a NULL `i.id`, and the one row the LIMIT returns is one
  // of them: the seeded data alone returns the matched row
  it('returns the matched row on the seeded data, and the NULL while no item exists', async () => {
    expect(await execute('s77_limited_outer_join', 'id')).toEqual({ rows: 1, nulls: 0 })
    await db.query('begin')
    try {
      await db.query('delete from public.s74_item')
      expect(await execute('s77_limited_outer_join', 'id')).toEqual({ rows: 1, nulls: 1 })
    } finally {
      await db.query('rollback')
    }
  })

  // missed refusal (outside the refusal grammar): the certifier reads no join and no stored relation, so the declaration
  // that holds of the seeded data is accepted and applied, and does not hold of every state of the table
  it('accepts the declaration that the field is never NULL, and applies it (missed refusal)', async () => {
    const declared = await run(declaring({ s77_limited_outer_join: 'id' }))
    expect(declared.diagnostics).toEqual([])
    expect(rowOf(plain.text, 's77_limited_outer_join')).toBe('id: number | null')
    expect(rowOf(declared.text, 's77_limited_outer_join')).toBe('id: number')
  }, 120_000)
})
