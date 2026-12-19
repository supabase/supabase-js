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

// The sixth conformance round of the routine descriptor (migration 84, `s84_*`). Each case has the rows PostgreSQL returns,
// what the generator publishes for the call, and the declaration it takes or refuses, with its control. The catalogs a
// stack cannot hold (a call of `count` that an overload of an exposed schema may take) are the tracer's input, changed
// from the acquired one.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const FUNCTIONS = [
  's84_case_true',
  's84_null_limit0',
  's84_empty_union',
  's84_intersect_limited',
  's84_unlimited_union',
  's84_intersect_unlimited',
  's84_union_survivor',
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
      s84_case_true: 'k',
      s84_null_limit0: 'k',
      s84_empty_union: 'v',
      s84_intersect_limited: 'v',
    })
  )
  refused = await run(
    declaring({
      s84_unlimited_union: 'v',
      s84_intersect_unlimited: 'v',
      s84_union_survivor: 'v',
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

describe('F1: an interval field modifier is the type interval', () => {
  let tracer: Tracer
  beforeAll(async () => {
    tracer = await createTracer()
  })
  const nullable = async (input: TraceInput): Promise<boolean> => {
    const traced = await tracer.trace(input)
    expect(traced.error).toBeUndefined()
    return traced.columns[0]!.nullable
  }

  it('is spelled with its fields by the base of a domain, and read as interval', () => {
    const base = acquired.supplementary.types.find((t) => t.name === 's84_dur')?.base
    expect(base).toBe('interval day to second')
    for (const spelling of [
      'interval',
      'interval(3)',
      'interval year',
      'interval month',
      'interval second(3)',
      'interval year to month',
      'interval day to hour',
      'interval day to second',
      'interval day to second(3)',
      'interval hour to minute',
      'interval minute to second(0)',
    ])
      expect(normalizeType(spelling)).toEqual({ name: 'interval', dims: 0 })
    expect(normalizeType('interval day to second[]')).toEqual({ name: 'interval', dims: 1 })
    // a quoted name is a user type whatever it reads like
    expect(normalizeType('"interval day"')).toEqual({ name: 'interval day', dims: 0 })
  })

  it('counts the one row of the table with the builtin aggregate where no function takes an interval', async () => {
    expect(await rows('s84_duration_count').then((r) => r.map((x) => x.v))).toEqual(['x', '1'])
    expect(await nullable(traceInput('s84_duration_count'))).toBe(false)
  })

  /** `personal.count(<argument>)`, as one more overload of the path of `s84_duration_count`, a copy of `personal.count(bigint)` */
  const overloading =
    (argument: string, base?: string | null) =>
    (s: Supplementary): Supplementary => {
      const original = s.functions.find((f) => f.schema === 'personal' && f.name === 'count')!
      return {
        ...s,
        functions: [
          ...s.functions.filter((f) => f !== original),
          { ...original, argTypes: [argument] },
        ],
        types:
          base === undefined
            ? s.types
            : s.types.map((t) => (t.name === 's84_dur' ? { ...t, base } : t)),
      }
    }

  it('applies a count(interval) to a domain over interval day to second, as PostgreSQL does', async () => {
    expect(await nullable(traceInput('s84_duration_count', overloading('interval')))).toBe(true)
    // the control: a function that takes neither the domain nor its base
    expect(await nullable(traceInput('s84_duration_count', overloading('boolean')))).toBe(false)
  })

  it('reads the other spellings of the base the same way', async () => {
    for (const base of ['interval year', 'interval day to second(3)', 'interval(3)', 'interval'])
      expect(await nullable(traceInput('s84_duration_count', overloading('interval', base)))).toBe(
        true
      )
  })

  it('leaves a chain unresolved that ends in a spelling that is no type it knows, so that every candidate applies', async () => {
    for (const base of ['interval foo', 'not a type', '']) {
      expect(await nullable(traceInput('s84_duration_count', overloading('boolean', base)))).toBe(
        true
      )
    }
    // the control: the same domain over a type it knows, which no candidate takes
    for (const base of ['interval day to second', 'timestamp(3) with time zone', 'text'])
      expect(await nullable(traceInput('s84_duration_count', overloading('boolean', base)))).toBe(
        false
      )
    // the spelling of a timestamp with a modifier is a recognised type: the candidate that takes it applies
    expect(
      await nullable(
        traceInput('s84_duration_count', overloading('timestamptz', 'timestamp(3) with time zone'))
      )
    ).toBe(true)
  })
})

describe('F3: an expression of the row type that is not NULL in a returned row is no NULL to refuse with', () => {
  it('returns the row the CASE says, and none for the limited NULL', async () => {
    expect(await rows('s84_case_true')).toEqual([{ k: 'ok' }])
    expect(await rows('s84_null_limit0')).toEqual([])
  })

  it('accepts the declaration that the attribute is never NULL', () => {
    expect(valid.diagnostics).toEqual([])
    expect(rowOf(plain.text, 's84_case_true')).toBe('k: string | null')
    expect(rowOf(plain.text, 's84_null_limit0')).toBe('k: string | null')
    expect(rowOf(valid.text, 's84_case_true')).toBe('k: string')
    expect(rowOf(valid.text, 's84_null_limit0')).toBe('k: string')
    expect(refusals(valid, 'public.s84_case_true()')).toEqual([])
    expect(refusals(valid, 'public.s84_null_limit0()')).toEqual([])
  })
})

describe('F4: a set operation with a limited arm is a selection', () => {
  it('returns no NULL where the set operation has no row, and the NULL where it has one', async () => {
    expect((await rows('s84_empty_union')).map((r) => r.v)).toEqual(['x'])
    expect((await rows('s84_intersect_limited')).map((r) => r.v)).toEqual(['x'])
    expect((await rows('s84_unlimited_union')).map((r) => r.v)).toEqual(['x', null, null])
    expect((await rows('s84_intersect_unlimited')).map((r) => r.v)).toEqual(['x', null])
    expect((await rows('s84_union_survivor')).map((r) => r.v)).toEqual(['x', null])
  })

  it('accepts the declaration that the field is never NULL, with or without the LIMIT', () => {
    expect(valid.diagnostics).toEqual([])
    expect(rowOf(plain.text, 's84_empty_union')).toBe('v: string | null')
    expect(rowOf(valid.text, 's84_empty_union')).toBe('v: string')
    expect(rowOf(valid.text, 's84_intersect_limited')).toBe('v: string')
    expect(refusals(valid, 'public.s84_empty_union()')).toEqual([])
    expect(refusals(valid, 'public.s84_intersect_limited()')).toEqual([])
    // missed refusals (outside the refusal grammar): the first arm casts to a domain, and the other reads a FROM list or
    // an INTERSECT. PostgreSQL returns a NULL row, and each declaration narrows the generated type
    expect(refusals(refused, 'public.s84_unlimited_union()')).toEqual([])
    expect(refusals(refused, 'public.s84_intersect_unlimited()')).toEqual([])
    expect(rowOf(refused.text, 's84_unlimited_union')).toBe('v: string')
    expect(rowOf(refused.text, 's84_intersect_unlimited')).toBe('v: string')
  })

  it('accepts the declaration of an unlimited arm that survives beside a limited one (a missed refusal)', () => {
    // missed refusal (outside the refusal grammar): the first arm casts to a domain
    expect(refusals(refused, 'public.s84_union_survivor()')).toEqual([])
    expect(rowOf(refused.text, 's84_union_survivor')).toBe('v: string')
  })
})
