import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'
import { Client } from 'pg'

// The thirteenth conformance round of the routine descriptor (migration 91, `s91_*`). Two mechanisms:
//   - the name of a column: PostgreSQL names a column by what the expression is, and a name the tracer cannot read (the
//     column a star of a scalar subquery expands to, a SQL/JSON function) is no name. An unqualified reference never
//     binds to a column whose name is unknown, so it never takes the NULL-ness of a column it may not name;
//   - the routine a certificate is given to: a statement that returns a NULL for every call is a refusal only where a legal
//     call runs the body. A domain argument may make every call raise, or return no row, so a certificate is withheld
//     unless every argument type is known to admit a call.
// A refused declaration spoils the file, so the declarations that must be accepted are made in a run of their own.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const CALLS = [
  's91_lateral_shadow',
  's91_lateral_alias',
  's91_json_name',
  's91_json_alias',
  's91_strict_set',
  's91_strict_table',
  's91_strict_boxes',
  's91_never_scalar',
  's91_pair_arg',
  's91_domain_array_arg',
  's91_no_args',
  's91_int_arg',
  's91_array_arg',
  's91_scalar_arg',
  's91_box_arg',
]
const SOURCE = CALLS.map((f) => `supabase.rpc('${f}')`).join('\n') + '\n'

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

// the routines no call returns a NULL for: the body is not run, or it raises
const ACCEPTED_VALID: Record<string, string[]> = {
  // a STRICT function called with the one value its domain admits runs no body
  's91_strict_set(public.s91_only_null)': ['*'],
  's91_strict_table(public.s91_only_null)': ['v'],
  's91_strict_boxes(public.s91_only_null)': ['id', 'label'],
}
// a NULL that no certificate tells, because the argument type is not known to admit a call (missed refusal)
const ACCEPTED_MISSED: Record<string, string[]> = {
  // the domain admits no value, NULL included: every conversion of a NULL or an integer to it raises. SQL can still pass a
  // NULL that is already of the domain (`(NULL::public.s91_never[])[1]`), and the body then returns the NULL
  's91_never_scalar(public.s91_never)': ['*'],
  's91_pair_arg(public.s90_pair)': ['*'],
  's91_domain_array_arg(public.s91_only_null[])': ['*'],
}
// the body returns the NULL for the call that has no domain in its arguments
const REFUSED: Record<string, string[]> = {
  's91_no_args()': ['*'],
  's91_int_arg(integer)': ['v'],
  's91_array_arg(integer[])': ['*'],
  's91_scalar_arg(text)': ['*'],
  's91_box_arg(public.s90_box)': ['id', 'label'],
}

let plain: GenerateDeclarationsResult
let nullable: GenerateDeclarationsResult
let valid: GenerateDeclarationsResult
let missed: GenerateDeclarationsResult
let refused: GenerateDeclarationsResult
beforeAll(async () => {
  plain = await run('export type Overrides = {}\n')
  nullable = await run(
    declaring({ 's91_lateral_shadow()': ['v'], 's91_json_name(integer)': ['v'] }, true)
  )
  valid = await run(declaring(ACCEPTED_VALID))
  missed = await run(declaring(ACCEPTED_MISSED))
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

describe('column names: a name the tracer cannot read binds no unqualified reference', () => {
  it('returns the NULL the star of a scalar subquery names, which shadows the lateral column', async () => {
    expect(await rows('s91_lateral_shadow')).toEqual([{ v: null }])
    expect(await rows('s91_lateral_alias')).toEqual([{ v: 1 }])
  })

  it('does not prove the column non-null where the name of the star is unknown, and does where an alias names it', () => {
    expect(rowOf(plain.text, 's91_lateral_shadow')).toBe('v: number | null')
    expect(rowOf(plain.text, 's91_lateral_alias')).toBe('v: number')
  })

  it('returns the NULL-extended row where a SQL/JSON function names the column, and no row where an alias does', async () => {
    expect(await rows('s91_json_name')).toEqual([{ v: null }])
    expect(await rows('s91_json_alias')).toEqual([])
  })

  it('does not bind the parameter or the join column to a SQL/JSON name it cannot read', () => {
    expect(rowOf(plain.text, 's91_json_name')).toBe('v: number | null')
    expect(rowOf(plain.text, 's91_json_alias')).toBe('v: number')
  })

  it('accepts the declaration that the field may be NULL, with no refusal and no diagnostic', () => {
    expect(nullable.diagnostics).toEqual([])
    expect(refusals(nullable, 'public.s91_lateral_shadow()')).toEqual([])
    expect(refusals(nullable, 'public.s91_json_name(integer)')).toEqual([])
    expect(rowOf(nullable.text, 's91_lateral_shadow')).toBe('v: number | null')
    expect(rowOf(nullable.text, 's91_json_name')).toBe('v: number | null')
  })
})

describe('routine boundary: a certificate needs a legal call that runs the body', () => {
  it('returns no row for a STRICT function called with the one value its domain admits', async () => {
    expect(await rows('s91_strict_set')).toEqual([])
    expect(await rows('s91_strict_table')).toEqual([])
    expect(await rows('s91_strict_boxes')).toEqual([])
  })

  it('raises for the conversions of a NULL and an integer to a domain that admits no value', async () => {
    await expect(db.query('select public.s91_never_scalar(NULL)')).rejects.toThrow(
      /s91_never_check/
    )
    await expect(db.query('select public.s91_never_scalar(1)')).rejects.toThrow(/s91_never_check/)
  })

  // missed refusal: a NULL of the domain's own type (an element of a NULL array) reaches the body of the function
  it('returns the NULL for a NULL that is already of the domain (missed refusal)', async () => {
    const { rows } = await db.query<{ v: unknown }>(
      'select public.s91_never_scalar((NULL::public.s91_never[])[1]) as v'
    )
    expect(rows).toEqual([{ v: null }])
  })

  it('accepts the declaration, with no diagnostic at all, and applies it (controls)', () => {
    expect(valid.diagnostics).toEqual([])
    for (const signature of Object.keys(ACCEPTED_VALID)) {
      expect(refusals(valid, `public.${signature}`)).toEqual([])
    }
    expect(rowOf(plain.text, 's91_strict_table')).toBe('v: number | null')
    expect(rowOf(valid.text, 's91_strict_table')).toBe('v: number')
    expect(rowOf(valid.text, 's91_strict_set')).toBe('number')
    expect(rowOf(valid.text, 's91_strict_boxes')).toBe('id: number; label: string')
  })

  // missed refusal: the argument is a composite made with CREATE TYPE, or an array of a domain, so no certificate is given
  // although the call that takes the default runs the body and returns the NULL
  it('accepts it where the argument type is not known to admit a call (missed refusal)', async () => {
    expect(await rows('s91_pair_arg')).toEqual([{ s91_pair_arg: null }])
    expect(await rows('s91_domain_array_arg')).toEqual([{ s91_domain_array_arg: null }])
    expect(missed.diagnostics).toEqual([])
    expect(rowOf(missed.text, 's91_pair_arg')).toBe('number')
    expect(rowOf(missed.text, 's91_domain_array_arg')).toBe('number')
    expect(rowOf(missed.text, 's91_never_scalar')).toBe('number')
  })

  it('returns the NULL of a routine whose arguments are none, a built-in, an array and a row type (controls)', async () => {
    expect(await rows('s91_no_args')).toEqual([{ s91_no_args: null }])
    expect(await rows('s91_int_arg')).toEqual([{ v: null }])
    expect(await rows('s91_array_arg')).toEqual([{ s91_array_arg: null }])
    expect(
      (await db.query<{ v: unknown }>('select public.s91_scalar_arg() as v')).rows[0]!.v
    ).toBeNull()
    expect(await rows('s91_box_arg')).toEqual([{ id: null, label: null }])
  })

  it('still refuses the declaration over those routines (controls)', () => {
    for (const signature of [
      's91_no_args()',
      's91_int_arg(integer)',
      's91_array_arg(integer[])',
      's91_scalar_arg(text)',
    ]) {
      const found = refusals(refused, `public.${signature}`)
      expect(found).toHaveLength(1)
      expect(found[0]).toContain('NULL constant')
    }
    expect(refusals(refused, 'public.s91_box_arg(public.s90_box)')).toHaveLength(2)
  })
})
