import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'
import { Client } from 'pg'

// The eleventh conformance round of the routine descriptor (migration 89, `s89_*`). Both cases are on the proof side: a
// column is never NULL only where it is the expression it names, so a name the tracer cannot read from the query (the
// column a star expands to) and a relation it cannot place (a CTE of the same WITH that is defined below the member that
// reads it) are not evidence of one. What it does not place is as nullable as it was; the controls keep every proof
// that stands.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const FUNCTIONS = [
  's89_star_sublink',
  's89_star_sublink_alias',
  's89_cte_forward',
  's89_cte_backward',
  's89_cte_plain',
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
  // from `Returns` on: a function with arguments lists them first, in a block that ends in a brace too
  const m = new RegExp(
    `\\n\\s+${name}: \\{\\n[\\s\\S]*?\\n\\s+Returns:[\\s\\S]*?\\n\\s+(?:SetofOptions|\\}\\n)`
  ).exec(text)
  expect(m).not.toBeNull()
  return m![0]
}

let plain: GenerateDeclarationsResult
beforeAll(async () => {
  plain = await run('export type Overrides = {}\n')
}, 240_000)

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

/** The column `v` of the rows of `select * from public.<fn>()`, in no order */
async function values(fn: string): Promise<unknown[]> {
  const result = await db.query<{ v: unknown }>(`select * from public.${fn}()`)
  return result.rows.map((r) => r.v).sort(order)
}

describe('F1: a scalar subquery that selects a star is named by the column the star expands to', () => {
  it('returns the NULL: the outer `r` is the parameter, not the derived column', async () => {
    expect(await values('s89_star_sublink')).toEqual(['x', null])
  })

  it('publishes the field as nullable in the call and in `Returns`', () => {
    expect(rowOf(plain.text, 's89_star_sublink')).toBe('v: string | null')
    expect(returnsOf(plain.text, 's89_star_sublink')).toContain('v: string | null')
  })

  it('proves the field where an alias names the column the filter reads (control)', async () => {
    expect(await values('s89_star_sublink_alias')).toEqual(['x'])
    expect(rowOf(plain.text, 's89_star_sublink_alias')).toBe('v: string')
  })
})

describe('F2: every CTE of a recursive WITH is visible to every member', () => {
  it('returns the NULLs: `q` reads the CTE below it, not the table of its name', async () => {
    expect(await values('s89_cte_forward')).toEqual(['x', null, null])
    expect(await values('s89_cte_backward')).toEqual(['ok', 'x'])
    expect(await values('s89_cte_plain')).toEqual(['ok', 'x'])
  })

  it('publishes the field as nullable in the call and in `Returns`', () => {
    expect(rowOf(plain.text, 's89_cte_forward')).toBe('v: string | null')
    expect(returnsOf(plain.text, 's89_cte_forward')).toContain('v: string | null')
  })

  it('proves the field where the CTE it reads is above it (controls)', () => {
    expect(rowOf(plain.text, 's89_cte_backward')).toBe('v: string')
    expect(rowOf(plain.text, 's89_cte_plain')).toBe('v: string')
  })
})
