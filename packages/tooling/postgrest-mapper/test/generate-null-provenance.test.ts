import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { TYPE_HELPERS, typecheckConsumer } from './support/consumer'
import { createTempProject } from './support/project'

// A NULL the query makes itself (a NULL constant, a CASE with no ELSE, the nullable side of an outer join) is no
// declaration's to remove, wherever it travels: into the rows of a function, the result of a scalar function, through a
// strict operator. A NULL the data makes, or the one of a call that finds no row, is. GROUPING SETS, ROLLUP and CUBE are
// an opaque boundary: every column is nullable, and a declaration over one is no contradiction. The objects are those of
// migration 21 (`s21_*`) and 20 (`s20_*`).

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
  }
  functions: {
    'public.s21_account_rows()': {
      returns: { fields: { constant_null: { nullable: false }, joined_body: { nullable: false } } },
      reason: 'r',
    },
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
    // the NULL of its CASE is the query's, but the other branch is a value of a type the tracer does not read, converted
    // to the declared one: a conversion it cannot see may be a cast function called for NULL, so the refusal is a miss
    'public.int_array_upto(integer)': { returns: { nullable: false }, reason: 'n is never negative' },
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
  it('refuses each declaration that contradicts the query, and names the NULL the query makes (F1, F2, F3)', () => {
    const messages = conflicts(refused)
    expect(messages).toHaveLength(3)
    for (const needle of [/constant_null/, /joined_body/, /s21_account_labels\.label/]) {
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

  it('a NULL the query makes in a value of a type the tracer does not read is a miss: its declaration is accepted (c27: N)', () => {
    expect(conflicts(kept).filter((m) => /int_array_upto/.test(m))).toEqual([])
    expect(functionEntry(kept.text, 'int_array_upto')).toContain('Returns: number[]\n')
  })

  it('F3: a strict operator over the NULL-extended side of an outer join keeps the NULL, the data’s is declarable', () => {
    expect(rowMember(kept.text, 's21_account_labels', 'label')).toBe('label: string | null')
    expect(rowMember(kept.text, 's21_account_labels', 'secret_label')).toBe('secret_label: string')
    // COALESCE clears the NULL the join made
    expect(rowMember(kept.text, 's21_account_labels', 'safe_label')).toBe('safe_label: string')
  })

  it('a grouping sets view is an opaque boundary: every column is nullable, and a declaration over one is no contradiction', () => {
    expect(rowMember(kept.text, 's21_account_rollup', 'id')).toBe('id: number | null')
    expect(rowMember(kept.text, 's21_account_rollup', 'secret')).toBe('secret: string')
    expect(rowMember(kept.text, 's21_account_rollup', 'name')).toBe('name: string | null')
    expect(conflicts(kept).filter((m) => /s21_account_rollup/.test(m))).toEqual([])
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

// ---- NULLs the query makes, kept through every step (migration 26, `s26_*`) --------------------------------------------
//
// A declaration that removes a NULL is accepted only where the query cannot return it. Each object here has such a NULL
// that a step of the trace used to lose: a grouping by an output alias, the second of two operators, a STRICT function
// whose body returns NULL for a non-null argument. `s26_noted_rows` is the converse: a WHERE has matched the join, so the
// NULL is no longer the query's. The generated declarations are read the way an application reads them.

const CONSUMER_HELPERS = `${TYPE_HELPERS}
type Ok<P> = Awaited<P> extends infer R ? (R extends { error: null } ? R : never) : never
export type Data<P> = Ok<P> extends { data: infer D } ? D : never
`
const PRELUDE = `import type { PostgrestClient } from '@supabase/postgrest-js'
import type { Data, Equal, Expect } from './helpers'
declare const supabase: PostgrestClient
`

/** What the database makes of the objects of migration 26, with or without a declaration over them */
const HONEST = `
const labels = supabase.from('s26_account_labels').select('id, label, lacks_first, safe_label')
export type Labels = Expect<Equal<Data<typeof labels>, { id: number; label: string | null; lacks_first: boolean | null; safe_label: string }[]>>
const labelRows = supabase.rpc('s26_label_rows').select('id, label, lacks_first')
export type LabelRows = Expect<Equal<Data<typeof labelRows>, { id: number; label: string | null; lacks_first: boolean | null }[]>>
const marker = supabase.rpc('s26_marker_rows').select('marker, n')
export type Marker = Expect<Equal<Data<typeof marker>, { marker: number | null; n: number | null }[]>>
const flagged = supabase.rpc('s26_flag_rows').select('flagged, n')
export type Flagged = Expect<Equal<Data<typeof flagged>, { flagged: boolean | null; n: number | null }[]>>
const identity = supabase.rpc('s26_identity_rows').select('id, n')
export type Identity = Expect<Equal<Data<typeof identity>, { id: number | null; n: number | null }[]>>
const noted = supabase.rpc('s26_noted_rows').select('body, shout, other')
export type Noted = Expect<Equal<Data<typeof noted>, { body: string; shout: string; other: string | null }[]>>
const checked = supabase.rpc('s26_checked_label', { n: -1 })
export type Checked = Expect<Equal<Data<typeof checked>, string | null>>
`
const PLAIN = `
const plain = supabase.rpc('s26_plain_label', { n: 1 })
export type Plain = Expect<Equal<Data<typeof plain>, string>>
`

async function runConsumer(
  overrides: string,
  app: string
): Promise<{ result: GenerateDeclarationsResult; rejected: string[] }> {
  const source = `${PRELUDE}${app}`
  const p = await createTempProject(acquired, { 'src/app.ts': source, [OVERRIDES]: overrides })
  let result: GenerateDeclarationsResult
  try {
    result = await generateDeclarations({
      configFileName: p.configFileName,
      options: { ...p.options, defaultSchema: 'public', unplanned: 'error', overrides: OVERRIDES },
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
  } finally {
    p.remove()
  }
  const text = result.text.replaceAll(
    /import\('[^']*supabase\.overrides\.js'\)/g,
    "import('./supabase.overrides.js')"
  )
  const checked = typecheckConsumer({
    files: {
      'db.d.ts': text,
      'supabase.overrides.ts': overrides,
      'helpers.ts': CONSUMER_HELPERS,
      'app.ts': source,
    },
  })
  const lines = source.split('\n')
  const rejected = [...checked.byFile.entries()].flatMap(([file, errors]) =>
    errors.map((error) => {
      const line = file === 'app.ts' ? Number(/^app\.ts:(\d+) /.exec(error)?.[1]) : NaN
      return /^export type (\w+)/.exec(lines[line - 1] ?? '')?.[1] ?? error
    })
  )
  return { result, rejected }
}

/**
 * Each contradicts the query. They run one by one: a refused declaration holds back the rest of its file, so a consumer
 * could not tell a refusal from a declaration that was accepted and changed no type
 */
const REFUSED_26: [declaration: string, names: string, overrides: string][] = [
  [
    's26_account_labels.label',
    'label',
    `columns: { 'public.s26_account_labels.label': { read: { nullable: false }, reason: 'r' } }`,
  ],
  [
    's26_account_labels.lacks_first',
    'lacks_first',
    `columns: { 'public.s26_account_labels.lacks_first': { read: { nullable: false }, reason: 'r' } }`,
  ],
  [
    's26_label_rows().label',
    'label',
    `functions: { 'public.s26_label_rows()': { returns: { fields: { label: { nullable: false } } }, reason: 'r' } }`,
  ],
  [
    's26_label_rows().lacks_first',
    'lacks_first',
    `functions: { 'public.s26_label_rows()': { returns: { fields: { lacks_first: { nullable: false } } }, reason: 'r' } }`,
  ],
].map(([declaration, names, body]) => [
  declaration!,
  names!,
  `export type Overrides = { ${body} }\n`,
])

/**
 * The NULLs that the tracer no longer tells (round 9), so the declarations that remove them are accepted: a documented
 * missed refusal each. `s26_noted_rows().other` is the NULL of a second outer join under a WHERE that reads the first
 * one's column (F5: the filter may reject the rows of that NULL too), and `s26_checked_label` returns the NULL of a CASE
 * whose condition reads its argument (F6: whether a row takes the branch is the data's choice)
 */
const MISSED_26 = [
  [
    's26_noted_rows().other',
    `export type Overrides = { functions: { 'public.s26_noted_rows()': { returns: { fields: { other: { nullable: false } } }, reason: 'r' } } }\n`,
  ],
  [
    's26_checked_label(integer)',
    `export type Overrides = { functions: { 'public.s26_checked_label(integer)': { returns: { nullable: false }, reason: 'n is never negative' } } }\n`,
  ],
] as const

/** The NULL of a STRICT function that only a NULL argument makes, and what the query no longer makes: declarable */
const KEPT_26 = `export type Overrides = {
  functions: {
    'public.s26_plain_label(integer)': { returns: { nullable: false }, reason: 'the argument is never null' },
    'public.s26_noted_rows()': { returns: { fields: { body: { nullable: false }, shout: { nullable: false } } }, reason: 'r' },
  }
}
`

describe('a NULL the query makes is kept through every step of the trace (c10a)', () => {
  it.each(REFUSED_26)(
    'F1, F2, F5: refuses nullable: false over %s, and the types an application reads stay the honest ones',
    async (_declaration, names, overrides) => {
      const { result, rejected } = await runConsumer(overrides, HONEST)
      const messages = conflicts(result)
      expect(messages).toHaveLength(1)
      expect(messages[0]).toMatch(/query/)
      expect(messages[0]).toContain(`'${names}'`.replace("'its result'", 'its result'))
      expect(result.diagnostics.filter((d) => d.code !== DiagnosticCode.OverridesConflict)).toEqual(
        []
      )
      expect(rejected).toEqual([])
    },
    180_000
  )

  it.each(MISSED_26)(
    'F5, F6: accepts nullable: false over %s, a missed refusal (the tracer withholds the NULL)',
    async (_declaration, overrides) => {
      const { result } = await runConsumer(overrides, HONEST)
      expect(conflicts(result)).toEqual([])
      expect(result.diagnostics).toEqual([])
    },
    180_000
  )

  describe('what the declarations may remove', () => {
    let kept: Awaited<ReturnType<typeof runConsumer>>
    beforeAll(async () => {
      kept = await runConsumer(KEPT_26, `${HONEST}${PLAIN}`)
    }, 180_000)

    it('F10: a join the WHERE matched is no contradiction', () => {
      expect(conflicts(kept.result)).toEqual([])
      expect(kept.result.diagnostics).toEqual([])
      const planned = entryOf(kept.result.text, 'f|public|s26_noted_rows|*')
      expect(/row: PgrstObject<\{ (.*?) \}>/.exec(planned)?.[1]).toBe(
        'body: string; shout: string; other: string | null'
      )
    })

    it('F5: a STRICT function whose body makes no NULL of its own still takes the declaration', () => {
      expect(kept.rejected).toEqual([])
      expect(functionEntry(kept.result.text, 's26_plain_label')).toContain('Returns: string\n')
      expect(functionEntry(kept.result.text, 's26_checked_label')).toContain(
        'Returns: string | null'
      )
    })
  })
})

// The nullable side of an outer join is NULL where no row matched. A WHERE that rejects the NULL of a column of that side
// says every row matched, so the join adds no NULL to any column of the side, a stored nullable one (`bio`) included: its
// own NULLs stay, and are the data's to declare. A join nothing proves matched adds one to each. The objects are those
// of migration 28 (`s28_matched_*` has the WHERE, `s28_all_*` does not).
describe('a stored nullable column of the nullable side of an outer join a WHERE proved matched', () => {
  const SOURCE_28 = `
supabase.from('s28_matched_bios').select('id, bio')
supabase.from('s28_all_bios').select('id, bio')
supabase.rpc('s28_matched_bio_rows')
supabase.rpc('s28_all_bio_rows')
`
  const OVERRIDES_28 = (view: string, fn: string): string => `export type Overrides = {
  columns: {
    'public.${view}.bio': { read: { nullable: false }, reason: 'every author has a bio' },
  }
  functions: {
    'public.${fn}()': { returns: { fields: { bio: { nullable: false } } }, reason: 'every author has a bio' },
  }
}
`

  it('takes the declaration that the column is never NULL: the join makes none', async () => {
    const r = await run(OVERRIDES_28('s28_matched_bios', 's28_matched_bio_rows'), SOURCE_28)
    expect(conflicts(r)).toEqual([])
    expect(r.diagnostics).toEqual([])
    expect(
      /row: PgrstObject<\{ (.*?) \}>/.exec(
        entryOf(r.text, 'r|public|s28_matched_bios|id, bio')
      )?.[1]
    ).toBe('id: number; bio: string')
    expect(functionEntry(r.text, 's28_matched_bio_rows')).toContain('bio: string\n')
  }, 180_000)

  it('refuses it where nothing says the join matched: the NULL is the query’s', async () => {
    const r = await run(OVERRIDES_28('s28_all_bios', 's28_all_bio_rows'), SOURCE_28)
    const messages = conflicts(r)
    expect(messages).toHaveLength(2)
    expect(messages.filter((m) => /s28_all_bios\.bio/.test(m))).toHaveLength(1)
    expect(messages.filter((m) => /s28_all_bio_rows/.test(m))).toHaveLength(1)
  }, 180_000)
})
