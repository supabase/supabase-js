import { Client } from 'pg'
import {
  buildFunctionTraceInputs,
  createTracer,
  generateDeclarations,
  normalizeType,
  type AcquiredSchema,
  type GenerateDeclarationsResult,
  type Supplementary,
  type TraceInput,
  type Tracer,
} from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'

// The fifth conformance round of the routine descriptor (migration 83, `s83_*`). Each case has the rows PostgreSQL returns,
// what the generator publishes for the call, and the declaration it takes or refuses, with its control. The catalogs a
// stack cannot hold (a call of `count` that an overload of an exposed schema may take, an inventory of casts that was not
// acquired, a domain without its base) are the tracer's input, changed from the acquired one.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const FUNCTIONS = [
  's83_money_rows',
  's83_amount_count',
  's83_limited_view',
  's83_limited_input',
  's83_unlimited_view',
  's83_unlimited_input',
  's83_null_box',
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
  valid = await run(declaring({ s83_limited_view: 'v', s83_limited_input: 'v', s83_null_box: 'k' }))
  refused = await run(declaring({ s83_unlimited_view: 'v', s83_unlimited_input: 'v' }))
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

describe('F1: a negative numeric scale is the type numeric', () => {
  it('is read as numeric whatever the scale says', () => {
    for (const spelling of ['numeric(10,-2)', 'numeric( 10 , -2 )', 'numeric(10,2)', 'numeric'])
      expect(normalizeType(spelling)).toEqual({ name: 'numeric', dims: 0 })
    expect(normalizeType('numeric(10,-2)[]')).toEqual({ name: 'numeric', dims: 1 })
  })

  it('returns a numeric attribute from a composite with one', async () => {
    expect(await rows('s83_money_rows')).toEqual([{ amount: '12300' }])
  })

  it('has `Returns` and the planned call agree on the attribute type', () => {
    // the row is a literal, so the call proves the attribute; the composite type itself cannot
    expect(rowOf(plain.text, 's83_money_rows')).toBe('amount: number')
    expect(returnsOf(plain.text, 's83_money_rows')).toBe('{ amount: number }[]')
    const composite = /s83_money: \{\n\s+amount: ([^\n]*)\n/.exec(plain.text)
    expect(composite?.[1]).toBe('number | null')
  })

  it('counts a domain over it with the builtin aggregate where no function takes a numeric (control)', async () => {
    expect((await rows('s83_amount_count')).map((r) => r.v)).toEqual(['x', '1'])
    expect(rowOf(plain.text, 's83_amount_count')).toBe('v: string')
  })
})

/** The tracer's input for `name`, with the supplementary the stack acquired changed by `change` */
function traceInput(
  name: string,
  change: (s: Supplementary) => Supplementary = (s) => s
): TraceInput {
  const found = buildFunctionTraceInputs(change(acquired.supplementary), {
    searchPath: ['public'],
    exposedSchemas: ['public', 'personal', 'graphql_public'],
  }).find((f) => f.name === name)
  expect(found).toBeDefined()
  return found!.input
}

describe('F1, F2: the operand of count that the catalog cannot read, or reads without its base, is unresolved', () => {
  let tracer: Tracer
  beforeAll(async () => {
    tracer = await createTracer()
  })
  const nullable = async (input: TraceInput): Promise<boolean> => {
    const traced = await tracer.trace(input)
    expect(traced.error).toBeUndefined()
    return traced.columns[0]!.nullable
  }

  /** `personal.count(<argument>)`, as one more overload of the path of `s83_amount_count`, a copy of `personal.count(bigint)` */
  const overloading =
    (
      argument: string,
      domain?: (t: Supplementary['types'][number]) => Supplementary['types'][number]
    ) =>
    (s: Supplementary): Supplementary => {
      const original = s.functions.find((f) => f.schema === 'personal' && f.name === 'count')!
      return {
        ...s,
        functions: [
          ...s.functions.filter((f) => f !== original),
          { ...original, argTypes: [argument] },
        ],
        types: domain ? s.types.map((t) => (t.name === 's83_amt' ? domain(t) : t)) : s.types,
      }
    }

  it('has the stack as it is: the builtin aggregate counts (control)', async () => {
    expect(await nullable(traceInput('s83_amount_count'))).toBe(false)
  })

  it('applies a count(numeric) to a domain over numeric(10,-2), as PostgreSQL does', async () => {
    expect(await nullable(traceInput('s83_amount_count', overloading('numeric')))).toBe(true)
    // the control: a function that takes neither the domain nor its base
    expect(await nullable(traceInput('s83_amount_count', overloading('boolean')))).toBe(false)
  })

  it('applies every candidate where the base is a spelling it cannot read', async () => {
    const unreadable = overloading('boolean', (t) => ({ ...t, base: 'numeric(1,x)' }))
    expect(await nullable(traceInput('s83_amount_count', unreadable))).toBe(true)
    // the control: the same domain over a base it reads, which no candidate takes
    const readable = overloading('boolean', (t) => ({ ...t, base: 'numeric(1,-1)' }))
    expect(await nullable(traceInput('s83_amount_count', readable))).toBe(false)
  })

  it('applies every candidate to a domain the catalog lists without its base', async () => {
    const baseless = overloading('numeric', (t) => ({ ...t, kind: 'd', base: null }))
    expect(await nullable(traceInput('s83_amount_count', baseless))).toBe(true)
    // the control: the same candidate takes a domain with the base the catalog gives it
    const based = overloading('boolean', (t) => ({ ...t, kind: 'd' }))
    expect(await nullable(traceInput('s83_amount_count', based))).toBe(false)
    expect(
      await nullable(
        traceInput(
          's83_amount_count',
          overloading('boolean', (t) => ({ ...t, kind: 'd', base: null }))
        )
      )
    ).toBe(true)
  })

  it('applies every candidate to a domain whose base is the empty string, as it does to one without', async () => {
    for (const base of ['', ' '])
      expect(
        await nullable(
          traceInput(
            's83_amount_count',
            overloading('boolean', (t) => ({ ...t, kind: 'd', base }))
          )
        )
      ).toBe(true)
  })
})

describe('F3: a cast inventory that was not acquired is no inventory without casts', () => {
  let tracer: Tracer
  beforeAll(async () => {
    tracer = await createTracer()
  })
  const traced = async (name: string, withCasts: boolean) => {
    const input = traceInput(name)
    const { casts: _casts, ...catalog } = input.catalog
    const result = await tracer.trace(
      withCasts ? input : { ...input, catalog: catalog as typeof input.catalog }
    )
    expect(result.error).toBeUndefined()
    return result.columns
  }

  it('converts a value of a user type with an implicit cast function that returns NULL', async () => {
    expect(
      (await db.query('select * from public.s71_bool_and_converted()')).rows.map((r) => r.v)
    ).toEqual([null])
    expect((await traced('s71_bool_and_converted', true))[1]).toMatchObject({ nullable: true })
  })

  it('proves nothing of the conversion where the casts were not acquired', async () => {
    expect((await traced('s71_bool_and_converted', false))[1]).toMatchObject({ nullable: true })
  })

  it('keeps the proof of a conversion between builtin types, and of an identity (control)', async () => {
    expect((await traced('s83_amount_count', false))[0]).toMatchObject({ nullable: false })
    expect((await traced('s83_amount_count', true))[0]).toMatchObject({ nullable: false })
  })
})

describe('F4: a limited view, and an input a limit leaves empty, leave no NULL of the query', () => {
  it('returns no NULL where the view or the input has no row, and the NULL where it has one', async () => {
    expect((await rows('s83_limited_view')).map((r) => r.v)).toEqual(['x'])
    expect((await rows('s83_limited_input')).map((r) => r.v)).toEqual(['x'])
    expect((await rows('s83_unlimited_view')).map((r) => r.v)).toEqual(['x', null])
    expect((await rows('s83_unlimited_input')).map((r) => r.v)).toEqual(['x', null])
  })

  it('accepts the declaration that the field is never NULL, with or without the LIMIT', () => {
    expect(rowOf(plain.text, 's83_limited_view')).toBe('v: string | null')
    expect(rowOf(valid.text, 's83_limited_view')).toBe('v: string')
    expect(rowOf(valid.text, 's83_limited_input')).toBe('v: string')
    expect(refusals(valid, 'public.s83_limited_view()')).toEqual([])
    expect(refusals(valid, 'public.s83_limited_input()')).toEqual([])
    expect(valid.diagnostics).toEqual([])
    // missed refusals (outside the refusal grammar): the first arm casts to a domain, and one reads a view. PostgreSQL
    // returns a NULL row, and each declaration narrows the generated type
    expect(refusals(refused, 'public.s83_unlimited_view()')).toEqual([])
    expect(refusals(refused, 'public.s83_unlimited_input()')).toEqual([])
    expect(rowOf(refused.text, 's83_unlimited_view')).toBe('v: string')
    expect(rowOf(refused.text, 's83_unlimited_input')).toBe('v: string')
  })
})

describe('F5: an expression of the row type itself that is NULL is a row whose attribute is NULL', () => {
  it('returns a row of one NULL attribute', async () => {
    expect(await rows('s83_null_box')).toEqual([{ k: null }])
  })

  // a missed refusal, documented: the NULL datum of a one attribute row type is no NULL the tracer tells of (round 5,
  // F3), because the same evidence would refuse a valid declaration where the datum is not returned
  // (`s84_case_true`, `s84_null_limit0`)
  it('proves nothing of the attribute, and accepts the declaration that it is never NULL', () => {
    expect(rowOf(plain.text, 's83_null_box')).toBe('k: string | null')
    expect(refusals(valid, 'public.s83_null_box()')).toEqual([])
    expect(valid.diagnostics).toEqual([])
  })
})
