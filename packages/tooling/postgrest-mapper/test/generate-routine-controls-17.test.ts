import { generateDeclarations } from '../src'
import type { AcquiredSchema, GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'
import { Client } from 'pg'

// The seventeenth conformance round of the routine descriptor (migration 95, `s95_*`). One rule: a foreign key proves that
// a join or an embed finds its row only where its two columns are of one `pg_catalog` type that is no array, whatever the
// body that reads them is (a correlated set difference keeps the stored origin of its left arm), and, in the trace of the
// stored declarations, only where the key was NOT NULL before the trace assumed every stored column so:
//   - the embed of the rows of a function whose key is a `char(1)` column of a `text` one stays nullable;
//   - the label of a join whose key is a nullable stored column stays nullable under a declaration about another column;
//   - the label of a join of `citext` columns stays nullable, and a declaration that it may be NULL is no refusal.
// A refused declaration spoils the file, so the declarations that must be accepted are made in a run of their own.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const CALLS = [
  `supabase.rpc('s95_except_text_children').select('parent_id,s94_char_parent(label)')`,
  `supabase.rpc('s95_except_same_children').select('parent_id,s95_same_parent(label)')`,
  `supabase.rpc('s95_except_s73_label')`,
  `supabase.rpc('s95_except_same_label')`,
  `supabase.rpc('s95_ci_except_label')`,
  `supabase.rpc('s95_ci_direct_label')`,
  `supabase.rpc('s73_required_child_labels')`,
]
const SOURCE = CALLS.join('\n') + '\n'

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

/** The row the planned call of `name` returns, as printed: `label: string | null` */
function rowOf(text: string, name: string): string {
  const row = /row: (?:PgrstObject<\{ (.*?) \}>|(.*))\n/.exec(entryOf(text, `f|public|${name}|*`))
  expect(row).not.toBeNull()
  return (row![1] ?? row![2])!.trim()
}

/** The embed `embed` of the rows of `name` selected as `select`, as printed: `PgrstObject<{ label: string }> | null` */
function embedOf(text: string, name: string, select: string, embed: string): string {
  const m = new RegExp(`${embed}: (PgrstObject<\\{[^}]*\\}>(?: \\| null)?)(?:;| \\}>)`).exec(
    entryOf(text, `f|public|${name}|${select}`)
  )
  expect(m).not.toBeNull()
  return m![1]!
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

const column = (key: string): string => `export type Overrides = {
  columns: { '${key}': { read: { nullable: false }, reason: 'r' } }
}
`

// the label of a join of `citext` columns is NULL for a child that finds no parent in the `text` equality, which the
// declaration says it may be
const CITEXT = ['s95_ci_except_label()', 's95_ci_direct_label()']
const mayBeNull = `export type Overrides = {
  functions: {
${CITEXT.map((s) => `    'public.${s}': { returns: { fields: { label: { nullable: true } } }, reason: 'r' },\n`).join('')}  }
}
`

const TEXT_SELECT = 'parent_id,s94_char_parent(label)'
const SAME_SELECT = 'parent_id,s95_same_parent(label)'

let plain: GenerateDeclarationsResult
let nullable: GenerateDeclarationsResult
let storedLabel: GenerateDeclarationsResult
beforeAll(async () => {
  plain = await run('export type Overrides = {}\n')
  nullable = await run(mayBeNull)
  storedLabel = await run(column('public.s73_parent.label'))
}, 900_000)

let db: Client
beforeAll(async () => {
  db = new Client({ connectionString: await stackDbUrl() })
  await db.connect()
}, 60_000)
afterAll(async () => {
  await db.end()
})

const rows = async (sql: string): Promise<Record<string, unknown>[]> =>
  (await db.query<Record<string, unknown>>(sql)).rows

describe('the embed of the rows of a function through a correlated set difference', () => {
  it('returns no parent for a `text` key of a `char(1)` column: `A ` is not `A` for the join', async () => {
    expect(
      await rows(
        `select f.parent_id, p.label from public.s95_except_text_children() f
         left join public.s94_char_parent p on f.parent_id = p.id`
      )
    ).toEqual([{ parent_id: 'A ', label: null }])
  })

  it('keeps the embed nullable: the key is stored and NOT NULL, and its two columns are of two types', () => {
    expect(embedOf(plain.text, 's95_except_text_children', TEXT_SELECT, 's94_char_parent')).toBe(
      'PgrstObject<{ label: string }> | null'
    )
  })

  it('restores the embed where the two columns are one `text` type (control)', async () => {
    expect(
      await rows(
        `select f.parent_id, p.label from public.s95_except_same_children() f
         left join public.s95_same_parent p on f.parent_id = p.id order by f.parent_id`
      )
    ).toEqual([
      { parent_id: 'A', label: 'one' },
      { parent_id: 'B', label: 'two' },
    ])
    expect(embedOf(plain.text, 's95_except_same_children', SAME_SELECT, 's95_same_parent')).toBe(
      'PgrstObject<{ label: string }>'
    )
  })
})

describe('a declaration about a stored column through a correlated set difference', () => {
  it('returns the NULL of the join: the difference leaves a NULL key for the child of parent 1', async () => {
    expect(
      await rows('select label from public.s95_except_s73_label() order by label nulls last')
    ).toEqual([{ label: 'one' }, { label: null }])
  })

  it('keeps the label nullable with and without the declaration, in the call and in `Returns`', () => {
    expect(rowOf(plain.text, 's95_except_s73_label')).toBe('label: string | null')
    expect(storedLabel.diagnostics).toEqual([])
    expect(rowOf(storedLabel.text, 's95_except_s73_label')).toBe('label: string | null')
    expect(returnsOf(storedLabel.text, 's95_except_s73_label')).toContain('label: string | null')
  })

  it('keeps proving the join of a required key of one built-in type (control)', async () => {
    expect(await rows('select label from public.s95_except_same_label() order by label')).toEqual([
      { label: 'one' },
      { label: 'two' },
    ])
    expect(rowOf(plain.text, 's95_except_same_label')).toBe('label: string')
    expect(returnsOf(plain.text, 's95_except_same_label')).not.toContain('string | null')
  })

  it('still removes the NULL of the stored column where the key is required (control)', () => {
    expect(rowOf(plain.text, 's73_required_child_labels')).toBe('label: string | null')
    expect(rowOf(storedLabel.text, 's73_required_child_labels')).toBe('label: string')
    expect(returnsOf(storedLabel.text, 's73_required_child_labels')).not.toContain('string | null')
  })
})

describe('a foreign key of an extension type does not prove the join', () => {
  it('returns the NULL of the join: `citext` matches `a` to `A`, the join of an empty search path does not', async () => {
    expect(
      await rows('select label from public.s95_ci_except_label() order by label nulls last')
    ).toEqual([{ label: 'two' }, { label: null }])
    expect(
      await rows('select label from public.s95_ci_direct_label() order by label nulls last')
    ).toEqual([{ label: 'two' }, { label: null }])
  })

  it('publishes the label as nullable, behind a correlated set difference and directly, in the call and in `Returns`', () => {
    for (const name of ['s95_ci_except_label', 's95_ci_direct_label']) {
      expect(rowOf(plain.text, name)).toBe('label: string | null')
      expect(returnsOf(plain.text, name)).toContain('label: string | null')
    }
  })

  it('accepts the declaration that the label may be NULL (no refusal)', () => {
    expect(nullable.diagnostics).toEqual([])
    for (const signature of CITEXT) expect(refusals(nullable, `public.${signature}`)).toEqual([])
    expect(rowOf(nullable.text, 's95_ci_except_label')).toBe('label: string | null')
    expect(rowOf(nullable.text, 's95_ci_direct_label')).toBe('label: string | null')
  })
})
