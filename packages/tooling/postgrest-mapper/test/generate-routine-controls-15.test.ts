import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'
import { Client } from 'pg'

// The fifteenth conformance round of the routine descriptor (migration 93, `s93_*`). Three mechanisms:
//   - the name of a FROM item the tracer does not read: a table function (`JSON_TABLE`, `XMLTABLE`) or a function of an
//     expression is a relation of the name PostgreSQL gives it, and a qualifier is read in it, never in an enclosing query
//     that has the name too;
//   - the scope of a CTE: that of the query around it (a LATERAL item, a sublink), not an empty one, so a qualifier of the
//     enclosing query is read in its relation and no function parameter;
//   - the routines a certificate is given to: none with another `pg_proc` entry of the same schema and name, whatever kind
//     it is (a procedure with a default can make a call by the name ambiguous).
// A refused declaration spoils the file, so the declarations that must be accepted are made in a run of their own.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const CALLS = [
  's93_json_table_name',
  's93_xmltable_name',
  's93_expression_name',
  's93_outer_qualifier',
  's93_probe',
  's93_cte_outer',
  's93_sole',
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

// declarations that a column may be NULL, over the routines whose column the tracer must not prove non-null
const MAY_BE_NULL: Record<string, string[]> = {
  's93_json_table_name()': ['v'],
  's93_xmltable_name()': ['v'],
  's93_expression_name()': ['v'],
  's93_probe(integer)': ['v'],
}
// the routines no call reaches the body of, and one whose call does but whose overload the certifier is not given
const ACCEPTED: Record<string, string[]> = {
  // a call with no argument is ambiguous between the function and the procedure, and one with an argument is the procedure's
  's93_mix()': ['*'],
  // a missed refusal: `s93_reach(1)` runs this body, and the sibling is why the certifier gives no certificate
  's93_reach(integer)': ['*'],
}
// the NULL the body returns for a call that resolves to it
const REFUSED: Record<string, string[]> = {
  's93_sole()': ['*'],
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

describe('a FROM item the tracer does not read has a name', () => {
  it('reads the qualifier in the item, which returns NULL, not in the enclosing relation of the name', async () => {
    expect(await rows('s93_json_table_name')).toEqual([{ v: null }])
    expect(await rows('s93_xmltable_name')).toEqual([{ v: null }])
    expect(await rows('s93_expression_name')).toEqual([{ v: null }])
    expect(await rows('s93_outer_qualifier')).toEqual([{ v: 1 }])
  })

  it('proves none of the three columns non-null, and still proves one read in the enclosing relation (control)', () => {
    expect(rowOf(plain.text, 's93_json_table_name')).toBe('v: number | null')
    expect(rowOf(plain.text, 's93_xmltable_name')).toBe('v: number | null')
    expect(rowOf(plain.text, 's93_expression_name')).toBe('v: number | null')
    expect(rowOf(plain.text, 's93_outer_qualifier')).toBe('v: number')
  })
})

describe('a CTE is read in the scope of the query around it', () => {
  it('calls the function on the relation of the enclosing query, which returns no row: the subquery is NULL', async () => {
    expect(await rows('s93_probe')).toEqual([{ v: null }])
    expect(await rows('s93_cte_outer')).toEqual([{ v: 1 }])
  })

  it('proves the first nullable, and the column of an enclosing relation the CTE reads (control)', () => {
    expect(rowOf(plain.text, 's93_probe')).toBe('v: boolean | null')
    expect(rowOf(plain.text, 's93_cte_outer')).toBe('v: number')
  })
})

describe('the declarations that a field may be NULL are accepted', () => {
  it('has no refusal and no diagnostic', () => {
    expect(nullable.diagnostics).toEqual([])
    for (const signature of Object.keys(MAY_BE_NULL)) {
      expect(refusals(nullable, `public.${signature}`)).toEqual([])
    }
    expect(rowOf(nullable.text, 's93_json_table_name')).toBe('v: number | null')
    expect(rowOf(nullable.text, 's93_xmltable_name')).toBe('v: number | null')
    expect(rowOf(nullable.text, 's93_expression_name')).toBe('v: number | null')
    expect(rowOf(nullable.text, 's93_probe')).toBe('v: boolean | null')
  })
})

describe('a certificate needs a call that resolves to the routine, whatever the other routines are', () => {
  it('does not resolve a call with no argument, and resolves one with an argument to the procedure', async () => {
    await expect(db.query('select * from public.s93_mix()')).rejects.toThrow(/not unique/)
    await expect(db.query('select * from public.s93_mix(1)')).rejects.toThrow(/is a procedure/)
  })

  it('accepts the declaration over the function (corrected acceptance: a valid declaration)', () => {
    expect(accepted.diagnostics).toEqual([])
    expect(refusals(accepted, 'public.s93_mix()')).toEqual([])
  })

  it('returns the NULL of the same body with no sibling, and refuses the declaration over it (control)', async () => {
    expect(await rows('s93_sole')).toEqual([{ s93_sole: null }])
    const found = refusals(refused, 'public.s93_sole()')
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('NULL constant')
  })

  it('accepts the declaration over an overload a call reaches, which returns the NULL (missed refusal)', async () => {
    expect((await db.query('select * from public.s93_reach(1)')).rows).toEqual([
      { s93_reach: null },
    ])
    expect(refusals(accepted, 'public.s93_reach(integer)')).toEqual([])
  })
})
