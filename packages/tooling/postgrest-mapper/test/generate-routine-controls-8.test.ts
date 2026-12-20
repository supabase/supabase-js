import { Client } from 'pg'
import {
  buildFunctionTraceInputs,
  generateDeclarations,
  type AcquiredSchema,
  type GenerateDeclarationsResult,
} from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'

// The eighth conformance round of the routine descriptor (migration 86, `s86_*`). Each case has the rows PostgreSQL
// returns, and the declaration the generator takes or refuses for it, with its control.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const FUNCTIONS = [
  's86_values_lost',
  's86_values_lost_text',
  's86_union_lost',
  's86_day_span_text',
  's86_whole_where_false',
  's86_whole_case_values',
  's86_whole_null',
  's86_view_hidden',
  's86_view_hidden_survivor',
  's86_series_empty',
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

let valid: GenerateDeclarationsResult
let refused: GenerateDeclarationsResult
beforeAll(async () => {
  valid = await run(
    declaring({
      s86_values_lost: 'label',
      s86_values_lost_text: 'label',
      s86_union_lost: 'label',
      s86_day_span_text: 'v',
      s86_whole_where_false: 'id',
      s86_whole_case_values: 'id',
      s86_view_hidden: 'v',
      s86_series_empty: 'v',
    })
  )
  refused = await run(
    declaring({
      s86_whole_null: 'id',
      s86_view_hidden_survivor: 'v',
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

describe('F1: a column whose conversion loses its NULL evidence makes no NULL of another column unconditional', () => {
  it('returns no NULL label: the fallback joins where the label is NULL', async () => {
    for (const fn of ['s86_values_lost', 's86_values_lost_text', 's86_union_lost'])
      expect((await rows(fn)).map((r) => r.label)).toEqual(['a', 'b'])
  })

  it('accepts the declaration that the label is never NULL', () => {
    expect(valid.diagnostics).toEqual([])
    for (const fn of ['s86_values_lost', 's86_values_lost_text', 's86_union_lost'])
      expect(refusals(valid, `public.${fn}()`)).toEqual([])
  })
})

describe('F2: a stored column with interval fields, converted to text, keeps no NULL of a CASE', () => {
  it('returns the one value, which is not NULL', async () => {
    expect((await rows('s86_day_span_text')).map((r) => r.v)).toEqual(['2 days'])
  })

  it('accepts the declaration that the field is never NULL', () => {
    expect(refusals(valid, 'public.s86_day_span_text()')).toEqual([])
  })
})

describe('F3: a whole datum is NULL only where the query positively returns its row', () => {
  it('returns no row for the false WHERE, and two rows with an id for the CASE over VALUES', async () => {
    expect(await rows('s86_whole_where_false')).toEqual([])
    expect((await rows('s86_whole_case_values')).map((r) => r.id)).toEqual([1, 2])
  })

  it('accepts the declaration that the attribute is never NULL', () => {
    expect(refusals(valid, 'public.s86_whole_where_false()')).toEqual([])
    expect(refusals(valid, 'public.s86_whole_case_values()')).toEqual([])
  })

  it('accepts it where the NULL datum is the one row returned (a missed refusal)', async () => {
    expect(await rows('s86_whole_null')).toEqual([{ id: null, owner_id: null, tag: null }])
    // missed refusal (outside the refusal grammar): the function returns a domain over the row type, and a whole datum of
    // a domain has no certificate
    expect(refusals(refused, 'public.s86_whole_null()')).toEqual([])
  })
})

describe('F4: a view the catalog does not list may have no row', () => {
  it('is no relation of the catalog the tracer reads', () => {
    const found = buildFunctionTraceInputs(acquired.supplementary, {
      searchPath: ['public'],
      exposedSchemas: ['public', 'personal', 'graphql_public'],
    }).find((f) => f.name === 's86_view_hidden')
    expect(found).toBeDefined()
    expect(found!.input.catalog.relations.some((r) => r.name === 'empty_input')).toBe(false)
  })

  it('returns no NULL where the view has no row, and the NULL where an arm survives', async () => {
    expect((await rows('s86_view_hidden')).map((r) => r.v)).toEqual(['x'])
    expect((await rows('s86_view_hidden_survivor')).map((r) => r.v)).toEqual(['x', null])
  })

  it('accepts the declaration that the field is never NULL, and the one of an independent survivor (a missed refusal)', () => {
    expect(refusals(valid, 'public.s86_view_hidden()')).toEqual([])
    // missed refusal (outside the refusal grammar): the first arm casts to a domain, so the statement has no certificate
    expect(refusals(refused, 'public.s86_view_hidden_survivor()')).toEqual([])
    expect(refused.diagnostics).toEqual([])
  })
})

describe('F4: a function in FROM may return no row', () => {
  it('returns no NULL where the function returns no row', async () => {
    expect((await rows('s86_series_empty')).map((r) => r.v)).toEqual(['x'])
  })

  it('accepts the declaration that the field is never NULL', () => {
    expect(refusals(valid, 'public.s86_series_empty()')).toEqual([])
  })
})
