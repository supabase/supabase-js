import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'
import { Client } from 'pg'

// The fourteenth conformance round of the routine descriptor (migration 92, `s92_*`). Three mechanisms:
//   - the name of a column and the namespace a name is read in: a star keeps the name of what it expands to, an alias or
//     not; a USING alias is a namespace of the merged columns the tracer does not register; the nearest relation of a
//     qualifier decides (`q.f` is the call `f(q)` where that `q` has no column `f`, never the column of an enclosing `q`);
//   - the routines a certificate is given to: none with an overload of the same name (a call may resolve to the other) and
//     none with an argument of a type that has no ordinary value.
// A refused declaration spoils the file, so the declarations that must be accepted are made in a run of their own.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const CALLS = [
  's91_lateral_alias',
  's91_json_alias',
  's92_star_alias_shadow',
  's92_json_star_alias',
  's92_using_alias',
  's92_using_plain',
  's92_call_shadow',
  's92_exists_shadow',
  's92_exists_column',
  's92_single',
  's92_gts',
  's92_gts_array',
]
// the overloads the one-argument call is ambiguous between (migration 92): only the call with both arguments reaches a body
const TWO_ARGUMENTS = ['s92_ovl', 's92_ovl_t']
const SOURCE =
  [
    ...CALLS.map((f) => `supabase.rpc('${f}')`),
    ...TWO_ARGUMENTS.map((f) => `supabase.rpc('${f}', { p: 1, extra: 2 })`),
  ].join('\n') + '\n'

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

/** The entry printed for the planned call `key` */
function entryOf(text: string, key: string): string {
  const start = text.indexOf(`'${key}': {`)
  expect(start).toBeGreaterThanOrEqual(0)
  return text.slice(start, text.indexOf('\n    }', start))
}

/** The row the planned call of `name` returns, as printed: `v: string | null`, or `number | null` for a scalar */
function rowOf(text: string, name: string): string {
  const row = /row: (?:PgrstObject<\{ (.*?) \}>|(.*))\n/.exec(entryOf(text, `f|public|${name}|*`))
  expect(row).not.toBeNull()
  return (row![1] ?? row![2])!.trim()
}

/** The planned call of the function `name` with both its arguments (`keys: 'extra' | 'p'`), as printed: its `form` and `row` */
function twoArgumentCall(text: string, name: string): string {
  const call = /keys: 'extra' \| 'p'\n\s+method: 'POST'\n\s+form: '(\w+)'\n\s+row: (.*)\n/.exec(
    entryOf(text, `f|public|${name}|*`)
  )
  expect(call).not.toBeNull()
  return `${call![1]} ${call![2]}`
}

/** The `Returns` the generator publishes for the overload of `name` that takes `extra`, on one line */
function twoArgumentReturns(text: string, name: string): string {
  const start = text.indexOf(`\n        ${name}: `)
  expect(start).toBeGreaterThanOrEqual(0)
  const m = /extra\?: number \| null\n\s+\}\n\s+Returns: ([\s\S]*?)\n\s+SetofOptions/.exec(
    text.slice(start)
  )
  expect(m).not.toBeNull()
  return m![1]!.replace(/\s+/g, ' ')
}

/** The `Returns` of the overload of `name` that takes `p` alone, on one line */
function oneArgumentReturns(text: string, name: string): string {
  const start = text.indexOf(`\n        ${name}: `)
  expect(start).toBeGreaterThanOrEqual(0)
  const m = /Args: \{\n\s+p: number \| null\n\s+\}\n\s+Returns: ([\s\S]*?)\n\s+SetofOptions/.exec(
    text.slice(start)
  )
  expect(m).not.toBeNull()
  return m![1]!.replace(/\s+/g, ' ')
}

/** The refusals of a declaration of `signature` */
const refusals = (r: GenerateDeclarationsResult, signature: string): string[] =>
  r.diagnostics
    .filter((d) => d.code === DiagnosticCode.OverridesConflict)
    .map((d) => String(d.messageText))
    .filter((m) => m.includes(`'${signature}'`))

/** The declarations that a field is, or is not, NULL: `'*'` is the value of a function that returns a scalar */
const declaring = (
  fns: Record<string, string[]>,
  nullable = false
): string => `export type Overrides = {
  functions: {
${Object.entries(fns)
  .map(
    ([signature, fields]) =>
      `    'public.${signature}': { returns: ${
        fields[0] === '*'
          ? `{ nullable: ${nullable} }`
          : `{ fields: { ${fields.map((f) => `${f}: { nullable: ${nullable} }`).join(', ')} } }`
      }, reason: 'r' },\n`
  )
  .join('')}  }
}
`

// declarations that a column may be NULL, over the routines whose column the tracer must not prove non-null
const MAY_BE_NULL: Record<string, string[]> = {
  's92_star_alias_shadow()': ['v'],
  's92_json_star_alias(integer)': ['v'],
  's92_using_alias()': ['v'],
  's92_call_shadow()': ['v'],
  's92_exists_shadow()': ['v'],
}
// the routines no call reaches the body of, or that return no NULL a call can make: the declaration that they never do holds
const ACCEPTED: Record<string, string[]> = {
  // a call with one argument is ambiguous between the overloads, and one with two is the second's
  's92_ovl(integer)': ['*'],
  's92_ovl_t(integer)': ['v'],
  // a STRICT function over a type no ordinary value of exists: it is called with NULL, and the body does not run
  's92_gts(gtsvector)': ['*'],
}
// the NULL the body returns for a call that resolves to it
const REFUSED: Record<string, string[]> = {
  's92_single(integer)': ['*'],
  's92_gts_array(gtsvector[])': ['*'],
}

let plain: GenerateDeclarationsResult
let nullable: GenerateDeclarationsResult
let accepted: GenerateDeclarationsResult
let refused: GenerateDeclarationsResult
beforeAll(async () => {
  plain = await run('export type Overrides = {}\n')
  nullable = await run(declaring(MAY_BE_NULL, true))
  accepted = await run(declaring(ACCEPTED))
  refused = await run(declaring(REFUSED))
}, 900_000)

let db: Client
beforeAll(async () => {
  db = new Client({ connectionString: await stackDbUrl() })
  await db.connect()
}, 60_000)
afterAll(async () => {
  await db.end()
})

const rows = async (fn: string): Promise<Record<string, unknown>[]> =>
  (await db.query<Record<string, unknown>>(`select * from public.${fn}()`)).rows

describe('an alias on a star does not name the column', () => {
  it('returns the NULL the star names, which shadows the lateral column', async () => {
    expect(await rows('s92_star_alias_shadow')).toEqual([{ v: null }])
    expect(await rows('s91_lateral_alias')).toEqual([{ v: 1 }])
  })

  it('returns the NULL-extended row where the starred column is not the parameter', async () => {
    expect(await rows('s92_json_star_alias')).toEqual([{ v: null }])
    expect(await rows('s91_json_alias')).toEqual([])
  })

  it('proves neither column non-null, and still proves the one an expression alias names (controls)', () => {
    expect(rowOf(plain.text, 's92_star_alias_shadow')).toBe('v: number | null')
    expect(rowOf(plain.text, 's92_json_star_alias')).toBe('v: number | null')
    expect(rowOf(plain.text, 's91_lateral_alias')).toBe('v: number')
    expect(rowOf(plain.text, 's91_json_alias')).toBe('v: number')
  })
})

describe('a USING alias is a namespace', () => {
  it('returns the merged NULL of the inner alias, not the column of the enclosing one', async () => {
    expect(await rows('s92_using_alias')).toEqual([{ v: null }])
    expect(await rows('s92_using_plain')).toEqual([{ v: 1 }])
  })

  it('proves the column of a join with no alias, and not of one with an alias it does not register', () => {
    expect(rowOf(plain.text, 's92_using_alias')).toBe('v: number | null')
    expect(rowOf(plain.text, 's92_using_plain')).toBe('v: number')
  })
})

describe('the nearest relation of a qualifier decides', () => {
  it('calls the function on the nearer relation, which returns NULL or no row', async () => {
    expect(await rows('s92_call_shadow')).toEqual([{ v: null }])
    expect(await rows('s92_exists_shadow')).toEqual([{ v: null }])
    expect(await rows('s92_exists_column')).toEqual([{ v: true }])
  })

  it('proves neither shadowed column non-null, and proves the one the relation has (control)', () => {
    expect(rowOf(plain.text, 's92_call_shadow')).toBe('v: number | null')
    expect(rowOf(plain.text, 's92_exists_shadow')).toBe('v: boolean | null')
    expect(rowOf(plain.text, 's92_exists_column')).toBe('v: boolean')
  })

  it('accepts the declaration that the field may be NULL, with no refusal and no diagnostic', () => {
    expect(nullable.diagnostics).toEqual([])
    for (const signature of Object.keys(MAY_BE_NULL)) {
      expect(refusals(nullable, `public.${signature}`)).toEqual([])
    }
    expect(rowOf(nullable.text, 's92_star_alias_shadow')).toBe('v: number | null')
    expect(rowOf(nullable.text, 's92_json_star_alias')).toBe('v: number | null')
    expect(rowOf(nullable.text, 's92_using_alias')).toBe('v: number | null')
    expect(rowOf(nullable.text, 's92_call_shadow')).toBe('v: number | null')
    expect(rowOf(nullable.text, 's92_exists_shadow')).toBe('v: boolean | null')
  })
})

describe('a certificate needs a call that resolves to the routine', () => {
  it('does not resolve a call with the one argument of either overload', async () => {
    await expect(db.query('select * from public.s92_ovl(1)')).rejects.toThrow(/not unique/)
    await expect(db.query('select * from public.s92_ovl(p => 1)')).rejects.toThrow(/not unique/)
    await expect(db.query('select * from public.s92_ovl_t(1)')).rejects.toThrow(/not unique/)
    expect((await db.query('select * from public.s92_ovl(1, 2)')).rows).toEqual([{ s92_ovl: 1 }])
  })

  it('plans the call with both arguments, whose body returns 1: a scalar set and a TABLE that are never NULL', async () => {
    expect((await db.query('select * from public.s92_ovl(1, 2)')).rows).toEqual([{ s92_ovl: 1 }])
    expect((await db.query('select * from public.s92_ovl_t(1, 2)')).rows).toEqual([{ v: 1 }])
    expect(twoArgumentCall(plain.text, 's92_ovl')).toBe('rows number')
    expect(twoArgumentCall(plain.text, 's92_ovl_t')).toBe('rows PgrstObject<{ v: number }>')
    // the `Returns` of the same overload says the same, and the one-argument sibling (no call reaches it) keeps its NULL
    expect(twoArgumentReturns(plain.text, 's92_ovl')).toBe('number[]')
    expect(twoArgumentReturns(plain.text, 's92_ovl_t')).toBe('{ v: number }[]')
    expect(oneArgumentReturns(plain.text, 's92_ovl')).toBe('(number | null)[]')
    expect(oneArgumentReturns(plain.text, 's92_ovl_t')).toBe('{ v: number | null }[]')
  })

  it('keeps those results, and the `Returns` of the two-argument overload, under the declarations on the siblings', () => {
    expect(twoArgumentCall(accepted.text, 's92_ovl')).toBe('rows number')
    expect(twoArgumentCall(accepted.text, 's92_ovl_t')).toBe('rows PgrstObject<{ v: number }>')
    expect(twoArgumentReturns(accepted.text, 's92_ovl')).toBe('number[]')
    expect(twoArgumentReturns(accepted.text, 's92_ovl_t')).toBe('{ v: number }[]')
    // the declaration is the one-argument overload's: only its `Returns` takes it
    expect(oneArgumentReturns(accepted.text, 's92_ovl')).toBe('number[]')
    expect(oneArgumentReturns(accepted.text, 's92_ovl_t')).toBe('{ v: number }[]')
  })

  it('accepts the declaration over an overload no call reaches (corrected acceptance: a valid declaration)', () => {
    expect(accepted.diagnostics).toEqual([])
    expect(refusals(accepted, 'public.s92_ovl(integer)')).toEqual([])
    expect(refusals(accepted, 'public.s92_ovl_t(integer)')).toEqual([])
  })

  it('returns the NULL of the same body with no sibling, and refuses the declaration over it (control)', async () => {
    expect(await rows('s92_single')).toEqual([{ s92_single: null }])
    const found = refusals(refused, 'public.s92_single(integer)')
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('NULL constant')
  })
})

describe('a certificate needs a type that has a value', () => {
  it('has no ordinary value of gtsvector, so the body runs for no call', async () => {
    await expect(db.query("select public.s92_gts('x')")).rejects.toThrow(/gtsvector/)
    expect(await rows('s92_gts')).toEqual([])
  })

  it('accepts the declaration over it, with no diagnostic at all', () => {
    expect(accepted.diagnostics).toEqual([])
    expect(refusals(accepted, 'public.s92_gts(gtsvector)')).toEqual([])
    expect(rowOf(plain.text, 's92_gts')).toBe('number | null')
    expect(rowOf(accepted.text, 's92_gts')).toBe('number')
  })

  it('runs the body for the empty array of it, and refuses the declaration over it (control)', async () => {
    expect(await rows('s92_gts_array')).toEqual([{ s92_gts_array: null }])
    const found = refusals(refused, 'public.s92_gts_array(gtsvector[])')
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('NULL constant')
  })
})
