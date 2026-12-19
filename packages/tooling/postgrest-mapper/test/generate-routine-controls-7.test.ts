import { Client } from 'pg'
import {
  buildFunctionTraceInputs,
  createTracer,
  generateDeclarations,
  type AcquiredSchema,
  type GenerateDeclarationsResult,
  type TraceInput,
  type Tracer,
} from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'

// The seventh conformance round of the routine descriptor (migration 85, `s85_*`). Each case has the rows PostgreSQL
// returns, what the generator publishes for the call, and the declaration it takes or refuses, with its control.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const FUNCTIONS = [
  's85_day_rows',
  's85_plain_rows',
  's85_dur_text',
  's85_whole_null_limit0',
  's85_whole_case_true',
  's85_whole_null',
  's85_cte_unread',
  's85_cte_unread_survivor',
  's85_view_unread',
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

/** The refusals of a declaration of `signature` */
const refusals = (r: GenerateDeclarationsResult, signature: string): string[] =>
  r.diagnostics
    .filter((d) => d.code === DiagnosticCode.OverridesConflict)
    .map((d) => String(d.messageText))
    .filter((m) => m.includes(`'${signature}'`))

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

const SPAN = `export type Overrides = {
  columns: {
    'public.s85_spans.d': { read: { value: '01:00:00' }, reason: 'the one span is an hour' },
  }
}
`

let plain: GenerateDeclarationsResult
let span: GenerateDeclarationsResult
let valid: GenerateDeclarationsResult
let refused: GenerateDeclarationsResult
beforeAll(async () => {
  plain = await run('export type Overrides = {}\n')
  span = await run(SPAN)
  valid = await run(
    declaring({
      s85_dur_text: 'v',
      s85_whole_null_limit0: 'id',
      s85_whole_case_true: 'id',
      s85_cte_unread: 'v',
      s85_view_unread: 'v',
    })
  )
  refused = await run(
    declaring({
      s85_whole_null: 'id',
      s85_cte_unread_survivor: 'v',
    })
  )
}, 480_000)

let db: Client
beforeAll(async () => {
  db = new Client({ connectionString: await stackDbUrl() })
  await db.connect()
})
afterAll(async () => {
  await db.end()
})

/** The rows of `select * from public.<fn>()` */
async function rows(fn: string): Promise<Record<string, unknown>[]> {
  return (await db.query<Record<string, unknown>>(`select * from public.${fn}()`)).rows
}

/** The `Returns` the generator publishes for `name` in `Database['public']['Functions']` */
function returnsOf(text: string, name: string): string {
  const m = new RegExp(`\\n\\s+${name}: \\{\\n[\\s\\S]*?\\n\\s+SetofOptions`).exec(text)
  expect(m).not.toBeNull()
  return m![0]
}

const OVERRIDE = "Overrides['columns']['public.s85_spans.d']"

describe('F1: a field of an interval is a modifier that PostgreSQL applies, so the stored value is not returned', () => {
  it('clears the time of the stored interval for `interval day`, and keeps it for a plain `interval`', async () => {
    const [day] = (await db.query(`select d::text from public.s85_day_rows()`)).rows
    const [kept] = (await db.query(`select d::text from public.s85_plain_rows()`)).rows
    expect(day.d).toBe('00:00:00')
    expect(kept.d).toBe('01:00:00')
  })

  it('does not publish the override of the stored column for the converted attribute, in the call or in Returns', () => {
    expect(span.diagnostics).toEqual([])
    expect(entryOf(span.text, 's85_day_rows')).not.toContain(OVERRIDE)
    expect(returnsOf(span.text, 's85_day_rows')).not.toContain(OVERRIDE)
  })

  it('publishes it where the attribute is a plain interval (control)', () => {
    expect(entryOf(span.text, 's85_plain_rows')).toContain(OVERRIDE)
    expect(returnsOf(span.text, 's85_plain_rows')).toContain(OVERRIDE)
  })
})

describe('F2: a domain over an interval with fields, converted to text, keeps no NULL of a CASE', () => {
  it('returns the one value, which is not NULL', async () => {
    expect((await rows('s85_dur_text')).map((r) => r.v)).toEqual(['00:00:01'])
  })

  it('accepts the declaration that the field is never NULL', () => {
    expect(valid.diagnostics).toEqual([])
    expect(rowOf(plain.text, 's85_dur_text')).toBe('v: string | null')
    expect(rowOf(valid.text, 's85_dur_text')).toBe('v: string')
    expect(refusals(valid, 'public.s85_dur_text()')).toEqual([])
  })
})

describe('F3: a whole datum is NULL only in a row that is returned', () => {
  it('returns no row for the limited NULL, the row the CASE says, and the NULL row for the control', async () => {
    expect(await rows('s85_whole_null_limit0')).toEqual([])
    expect(await rows('s85_whole_case_true')).toEqual([{ id: 1, owner_id: 1, tag: 'x' }])
    expect(await rows('s85_whole_null')).toEqual([{ id: null, owner_id: null, tag: null }])
  })

  it('accepts the declaration that the attribute is never NULL', () => {
    expect(valid.diagnostics).toEqual([])
    expect(rowOf(plain.text, 's85_whole_null_limit0')).toMatch(/^id: number \| null/)
    expect(rowOf(valid.text, 's85_whole_null_limit0')).toMatch(/^id: number;/)
    expect(rowOf(valid.text, 's85_whole_case_true')).toMatch(/^id: number;/)
    expect(refusals(valid, 'public.s85_whole_null_limit0()')).toEqual([])
    expect(refusals(valid, 'public.s85_whole_case_true()')).toEqual([])
  })

  it('accepts it where the NULL datum is returned (a missed refusal)', () => {
    // missed refusal (outside the refusal grammar): the function returns a domain over the row type, and a whole datum
    // of a domain has no certificate. PostgreSQL returns the NULL row, and the declaration narrows the generated type
    expect(refusals(refused, 'public.s85_whole_null()')).toEqual([])
    expect(rowOf(refused.text, 's85_whole_null')).toMatch(/^id: number;/)
  })
})

describe('F4: a CTE or a view the tracer cannot read may have no row', () => {
  it('returns no NULL where the CTE or the view has no row, and the NULL where an arm survives', async () => {
    expect((await rows('s85_cte_unread')).map((r) => r.v)).toEqual(['x'])
    expect((await rows('s85_view_unread')).map((r) => r.v)).toEqual(['x'])
    expect((await rows('s85_cte_unread_survivor')).map((r) => r.v)).toEqual(['x', null])
  })

  it('accepts the declaration that the field is never NULL, and the one of an independent survivor (a missed refusal)', () => {
    expect(valid.diagnostics).toEqual([])
    expect(rowOf(valid.text, 's85_cte_unread')).toBe('v: string')
    expect(rowOf(valid.text, 's85_view_unread')).toBe('v: string')
    expect(refusals(valid, 'public.s85_cte_unread()')).toEqual([])
    expect(refusals(valid, 'public.s85_view_unread()')).toEqual([])
    // missed refusal (outside the refusal grammar): the first arm casts to a domain, so the statement has no certificate
    expect(refusals(refused, 'public.s85_cte_unread_survivor()')).toEqual([])
    expect(rowOf(refused.text, 's85_cte_unread_survivor')).toBe('v: string')
  })

  describe('a view definition the tracer does not read', () => {
    let tracer: Tracer
    beforeAll(async () => {
      tracer = await createTracer()
    })
    /** The trace of `s85_view_unread` where the catalog defines `public.s85_empty_view` as `definition` */
    async function viewNull(definition: string): Promise<string | undefined> {
      const found = buildFunctionTraceInputs(acquired.supplementary, {
        searchPath: ['public'],
        exposedSchemas: ['public', 'personal', 'graphql_public'],
      }).find((f) => f.name === 's85_view_unread')
      expect(found).toBeDefined()
      const input: TraceInput = found!.input
      const relations = input.catalog.relations.map((r) =>
        r.name === 's85_empty_view' ? { ...r, definition } : r
      )
      const traced = await tracer.trace({ ...input, catalog: { ...input.catalog, relations } })
      expect(traced.columns).toHaveLength(1)
      return traced.columns[0]!.queryNull
    }

    it('makes no NULL of its rows, as the certifier reads no view', async () => {
      // `*` over a function in FROM with no column list is the one a catalog never prints: the tracer reads it as unknown
      expect(
        await viewNull('SELECT * FROM pg_catalog.generate_series(1, 1) LIMIT 0')
      ).toBeUndefined()
      expect(await viewNull('SELECT * FROM pg_catalog.generate_series(1, 1)')).toBeUndefined()
      expect(await viewNull('not sql at all')).toBeUndefined()
    })

    it('makes no NULL of a view it reads, whatever the view selects (a missed refusal)', async () => {
      // missed refusal (outside the refusal grammar): the statement reads a stored relation and casts to a domain
      expect(await viewNull('SELECT 1 AS generate_series')).toBeUndefined()
      expect(await viewNull('SELECT 1 AS generate_series LIMIT 0')).toBeUndefined()
    })
  })
})
