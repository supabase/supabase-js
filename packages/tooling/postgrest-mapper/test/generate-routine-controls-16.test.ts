import { generateDeclarations, routineOverload, routineOverloads } from '../src'
import type { AcquiredSchema, GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'
import { Client } from 'pg'

// The sixteenth conformance round of the routine descriptor (migration 94, `s94_*`). Three mechanisms:
//   - a foreign key proves a join only where its equality is the join's: the two columns are of one type (a `char(1)` key
//     of a `text` column is accepted with trailing spaces the `text` equality of the join tells apart);
//   - a CTE that reads a column of the query around it gives the join no key to prove, in the trace and in the retrace
//     that assumes every stored column non-null (a declaration about `s73_parent.label` removes that column's NULL only);
//   - a function with no sibling count (a snapshot taken before the mapper kept it) is not known to have no sibling, so no
//     certificate refuses a declaration over it.
// A refused declaration spoils the file, so the declarations that must be accepted are made in a run of their own.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const CALLS = [
  's94_cte_char_label',
  's94_direct_char_label',
  's94_same_label',
  's94_cte_s73_label',
  's93_mix',
  's93_sole',
]
const SOURCE = CALLS.map((f) => `supabase.rpc('${f}')`).join('\n') + '\n'

async function run(
  overrides: string,
  schema: AcquiredSchema = acquired
): Promise<GenerateDeclarationsResult> {
  const p = await createTempProject(schema, { 'src/app.ts': SOURCE, [OVERRIDES]: overrides })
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

/** The row the planned call of `name` returns, as printed: `label: string | null` */
function rowOf(text: string, name: string): string {
  const row = /row: (?:PgrstObject<\{ (.*?) \}>|(.*))\n/.exec(entryOf(text, `f|public|${name}|*`))
  expect(row).not.toBeNull()
  return (row![1] ?? row![2])!.trim()
}

/** The `Returns` the generator publishes for `name` in `Database['public']['Functions']` */
function returnsOf(text: string, name: string): string {
  const m = new RegExp(
    `\\n\\s+${name}: \\{\\n[\\s\\S]*?\\n\\s+Returns:[\\s\\S]*?\\n\\s+(?:SetofOptions|\\}\\n)`
  ).exec(text)
  expect(m).not.toBeNull()
  return m![0]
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
  nullable: boolean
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

const column = (key: string): string => `export type Overrides = {
  columns: { '${key}': { read: { nullable: false }, reason: 'r' } }
}
`

// the label of the left join of a `text` key to the `char(1)` key it references is NULL, which the declaration says it may be
const MAY_BE_NULL: Record<string, string[]> = {
  's94_cte_char_label()': ['label'],
  's94_direct_char_label()': ['label'],
}

let plain: GenerateDeclarationsResult
let nullable: GenerateDeclarationsResult
let storedLabel: GenerateDeclarationsResult
let accepted: GenerateDeclarationsResult
let refused: GenerateDeclarationsResult
let offline: GenerateDeclarationsResult
let older: AcquiredSchema
beforeAll(async () => {
  // the snapshot an acquisition that did not count the siblings wrote: the field is absent from the entry of `s93_mix`
  older = {
    ...acquired,
    supplementary: {
      ...acquired.supplementary,
      functions: acquired.supplementary.functions.map((f) => {
        if (f.name !== 's93_mix') return f
        const { siblings: _siblings, ...rest } = f
        return rest
      }),
    },
  }
  plain = await run('export type Overrides = {}\n')
  nullable = await run(declaring(MAY_BE_NULL, true))
  storedLabel = await run(column('public.s73_parent.label'))
  accepted = await run(declaring({ 's93_mix()': ['*'] }, false))
  refused = await run(declaring({ 's93_sole()': ['*'] }, false))
  offline = await run(declaring({ 's93_mix()': ['*'] }, false), older)
}, 900_000)

let db: Client
beforeAll(async () => {
  db = new Client({ connectionString: await stackDbUrl() })
  await db.connect()
}, 60_000)
afterAll(async () => {
  await db.end()
})

const rows = async (fn: string, order = ''): Promise<Record<string, unknown>[]> =>
  (await db.query<Record<string, unknown>>(`select * from public.${fn}() ${order}`)).rows

describe('a foreign key between two types does not prove a join of the other equality', () => {
  it('returns the NULL of the join: `char(1)` accepts the key `A ` that `text` tells from `A`', async () => {
    expect(await rows('s94_cte_char_label')).toEqual([{ label: null }])
    expect(await rows('s94_direct_char_label')).toEqual([{ label: null }])
  })

  it('publishes the label as nullable, read through a correlated CTE and directly, in the call and in `Returns`', () => {
    for (const name of ['s94_cte_char_label', 's94_direct_char_label']) {
      expect(rowOf(plain.text, name)).toBe('label: string | null')
      expect(returnsOf(plain.text, name)).toContain('label: string | null')
    }
  })

  it('accepts the declaration that the label may be NULL (no refusal)', () => {
    expect(nullable.diagnostics).toEqual([])
    for (const signature of Object.keys(MAY_BE_NULL)) {
      expect(refusals(nullable, `public.${signature}`)).toEqual([])
    }
    expect(rowOf(nullable.text, 's94_cte_char_label')).toBe('label: string | null')
    expect(rowOf(nullable.text, 's94_direct_char_label')).toBe('label: string | null')
  })

  it('still proves the join of a foreign key whose two columns are of one type (control)', async () => {
    expect(await rows('s94_same_label')).toEqual([{ label: 'one' }])
    expect(rowOf(plain.text, 's94_same_label')).toBe('label: string')
    expect(returnsOf(plain.text, 's94_same_label')).toContain('label: string')
    expect(returnsOf(plain.text, 's94_same_label')).not.toContain('string | null')
  })
})

describe('a declaration about a stored column is no declaration about a join read through a CTE', () => {
  it('returns the NULL of the join: the NULL key still makes its one row', async () => {
    expect(await rows('s94_cte_s73_label', 'order by label nulls last')).toEqual([
      { label: 'one' },
      { label: null },
    ])
  })

  it('keeps the label nullable without the declaration and with it, in the call and in `Returns`', () => {
    expect(rowOf(plain.text, 's94_cte_s73_label')).toBe('label: string | null')
    expect(storedLabel.diagnostics).toEqual([])
    expect(rowOf(storedLabel.text, 's94_cte_s73_label')).toBe('label: string | null')
    expect(returnsOf(storedLabel.text, 's94_cte_s73_label')).toContain('label: string | null')
  })
})

describe('a certificate needs the sibling count of a snapshot to say there is none', () => {
  it('counts the siblings of a fresh acquisition: 1 for the function beside a procedure, 0 for the sole one', () => {
    const count = (name: string): number | undefined =>
      acquired.supplementary.functions.find((f) => f.name === name)?.siblings
    expect(count('s93_mix')).toBe(1)
    expect(count('s93_sole')).toBe(0)
    expect(count('s94_cte_char_label')).toBe(0)
  })

  it('refuses the declaration over the sole function of a fresh acquisition (control)', () => {
    const found = refusals(refused, 'public.s93_sole()')
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('NULL constant')
  })

  it('accepts the declaration over the function beside a procedure of a fresh acquisition', () => {
    expect(accepted.diagnostics).toEqual([])
    expect(refusals(accepted, 'public.s93_mix()')).toEqual([])
  })

  it('accepts it from a snapshot with no sibling count (a valid declaration: no refusal)', () => {
    expect(
      (older.supplementary.functions.find((f) => f.name === 's93_mix') as { siblings?: number })
        .siblings
    ).toBeUndefined()
    expect(offline.diagnostics).toEqual([])
    expect(refusals(offline, 'public.s93_mix()')).toEqual([])
  })

  it('describes the function the same way singly and with its overloads, with and without the count', () => {
    for (const supplementary of [acquired.supplementary, older.supplementary]) {
      const all = routineOverloads(supplementary)
      for (const fn of supplementary.functions) {
        const plural = all.find((o) => o.signature === routineOverload(fn).signature)
        expect(routineOverload(fn).overloaded).toBe(plural?.overloaded)
      }
    }
    const overloaded = (s: AcquiredSchema['supplementary'], name: string): true | undefined =>
      routineOverload(s.functions.find((f) => f.name === name)!).overloaded
    expect(overloaded(acquired.supplementary, 's93_mix')).toBe(true)
    expect(overloaded(older.supplementary, 's93_mix')).toBe(true)
    expect(overloaded(acquired.supplementary, 's93_sole')).toBeUndefined()
  })
})
