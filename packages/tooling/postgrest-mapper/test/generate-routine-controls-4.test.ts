import { Client } from 'pg'
import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'

// The fourth conformance round of the routine descriptor (migration 82, `s82_*`). Each case has the rows PostgreSQL returns,
// what the generator publishes for the call, and the declaration it takes or refuses, with its control.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const FUNCTIONS = [
  's82_wrapped_text',
  's82_wrapped_row',
  's82_plain_wrapped',
  's82_distinct_int_view_union',
  's82_distinct_text_view_union',
  's82_hidden_count',
  's82_hidden_count_label',
  's82_limited_subquery',
  's82_limited_cte',
  's82_unlimited_subquery',
  's82_collide_equal',
  's82_collide_equal_late_null',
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

/** The row the planned call of `name` returns, as printed: `v: string | null` */
function rowOf(text: string, name: string): string {
  const start = text.indexOf(`'f|public|${name}|*': {`)
  expect(start).toBeGreaterThanOrEqual(0)
  const entry = text.slice(start, text.indexOf('\n    }', start))
  const row = /row: (?:PgrstObject<\{ (.*?) \}>|(.*))\n/.exec(entry)
  expect(row).not.toBeNull()
  return (row![1] ?? row![2])!.trim()
}

/** What `Returns` of the function `name` says, on one line */
function returnsOf(text: string, name: string): string {
  const start = text.indexOf(`        ${name}: {\n          Args:`)
  expect(start).toBeGreaterThanOrEqual(0)
  const from = text.indexOf('Returns: ', start) + 'Returns: '.length
  const ends = ['\n          SetofOptions', '\n        }']
    .map((m) => text.indexOf(m, from))
    .filter((i) => i >= 0)
  return text
    .slice(from, Math.min(...ends))
    .split('\n')
    .map((l) => l.trim())
    .join(' ')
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

let plain: GenerateDeclarationsResult
let valid: GenerateDeclarationsResult
let refused: GenerateDeclarationsResult
beforeAll(async () => {
  plain = await run('export type Overrides = {}\n')
  valid = await run(
    declaring({
      s82_limited_subquery: 'v',
      s82_limited_cte: 'v',
      // two columns called `column1`, of one type: the response presents the later one
      s82_collide_equal: 'column1',
    })
  )
  refused = await run(
    declaring({
      s82_unlimited_subquery: 'v',
      s82_collide_equal_late_null: 'column1',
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

describe('F1: one expression the row type may be converted from is no attribute', () => {
  it('returns a row whose attribute is NULL, for an I/O cast to the row type and for the row type itself', async () => {
    expect(await rows('s82_wrapped_text')).toEqual([{ k: null }])
    expect(await rows('s82_wrapped_row')).toEqual([{ k: null }])
    expect(await rows('s82_plain_wrapped')).toEqual([{ k: 'x' }])
  })

  it('proves nothing of the attribute where the expression may be the whole row, and keeps the proof where it is the attribute', () => {
    expect(rowOf(plain.text, 's82_wrapped_text')).toBe('k: string | null')
    expect(rowOf(plain.text, 's82_wrapped_row')).toBe('k: string | null')
    // the control: no cast to the row type, so the expression is the attribute
    expect(rowOf(plain.text, 's82_plain_wrapped')).toBe('k: string')
  })
})

describe('F3: the IS DISTINCT FROM of a view where an operator of an application is an equality of the operands', () => {
  it('returns the NULL of the operator through the view, and never the NULL of the builtin text equality', async () => {
    expect((await rows('s82_distinct_int_view_union')).map((r) => r.v)).toEqual([
      'a',
      'b',
      null,
      null,
    ])
    expect((await rows('s82_distinct_text_view_union')).map((r) => r.v)).toEqual([
      'a',
      'b',
      'false',
      'false',
    ])
  })

  it('withholds the proof where such an operator exists, and keeps it where none has the operand types', () => {
    expect(rowOf(plain.text, 's82_distinct_int_view_union')).toBe('v: string | null')
    expect(rowOf(plain.text, 's82_distinct_text_view_union')).toBe('v: string')
  })
})

describe('F4: a domain the catalog does not describe is an unresolved operand of count', () => {
  it('has no word of the domain in the catalog', () => {
    const { supplementary } = acquired
    const named = (t: { schema: string; name: string }) => t.schema === 's82_hidden'
    expect(supplementary.types.some(named)).toBe(false)
    expect(supplementary.referencedTypes.some(named)).toBe(false)
    expect(supplementary.referencedEnums.some(named)).toBe(false)
  })

  it('returns the NULL of the count(bigint) PostgreSQL calls for the domain, and the builtin count for a text', async () => {
    // the function of `personal` is called once for each row, the aggregate once
    expect(await rows('s82_hidden_count')).toEqual([{ n: null }, { n: null }])
    expect(await rows('s82_hidden_count_label')).toEqual([{ n: '2' }])
  })

  it('proves nothing of the call, and keeps the proof where no function of the path takes the operand', () => {
    expect(rowOf(plain.text, 's82_hidden_count')).toBe('n: string | null')
    expect(rowOf(plain.text, 's82_hidden_count_label')).toBe('n: string')
  })
})

describe('F5: a LIMIT of a derived table or a CTE leaves the rows it removes out of the evidence', () => {
  it('returns no NULL where the limited query has no row, and the NULL where it has one', async () => {
    expect((await rows('s82_limited_subquery')).map((r) => r.v)).toEqual(['x'])
    expect((await rows('s82_limited_cte')).map((r) => r.v)).toEqual(['x'])
    expect((await rows('s82_unlimited_subquery')).map((r) => r.v)).toEqual(['x', null])
  })

  it('accepts the declaration that the field is never NULL, with or without the LIMIT', () => {
    expect(rowOf(plain.text, 's82_limited_subquery')).toBe('v: string | null')
    expect(rowOf(valid.text, 's82_limited_subquery')).toBe('v: string')
    expect(rowOf(valid.text, 's82_limited_cte')).toBe('v: string')
    expect(refusals(valid, 'public.s82_limited_subquery()')).toEqual([])
    expect(refusals(valid, 'public.s82_limited_cte()')).toEqual([])
    // missed refusal (outside the refusal grammar): the first arm casts to a domain, so the statement has no certificate.
    // PostgreSQL returns a NULL row, and the declaration is accepted. The file also holds a retained refusal, which
    // rejects the whole overrides file, so nothing in it is applied here
    expect(refusals(refused, 'public.s82_unlimited_subquery()')).toEqual([])
  })
})

describe('F6: a declaration of the presented column of two of one name and type applies to it', () => {
  it('returns NULL in the first column and a text in the second', async () => {
    expect(
      await db.query({ text: 'select * from public.s82_collide_equal()', rowMode: 'array' })
    ).toMatchObject({
      rows: [[null, 'ok']],
    })
    expect(
      await db.query({
        text: 'select * from public.s82_collide_equal_late_null()',
        rowMode: 'array',
      })
    ).toMatchObject({ rows: [['ok', null]] })
  })

  it('has `Returns`, the rows of the call and the validator agree on the later column', () => {
    expect(rowOf(plain.text, 's82_collide_equal')).toBe('column1: string | null')
    expect(valid.diagnostics).toEqual([])
    expect(rowOf(valid.text, 's82_collide_equal')).toBe('column1: string')
    expect(returnsOf(valid.text, 's82_collide_equal')).toBe('{ column1: string }[]')
  })

  it('refuses it where the later column is the NULL one (control)', () => {
    expect(refusals(refused, 'public.s82_collide_equal_late_null()')).toHaveLength(1)
    expect(rowOf(refused.text, 's82_collide_equal_late_null')).toBe('column1: string | null')
  })
})
