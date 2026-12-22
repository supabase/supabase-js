import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'

// The rows of a function are traced for the overload they belong to and no other, and a file that declares a field of
// them is told what the trace proves of it. The objects are those of migration 27 (`s27_*`) and 21 (`s21_*`).

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'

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

const SOURCE = `
supabase.rpc('s27_f', { a: 1 }).select('id, label, note')
supabase.rpc('s27_g', { a: 1 }).select('id, label, note')
supabase.rpc('s27_last_id')
supabase.rpc('s27_notes')
supabase.rpc('s27_one')
supabase.rpc('s21_account_rows')
`

/** The entry of `name` in `SupabaseDatabase['public']['Functions']`, as printed */
function functionEntry(text: string, name: string): string {
  const schema = text.indexOf('\n    public: {\n      Tables: {')
  const functions = text.indexOf('\n      Functions: {', schema)
  const start = text.indexOf(`\n        ${name}: `, functions)
  expect(start).toBeGreaterThan(functions)
  const end = text.slice(start + 1).search(/\n {8}\S/)
  return `${text.slice(start, start + 1 + end)}\n`
}

/** The row of the planned call `key`, as printed */
function plannedRow(text: string, key: string): string {
  const start = text.indexOf(`'${key}': {`)
  expect(start).toBeGreaterThanOrEqual(0)
  return /row: PgrstObject<\{ (.*?) \}>/.exec(
    text.slice(start, text.indexOf('\n    }', start))
  )![1]!
}

const messages = (
  r: GenerateDeclarationsResult,
  code: (typeof DiagnosticCode)[keyof typeof DiagnosticCode]
): string[] => r.diagnostics.filter((d) => d.code === code).map((d) => String(d.messageText))

const manifestOf = (r: GenerateDeclarationsResult) => JSON.parse(r.overrides!.manifest.text)

describe('F6: the trace of a body is the trace of the overload whose argument types are its own', () => {
  let plain: GenerateDeclarationsResult
  beforeAll(async () => {
    plain = await run('export type Overrides = {}\n')
  }, 180_000)

  it('does not give a PL/pgSQL overload of `jsonb` the trace of the SQL overload of `s27_personal.jsonb`', () => {
    // the rows of the PL/pgSQL body are synthetic: nothing proves a field of them
    expect(plannedRow(plain.text, 'f|public|s27_f|id, label, note')).toBe(
      'id: number | null; label: string | null; note: string | null'
    )
    const returns = functionEntry(plain.text, 's27_f')
    expect(returns).toContain('label: string | null')
    expect(returns).not.toMatch(/label: string\n/)
  })

  it('keeps the proof of the only SQL overload of `jsonb`', () => {
    expect(plannedRow(plain.text, 'f|public|s27_g|id, label, note')).toBe(
      'id: number; label: string; note: string | null'
    )
    expect(functionEntry(plain.text, 's27_g')).toMatch(/label: string\n/)
  })

  it('types the data of the call the same way', () => {
    const checked = typecheckConsumer({
      files: {
        'db.d.ts': plain.text,
        'helpers.ts': `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`,
        'app.ts': `
import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
const f = supabase.rpc('s27_f', { a: 1 }).select('id, label, note')
export type F = Expect<Equal<Data<typeof f>, { id: number | null; label: string | null; note: string | null }[]>>
const g = supabase.rpc('s27_g', { a: 1 }).select('id, label, note')
export type G = Expect<Equal<Data<typeof g>, { id: number; label: string; note: string | null }[]>>
`,
      },
    })
    expect(checked.byFile.get('app.ts') ?? []).toEqual([])
  }, 180_000)
})

describe('F9: a file declares the field of a traced SQL function nothing stored proves', () => {
  it('removes the NULL of an empty-input aggregate and of a computed value, over the rows of a set', async () => {
    const r = await run(`export type Overrides = {
  functions: {
    'public.s27_last_id()': { returns: { fields: { last_id: { nullable: false } } }, reason: 'there is always an item' },
    'public.s27_notes()': { returns: { fields: { note_label: { nullable: false } } }, reason: 'every item has a note' },
  }
}
`)
    expect(r.diagnostics).toEqual([])
    expect(r.warnings).toEqual([])
    expect(plannedRow(r.text, 'f|public|s27_last_id|*')).toBe('last_id: number')
    expect(plannedRow(r.text, 'f|public|s27_notes|*')).toBe('id: number; note_label: string')
    expect(functionEntry(r.text, 's27_last_id')).toContain('last_id: number\n')
    expect(functionEntry(r.text, 's27_notes')).toContain('note_label: string\n')
    expect(manifestOf(r).claims.map((c: { redundant: boolean }) => c.redundant)).toEqual([
      false,
      false,
    ])
  }, 180_000)

  it('accepts a NULL the query makes where the statement reads a stored relation (a missed refusal)', async () => {
    const r = await run(`export type Overrides = {
  functions: {
    'public.s21_account_rows()': { returns: { fields: { constant_null: { nullable: false } } }, reason: 'r' },
  }
}
`)
    // missed refusal (outside the refusal grammar): the statement joins stored tables, and the certifier reads neither
    expect(messages(r, DiagnosticCode.OverridesConflict)).toEqual([])
    expect(plannedRow(r.text, 'f|public|s21_account_rows|*')).toContain('constant_null: string')
    expect(plannedRow(r.text, 'f|public|s21_account_rows|*')).not.toContain(
      'constant_null: string | null'
    )
  }, 180_000)

  it('keeps the null row of a single composite', async () => {
    const r = await run(`export type Overrides = {
  functions: {
    'public.s27_one()': { returns: { fields: { label: { nullable: false } } }, reason: 'r' },
  }
}
`)
    expect(r.warnings).toEqual([expect.stringMatching(/'label' is not kept/)])
    expect(plannedRow(r.text, 'f|public|s27_one|*')).toContain('label: string | null')
  }, 180_000)
})

describe('F15: the declaration of a field of a function is judged by what the trace proves of it', () => {
  it('refuses nullable: true over a field the trace proves never NULL', async () => {
    const r = await run(`export type Overrides = {
  functions: {
    'public.s21_account_rows()': { returns: { fields: { id: { nullable: true }, secret: { nullable: true } } }, reason: 'r' },
  }
}
`)
    // `id` is the stored primary key, `secret` can be NULL: the acknowledgement of the first contradicts the trace
    const conflicts = messages(r, DiagnosticCode.OverridesConflict)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]).toMatch(/'id'.*never NULL/)
    expect(r.warnings).toEqual([expect.stringMatching(/nullable: true for 'secret'.*already says/)])
  }, 180_000)

  it('classifies nullable: false over a field the trace proves never NULL as redundant, a field it does not as effective', async () => {
    const proven = await run(`export type Overrides = {
  functions: {
    'public.s21_account_rows()': { returns: { fields: { id: { nullable: false } } }, reason: 'r' },
  }
}
`)
    expect(proven.warnings).toEqual([expect.stringMatching(/'id'.*already proves/)])
    const [claim] = manifestOf(proven).claims
    expect(claim).toMatchObject({ routine: 'public.s21_account_rows()', redundant: true })
    expect(claim.applied).toEqual([])

    const open = await run(`export type Overrides = {
  functions: {
    'public.s21_account_rows()': { returns: { fields: { secret: { nullable: false } } }, reason: 'r' },
  }
}
`)
    expect(open.diagnostics).toEqual([])
    expect(open.warnings).toEqual([])
    const [effective] = manifestOf(open).claims
    expect(effective).toMatchObject({ routine: 'public.s21_account_rows()', redundant: false })
    expect(effective.applied.length).toBeGreaterThan(0)
  }, 240_000)
})
