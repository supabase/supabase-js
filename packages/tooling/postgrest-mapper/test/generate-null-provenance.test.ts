import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject } from './support/project'

// A NULL the query makes itself (a NULL constant, a CASE with no ELSE, the nullable side of an outer join, a grouping
// set that leaves the column out) is no declaration's to remove, wherever it travels: into the rows of a function, the
// result of a scalar function, through a strict operator, through grouping sets. A NULL the data makes, or the one of a
// call that finds no row, is. The objects are those of migration 21 (`s21_*`) and 20 (`s20_*`).

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'

async function run(overrides: string, source: string): Promise<GenerateDeclarationsResult> {
  const p = await createTempProject(acquired, { 'src/app.ts': source, [OVERRIDES]: overrides })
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

const shortened = (text: string): string =>
  text.replaceAll(/import\('[^']*supabase\.overrides\.js'\)/g, 'OV')

/** The entry of the planned select or call `key`, from `'key': {` to its closing brace */
function entryOf(text: string, key: string): string {
  const start = text.indexOf(`'${key}': {`)
  expect(start).toBeGreaterThanOrEqual(0)
  return shortened(text.slice(start, text.indexOf('\n    }', start)))
}

/** The entry of `name` in `SupabaseDatabase['public']['Functions']`, as printed */
function functionEntry(text: string, name: string): string {
  const schema = text.indexOf('\n    public: {\n      Tables: {')
  const functions = text.indexOf('\n      Functions: {', schema)
  const start = text.indexOf(`\n        ${name}: `, functions)
  expect(start).toBeGreaterThan(functions)
  const end = text.slice(start + 1).search(/\n {8}\S/)
  return shortened(`${text.slice(start, start + 1 + end)}\n`)
}

/** The member `column` of `Row` of a relation of `SupabaseDatabase`, as printed */
function rowMember(text: string, relation: string, column: string): string | undefined {
  const schema = text.indexOf('\n    public: {\n      Tables: {')
  const start = text.indexOf(`\n        ${relation}: {\n`, schema)
  const open = text.indexOf('\n          Row: {\n', start)
  const body = text.slice(open, text.indexOf('\n          }', open + 1))
  return body
    .split('\n')
    .find((l) => new RegExp(`^\\s+${column}\\??: `).test(l))
    ?.trim()
}

const conflicts = (r: GenerateDeclarationsResult): string[] =>
  r.diagnostics
    .filter((d) => d.code === DiagnosticCode.OverridesConflict)
    .map((d) => String(d.messageText))

const SOURCE = `
supabase.rpc('s21_account_rows')
supabase.rpc('s21_account_rows').select('id, constant_null, joined_body, secret')
supabase.rpc('int_array_upto', { n: 1 })
supabase.rpc('s21_first_account_name')
supabase.from('s21_account_labels').select('id, label, secret_label, safe_label')
supabase.from('s21_account_rollup').select('id, secret, name, n')
`

/** What contradicts the query: each is refused, and the rest of the file is not applied while one is */
const REFUSED = `export type Overrides = {
  columns: {
    'public.s21_account_labels.label': { read: { nullable: false }, reason: 'every account has a note' },
    'public.s21_account_rollup.name': { read: { nullable: false }, reason: 'the totals row has a name' },
  }
  functions: {
    'public.s21_account_rows()': {
      returns: { fields: { constant_null: { nullable: false }, joined_body: { nullable: false } } },
      reason: 'r',
    },
    'public.int_array_upto(integer)': { returns: { nullable: false }, reason: 'n is never negative' },
  }
}
`

/** What the data alone makes null, or a call that finds no row: declarable */
const KEPT = `export type Overrides = {
  columns: {
    'public.s21_account_labels.secret_label': { read: { nullable: false }, reason: 'every account has a secret' },
    'public.s21_account_rollup.secret': { read: { nullable: false }, reason: 'every account has a secret' },
  }
  functions: {
    'public.s21_account_rows()': {
      returns: { fields: { secret: { nullable: false } } },
      reason: 'every account has a secret',
    },
    'public.s21_first_account_name()': { returns: { nullable: false }, reason: 'there is always an account' },
  }
}
`

let refused: GenerateDeclarationsResult
let kept: GenerateDeclarationsResult
beforeAll(async () => {
  refused = await run(REFUSED, SOURCE)
  kept = await run(KEPT, SOURCE)
}, 240_000)

describe('a declaration over a NULL the query makes is refused, over one the data makes it is kept', () => {
  it('refuses each declaration that contradicts the query, and names the NULL the query makes (F1, F2, F3, F17)', () => {
    const messages = conflicts(refused)
    expect(messages).toHaveLength(5)
    for (const needle of [
      /constant_null/,
      /joined_body/,
      /int_array_upto/,
      /s21_account_labels\.label/,
      /s21_account_rollup\.name/,
    ]) {
      expect(messages.filter((m) => needle.test(m))).toHaveLength(1)
    }
    expect(messages.every((m) => /query/.test(m))).toBe(true)
    expect(refused.diagnostics.filter((d) => d.code !== DiagnosticCode.OverridesConflict)).toEqual(
      []
    )
  })

  it('accepts the declarations over a NULL only the data makes, and prints what they say', () => {
    expect(conflicts(kept)).toEqual([])
    expect(kept.diagnostics).toEqual([])
  })

  it('F1: the rows of a function keep the NULL their body makes, the data’s NULL is declarable', () => {
    const planned = entryOf(kept.text, 'f|public|s21_account_rows|*')
    expect(/row: PgrstObject<\{ (.*?) \}>/.exec(planned)?.[1]).toBe(
      'id: number; constant_null: string | null; joined_body: string | null; secret: string'
    )
    const returns = functionEntry(kept.text, 's21_account_rows')
    expect(returns).toContain('constant_null: string | null')
    expect(returns).toContain('joined_body: string | null')
    expect(returns).toContain('secret: string\n')
    expect(returns).toContain('id: number\n')
  })

  it('F2: a scalar that returns NULL by its CASE stays nullable, one whose only NULL is a missing row is declarable', () => {
    expect(functionEntry(kept.text, 's21_first_account_name')).toContain('Returns: string\n')
    expect(functionEntry(refused.text, 'int_array_upto')).toContain('Returns: number[] | null')
  })

  it('F3: a strict operator over the NULL-extended side of an outer join keeps the NULL, the data’s is declarable', () => {
    expect(rowMember(kept.text, 's21_account_labels', 'label')).toBe('label: string | null')
    expect(rowMember(kept.text, 's21_account_labels', 'secret_label')).toBe('secret_label: string')
    // COALESCE clears the NULL the join made
    expect(rowMember(kept.text, 's21_account_labels', 'safe_label')).toBe('safe_label: string')
  })

  it('F17: a column in every grouping set keeps its proof and its declaration, one a set leaves out does not', () => {
    expect(rowMember(kept.text, 's21_account_rollup', 'id')).toBe('id: number')
    expect(rowMember(kept.text, 's21_account_rollup', 'secret')).toBe('secret: string')
    expect(rowMember(kept.text, 's21_account_rollup', 'name')).toBe('name: string | null')
  })
})

describe('Functions Returns and the planned rows of the same function agree (F10)', () => {
  it('prints a column the trace proves non-null without the null the rows do not have', async () => {
    const r = await run(
      'export type Overrides = {}\n',
      `supabase.rpc('function_returning_set_of_rows')\nsupabase.rpc('s21_account_rows')\n`
    )
    const planned = entryOf(r.text, 'f|public|function_returning_set_of_rows|*')
    expect(/row: PgrstObject<\{ username: string;/.test(planned)).toBe(true)
    expect(functionEntry(r.text, 'function_returning_set_of_rows')).toContain('username: string\n')
    // no claims at all on the rows of s21_account_rows: Returns and the planned rows say the same
    expect(functionEntry(r.text, 's21_account_rows')).toContain('id: number\n')
    expect(functionEntry(r.text, 's21_account_rows')).toContain('secret: string | null\n')
  }, 180_000)
})
