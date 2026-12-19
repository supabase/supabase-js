import { join } from 'node:path'
import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath } from './support/acquired'
import { createTempProject } from './support/project'

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const SOURCE = `
supabase.from('users').select('username, data, status')
supabase.from('inference_cases').select('id, note, quantity')
supabase.from('active_users').select('username')
`

/** The declaration of one column: `{ <dimension>: {...}, reason }` under its key */
const declare = (columns: string): string =>
  `export type Overrides = {\n  columns: {\n${columns}\n  }\n}\n`

/** What the generator makes of `SOURCE` and an overrides file with `overrides` as its text */
async function run(
  overrides: string,
  source = SOURCE
): Promise<GenerateDeclarationsResult & { dir: string }> {
  const p = await createTempProject(acquired, { 'src/app.ts': source, [OVERRIDES]: overrides })
  try {
    const result = await generateDeclarations({
      configFileName: p.configFileName,
      options: { ...p.options, defaultSchema: 'public', unplanned: 'error', overrides: OVERRIDES },
      deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
    })
    return { ...result, dir: p.dir }
  } finally {
    p.remove()
  }
}

const codesOf = (r: GenerateDeclarationsResult): number[] => r.diagnostics.map((d) => d.code)
const messagesOf = (r: GenerateDeclarationsResult): string[] =>
  r.diagnostics.map((d) => String(d.messageText))

/** The member of `Row`, `Insert` or `Update` of a relation of `SupabaseDatabase`, as printed */
function member(
  text: string,
  relation: string,
  mode: 'Row' | 'Insert' | 'Update',
  column: string
): string | undefined {
  const [schema, name] = relation.split('.') as [string, string]
  const inSchema = text.indexOf(`\n    ${schema}: {\n      Tables: {`)
  const start = text.indexOf(`\n        ${name}: {\n`, inSchema)
  const open = text.indexOf(`\n          ${mode}: {\n`, start)
  if (inSchema < 0 || start < 0 || open < 0) return undefined
  const body = text.slice(open, text.indexOf('\n          }', open + 1))
  return body
    .split('\n')
    .find((l) => new RegExp(`^\\s+${column}\\??: `).test(l))
    ?.trim()
}

describe('column overrides: what a declaration emits', () => {
  it('references the declared value by type, and applies it to Row, Insert and Update and the planned rows', async () => {
    const r = await run(
      declare(`    'public.inference_cases.note': {
      read: { value: 'a' | 'b' },
      insert: { value: 'a' | 'b' },
      update: { value: 'a' | 'b' },
      reason: 'note holds one of two words',
    },`)
    )
    expect(r.diagnostics).toEqual([])
    // a module that is not a file of the project (the content mapper's) names the overrides file by its absolute path
    const ref = (dim: string) =>
      `import('${r.dir}/src/supabase.overrides.js').Overrides['columns']['public.inference_cases.note']['${dim}']['value']`
    expect(member(r.text, 'public.inference_cases', 'Row', 'note')).toBe(
      `note: ${ref('read')} | null`
    )
    expect(member(r.text, 'public.inference_cases', 'Insert', 'note')).toBe(
      `note?: ${ref('insert')} | null`
    )
    expect(member(r.text, 'public.inference_cases', 'Update', 'note')).toBe(
      `note?: ${ref('update')} | null`
    )
    // the planned select rows read the same declaration
    expect(r.text.slice(r.text.indexOf('interface SupabaseSelects'))).toContain(ref('read'))
    expect(r.overrides?.checkFile.text).toContain('OverrideAssert<OverrideResult<')
    expect(JSON.parse(r.overrides!.manifest.text).claims).toHaveLength(3)
  }, 180_000)

  it('removes the null of a column the database cannot prove non-null, in a read', async () => {
    const r = await run(
      declare(`    'public.active_users.status': {
      read: { nullable: false },
      reason: 'the view filters on status',
    },`)
    )
    expect(r.diagnostics).toEqual([])
    expect(member(r.text, 'public.active_users', 'Row', 'status')).not.toMatch(/\| null$/)
  }, 180_000)

  it('requires a key in an insert and keeps it optional and non-null in an update', async () => {
    // the table has a default for `quantity`: the declaration is stricter than the database
    const r = await run(
      declare(`    'public.inference_cases.quantity': {
      insert: { required: true },
      reason: 'a row without a quantity makes no sense here',
    },`)
    )
    expect(r.diagnostics).toEqual([])
    const column = 'number'
    expect(member(r.text, 'public.inference_cases', 'Insert', 'quantity')).toBe(
      `quantity: ${column}`
    )
    expect(member(r.text, 'public.inference_cases', 'Update', 'quantity')).toBe(
      `quantity?: ${column}`
    )
    expect(member(r.text, 'public.inference_cases', 'Row', 'quantity')).toBe(`quantity: ${column}`)
  }, 180_000)

  it('requires a key in the update of one table and leaves the same key of another optional', async () => {
    const r = await run(
      declare(`    'public.inference_cases.quantity': {
      update: { required: true },
      reason: 'an update always restates the quantity',
    },`)
    )
    expect(r.diagnostics).toEqual([])
    expect(member(r.text, 'public.inference_cases', 'Update', 'quantity')).toMatch(/^quantity: /)
    expect(member(r.text, 'public.inference_cases', 'Insert', 'quantity')).toMatch(/^quantity\?: /)
    expect(member(r.text, 'public.users', 'Update', 'status')).toMatch(/^status\?: /)
  }, 180_000)

  it('keeps the literal union of a database enum when a declaration touches the rest of the table', async () => {
    const r = await run(
      declare(`    'public.users.data': {
      read: { value: { theme: 'light' | 'dark' } },
      reason: 'the app only stores a theme',
    },`)
    )
    expect(r.diagnostics).toEqual([])
    const status = "SupabaseDatabase['public']['Enums']['user_status']"
    expect(member(r.text, 'public.users', 'Row', 'status')).toBe(`status: ${status} | null`)
    expect(member(r.text, 'public.users', 'Insert', 'status')).toBe(`status?: ${status} | null`)
  }, 180_000)

  it('keeps the literal union of a domain over an enum when a declaration touches the rest of the table', async () => {
    const r = await run(
      declare(
        `    'public.cast_cases.n': { read: { value: 1 | 2 }, reason: 'the shop sells one or two' },`
      )
    )
    expect(r.diagnostics).toEqual([])
    const mood = "SupabaseDatabase['public']['Enums']['cast_mood']"
    expect(member(r.text, 'public.cast_cases', 'Row', 'mood_dom')).toBe(`mood_dom: ${mood}`)
    expect(member(r.text, 'public.cast_cases', 'Insert', 'mood_dom')).toBe(`mood_dom: ${mood}`)
    expect(member(r.text, 'public.cast_cases', 'Row', 'n')).toContain(
      "['columns']['public.cast_cases.n']['read']['value']"
    )
  }, 180_000)

  it('walks a declared JSON shape in a path of a planned select, and `->>` reads its text', async () => {
    const r = await run(
      declare(`    'public.users.data': {
      read: { value: { theme: 'light' | 'dark'; size: number } },
      reason: 'the app only stores a theme and a size',
    },`),
      `supabase.from('users').select('username, a:data->theme, t:data->>theme, s:data->>size')`
    )
    expect(r.diagnostics).toEqual([])
    const declared = `import('${r.dir}/src/supabase.overrides.js').Overrides['columns']['public.users.data']['read']['value']`
    const selects = r.text.slice(r.text.indexOf('interface SupabaseSelects'))
    expect(selects).toContain(`PgrstJson<${declared} | null, [{ op: '->'; key: 'theme' }]>`)
    expect(selects).toContain(`PgrstJsonText<${declared} | null, [{ op: '->>'; key: 'size' }]>`)
    // the path walks the declared shape, never the `Json` of the column
    expect(selects).not.toMatch(/PgrstJson(Text)?<Json\b/)
  }, 180_000)

  it('keeps a read JSON shape out of Insert and Update', async () => {
    const r = await run(
      declare(`    'public.users.data': {
      read: { value: { theme: 'light' | 'dark' } },
      reason: 'the app only stores a theme',
    },`)
    )
    expect(r.diagnostics).toEqual([])
    expect(member(r.text, 'public.users', 'Row', 'data')).toContain('Overrides')
    expect(member(r.text, 'public.users', 'Insert', 'data')).not.toContain('Overrides')
    expect(member(r.text, 'public.users', 'Update', 'data')).not.toContain('Overrides')
  }, 180_000)

  it('generates nothing of its own without the option', async () => {
    const p = await createTempProject(acquired, { 'src/app.ts': SOURCE })
    try {
      const r = await generateDeclarations({
        configFileName: p.configFileName,
        options: { ...p.options, defaultSchema: 'public', unplanned: 'error' },
        deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
      })
      expect(r.diagnostics).toEqual([])
      expect(r.overrides).toBeUndefined()
      expect(r.text).not.toContain('Overrides')
    } finally {
      p.remove()
    }
  }, 180_000)
})

// `s20_visible_accounts` has INSTEAD OF triggers for INSERT and UPDATE, `s20_update_only_accounts` one for UPDATE, and
// `s20_untriggered_accounts` none: all three select `secret` as a CASE, a computed column of the view
describe('column overrides: a view an INSTEAD OF trigger writes', () => {
  const names = (text: string, relation: string, mode: 'Insert' | 'Update'): string[] =>
    ['id', 'name', 'secret'].filter((c) => member(text, relation, mode, c) !== undefined)

  it('has the computed column in the statements a trigger takes, and in no other', async () => {
    const r = await run(declare(''))
    expect(r.diagnostics).toEqual([])
    // both statements
    expect(names(r.text, 'public.s20_visible_accounts', 'Insert')).toEqual(['id', 'name', 'secret'])
    expect(names(r.text, 'public.s20_visible_accounts', 'Update')).toEqual(['id', 'name', 'secret'])
    // an update trigger: the update has it, the automatic insert does not
    expect(names(r.text, 'public.s20_update_only_accounts', 'Insert')).toEqual(['id', 'name'])
    expect(names(r.text, 'public.s20_update_only_accounts', 'Update')).toEqual([
      'id',
      'name',
      'secret',
    ])
    // no trigger: neither
    expect(names(r.text, 'public.s20_untriggered_accounts', 'Insert')).toEqual(['id', 'name'])
    expect(names(r.text, 'public.s20_untriggered_accounts', 'Update')).toEqual(['id', 'name'])
    // the column is the CASE's: NULL for an account that is not visible
    expect(member(r.text, 'public.s20_visible_accounts', 'Insert', 'secret')).toBe(
      'secret?: string | null'
    )
    expect(member(r.text, 'public.s20_visible_accounts', 'Update', 'secret')).toBe(
      'secret?: string | null'
    )
  }, 180_000)

  it('takes a declaration about the computed column in the statements the trigger takes', async () => {
    const r = await run(
      declare(`    'public.s20_visible_accounts.secret': {
      insert: { nullable: false },
      update: { nullable: false },
      reason: 'every write names a secret',
    },
    'public.s20_update_only_accounts.secret': { update: { nullable: false }, reason: 'r' },
    'public.s60_outer_update_trigger.secret': { update: { nullable: false }, reason: 'r' },`)
    )
    expect(r.diagnostics).toEqual([])
    expect(member(r.text, 'public.s20_visible_accounts', 'Insert', 'secret')).toBe(
      'secret?: string'
    )
    expect(member(r.text, 'public.s20_visible_accounts', 'Update', 'secret')).toBe(
      'secret?: string'
    )
    expect(member(r.text, 'public.s20_update_only_accounts', 'Update', 'secret')).toBe(
      'secret?: string'
    )
  }, 180_000)
})

// what the query of a view makes NULL, and what the data does
describe('column overrides: a read that is never null on a view column', () => {
  it('is kept where the NULL is the data: a stored column, a member of a jsonb value, a CASE with a non-null ELSE', async () => {
    const r = await run(
      declare(`    'public.s20_column_nulls.stored_null': { read: { nullable: false }, reason: 'r' },
    'public.s20_column_nulls.tier': { read: { nullable: false }, reason: 'r' },
    'public.s20_column_nulls.non_null_else': { read: { nullable: false }, reason: 'r' },`),
      `supabase.from('s20_column_nulls').select('id, stored_null, tier, non_null_else')`
    )
    expect(r.diagnostics).toEqual([])
    for (const column of ['stored_null', 'tier', 'non_null_else']) {
      expect(member(r.text, 'public.s20_column_nulls', 'Row', column)).toBe(`${column}: string`)
    }
  }, 180_000)
})

describe('column overrides: what a declaration may not do', () => {
  const cases: [string, string, number, RegExp][] = [
    [
      'an unknown schema',
      `    'nope.users.data': { read: { nullable: false }, reason: 'r' },`,
      DiagnosticCode.OverridesUnknownTarget,
      /does not serve a schema named 'nope'/,
    ],
    [
      'an unknown relation',
      `    'public.nope.data': { read: { nullable: false }, reason: 'r' },`,
      DiagnosticCode.OverridesUnknownTarget,
      /has no table or view 'nope'/,
    ],
    [
      'an unknown column',
      `    'public.users.nope': { read: { nullable: false }, reason: 'r' },`,
      DiagnosticCode.OverridesUnknownTarget,
      /has no column 'nope'/,
    ],
    [
      'a write to a generated column',
      `    'public.inference_cases.total': { insert: { nullable: true }, reason: 'r' },`,
      DiagnosticCode.OverridesNotWritable,
      /generated column/,
    ],
    [
      'a write to an identity ALWAYS column',
      `    'public.inference_cases.id': { update: { required: true }, reason: 'r' },`,
      DiagnosticCode.OverridesNotWritable,
      /identity ALWAYS/,
    ],
    [
      'an insert into a view column the view does not pass through',
      `    'public.updatable_view.non_updatable_column': { insert: { nullable: true }, reason: 'r' },`,
      DiagnosticCode.OverridesNotWritable,
      /'non_updatable_column' is a column of a view that is not a plain reference to a column of an updatable table/,
    ],
    [
      'an update of a view column the view does not pass through',
      `    'public.updatable_view.non_updatable_column': { update: { nullable: true }, reason: 'r' },`,
      DiagnosticCode.OverridesNotWritable,
      /is a column of a view that is not a plain reference/,
    ],
    [
      'an update of a view column when no trigger takes the update',
      `    'public.s20_untriggered_accounts.secret': { update: { nullable: false }, reason: 'r' },`,
      DiagnosticCode.OverridesNotWritable,
      /no INSTEAD OF trigger takes the update/,
    ],
    [
      'an insert into a view column when the only trigger of the view takes updates',
      `    'public.s20_update_only_accounts.secret': { insert: { nullable: false }, reason: 'r' },`,
      DiagnosticCode.OverridesNotWritable,
      /no INSTEAD OF trigger takes the insert/,
    ],
    [
      'an update of a view that refuses it above a view whose trigger would take it',
      `    'public.s65_outer_update_refused.secret': { update: { nullable: false }, reason: 'r' },`,
      DiagnosticCode.OverridesNotWritable,
      /does not take updates/,
    ],
    [
      'an insert into a view that takes none',
      `    'public.non_updatable_view.username': { insert: { nullable: true }, reason: 'r' },`,
      DiagnosticCode.OverridesNotWritable,
      /does not take inserts/,
    ],
    [
      'an update of a view that takes none',
      `    'public.non_updatable_view.username': { update: { nullable: true }, reason: 'r' },`,
      DiagnosticCode.OverridesNotWritable,
      /does not take updates/,
    ],
    [
      'the removal of a requirement the database imposes',
      `    'public.inference_cases.price': { insert: { required: false }, reason: 'r' },`,
      DiagnosticCode.OverridesRemovesRequirement,
      /NOT NULL, no default/,
    ],
    [
      'a null on a column the database proves is never null',
      `    'public.inference_cases.price': { read: { nullable: true }, reason: 'r' },`,
      DiagnosticCode.OverridesConflict,
      /contradicts the database/,
    ],
    [
      'a narrower value for a database enum read',
      `    'public.users.status': { read: { value: 'ONLINE' }, reason: 'r' },`,
      DiagnosticCode.OverridesNarrowsEnum,
      /database enum/,
    ],
    [
      'a narrower value for a domain over a database enum',
      `    'public.cast_cases.mood_dom': { read: { value: 'ok' }, reason: 'r' },`,
      DiagnosticCode.OverridesNarrowsEnum,
      /database enum/,
    ],
    [
      'a declaration without a reason',
      `    'public.users.data': { read: { nullable: false } },`,
      DiagnosticCode.OverridesMissingReason,
      /needs a reason/,
    ],
    [
      'a declaration with an empty reason',
      `    'public.users.data': { read: { nullable: false }, reason: '  ' },`,
      DiagnosticCode.OverridesMissingReason,
      /needs a reason/,
    ],
    [
      'the same column twice',
      `    'public.users.data': { read: { nullable: false }, reason: 'a' },\n    'public.users.data': { read: { nullable: false }, reason: 'b' },`,
      DiagnosticCode.OverridesConflict,
      /declared twice/,
    ],
    [
      'a nullable that is not a literal',
      `    'public.users.data': { read: { nullable: boolean }, reason: 'r' },`,
      DiagnosticCode.OverridesInvalid,
      /nullable/,
    ],
    [
      'a reason that is not a literal',
      `    'public.users.data': { read: { nullable: false }, reason: string },`,
      DiagnosticCode.OverridesInvalid,
      /reason/,
    ],
    [
      'a field a dimension does not have',
      `    'public.users.data': { read: { required: true }, reason: 'r' },`,
      DiagnosticCode.OverridesInvalid,
      /required/,
    ],
  ]

  it.each(cases)(
    'rejects %s',
    async (_name, columns, code, message) => {
      const r = await run(declare(columns))
      // one diagnostic for one mistake
      expect(codesOf(r)).toEqual([code])
      expect(messagesOf(r)[0]).toMatch(message)
      // the message points at the declaration
      expect(messagesOf(r)[0]).toMatch(/src\/supabase\.overrides\.ts:\d+:\d+ /)
    },
    180_000
  )

  // missed refusals (outside the refusal grammar): a view over a stored table has no certificate, whether its column is a
  // NULL constant or the nullable side of an outer join (a view gets no refusal unless the grammar applies to it)
  it.each([
    ['a NULL constant', 'constant_null', 's20_column_nulls'],
    ['the nullable side of an outer join', 'body', 's20_accounts_notes'],
  ])(
    'accepts a column that is never null on a view column that is %s (a missed refusal)',
    async (_name, column, view) => {
      const r = await run(
        declare(`    'public.${view}.${column}': { read: { nullable: false }, reason: 'r' },`)
      )
      expect(codesOf(r)).toEqual([])
    },
    180_000
  )

  // precision loss (round 9 F6): whether a row takes the branch of a CASE that is NULL is the data's choice (here every
  // account may be visible), so the NULL is no evidence against the declaration: a documented missed refusal
  it.each(['else_null', 'no_else'])(
    'accepts a column that is never null on a view column whose CASE gives NULL by the data (%s)',
    async (column) => {
      const r = await run(
        declare(
          `    'public.s20_column_nulls.${column}': { read: { nullable: false }, reason: 'r' },`
        )
      )
      expect(codesOf(r)).toEqual([])
    },
    180_000
  )

  it('does not apply a declaration it rejects', async () => {
    const r = await run(
      declare(`    'public.users.status': { read: { value: 'ONLINE' }, reason: 'r' },`)
    )
    expect(codesOf(r)).toEqual([DiagnosticCode.OverridesNarrowsEnum])
    expect(r.text).not.toContain("Overrides['columns']")
  }, 180_000)

  it('reports a syntax error as invalid', async () => {
    const r = await run('export type Overrides = {')
    // the scan of the sources fails on the same file
    expect(codesOf(r)).toEqual([DiagnosticCode.ScanFailed, DiagnosticCode.OverridesInvalid])
    expect(messagesOf(r).join('\n')).toMatch(/syntax error/)
  }, 180_000)

  it('asks for the `Overrides` type', async () => {
    const r = await run('export type Other = {}\n')
    expect(codesOf(r)).toEqual([DiagnosticCode.OverridesInvalid])
    expect(messagesOf(r)[0]).toMatch(/Overrides/)
  }, 180_000)

  it('accepts a functions section next to the columns', async () => {
    const r = await run(
      `export type Overrides = {
  columns: {}
  functions: {
    'public.get_status(text)': { returns: { nullable: false }, reason: 'every user has a status' },
  }
}
`,
      `supabase.rpc('get_status', { name_param: 'x' })\n`
    )
    expect(r.diagnostics).toEqual([])
    expect(JSON.parse(r.overrides!.manifest.text).claims).toEqual([
      expect.objectContaining({ kind: 'function', routine: 'public.get_status(text)' }),
    ])
  }, 180_000)

  it('names a missing overrides file', async () => {
    const p = await createTempProject(acquired, { 'src/app.ts': SOURCE })
    try {
      const r = await generateDeclarations({
        configFileName: p.configFileName,
        options: {
          ...p.options,
          defaultSchema: 'public',
          unplanned: 'error',
          overrides: OVERRIDES,
        },
        deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
      })
      expect(codesOf(r)).toEqual([DiagnosticCode.OverridesUnreadable])
      expect(messagesOf(r)[0]).toContain('src/supabase.overrides.ts')
    } finally {
      p.remove()
    }
  }, 180_000)
})

describe('column overrides: what a declaration says that the database already says', () => {
  it('lists it as redundant, as a warning that does not stop the run', async () => {
    const r = await run(
      declare(`    'public.inference_cases.quantity': { insert: { required: false }, reason: 'r' },
    'public.inference_cases.note': { read: { nullable: true }, reason: 'r' },`)
    )
    expect(r.diagnostics).toEqual([])
    expect(r.warnings.filter((w) => /says what the database already says/.test(w))).toHaveLength(2)
    const manifest = JSON.parse(r.overrides!.manifest.text)
    expect(manifest.claims.map((c: { redundant: boolean }) => c.redundant)).toEqual([true, true])
    expect(manifest.coverage.redundant).toBe(2)
  }, 180_000)

  it('does not call a declaration redundant when one of its fields says something new', async () => {
    const r = await run(
      declare(`    'public.inference_cases.note': {
      read: { nullable: true, value: 'a' | 'b' },
      reason: 'r',
    },`)
    )
    const manifest = JSON.parse(r.overrides!.manifest.text)
    expect(manifest.claims[0].redundant).toBe(false)
  }, 180_000)
})

describe('column overrides: the run the cache and the watchers key on', () => {
  it('changes the identity of a run when the overrides file changes', async () => {
    const claim = (reason: string) =>
      declare(
        `    'public.inference_cases.note': { read: { value: 'a' | 'b' }, reason: '${reason}' },`
      )
    const p = await createTempProject(acquired, {
      'src/app.ts': SOURCE,
      [OVERRIDES]: claim('first'),
    })
    try {
      const generate = () =>
        generateDeclarations({
          configFileName: p.configFileName,
          options: {
            ...p.options,
            defaultSchema: 'public',
            unplanned: 'error',
            overrides: OVERRIDES,
          },
          deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
        })
      const a = await generate()
      expect((await generate()).identity).toBe(a.identity)
      p.write(OVERRIDES, claim('second'))
      const b = await generate()
      // the declarations refer to the value by type, so a new reason does not change them: only the manifest does
      expect(b.text).toBe(a.text)
      expect(b.overrides!.manifest.text).not.toBe(a.overrides!.manifest.text)
      expect(b.identity).not.toBe(a.identity)
      expect(b.watchedFiles).toContain(join(p.dir, OVERRIDES))
    } finally {
      p.remove()
    }
  }, 180_000)

  it('watches the default overrides file even before it exists, so adding it regenerates', async () => {
    const p = await createTempProject(acquired, { 'src/app.ts': SOURCE })
    try {
      const options = { ...p.options, defaultSchema: 'public', unplanned: 'error' as const }
      const generate = () =>
        generateDeclarations({
          configFileName: p.configFileName,
          options,
          deps: { wasmPath: plannerWasmPath(), cacheDirectory: false },
        })
      const without = await generate()
      expect(without.overrides).toBeUndefined()
      expect(without.watchedFiles).toContain(join(p.dir, 'supabase.overrides.ts'))
      p.write(
        'supabase.overrides.ts',
        declare(
          `    'public.inference_cases.note': { read: { value: 'a' | 'b' }, reason: 'the default file' },`
        )
      )
      const added = await generate()
      expect(added.overrides).toBeDefined()
      expect(added.identity).not.toBe(without.identity)
    } finally {
      p.remove()
    }
  }, 180_000)
})

describe('column overrides: a name with a dot in it', () => {
  // `public."s15_a.b".c` and `public.s15_a."b.c"` are two columns that read `public.s15_a.b.c` once their parts are
  // joined: a key writes a dot inside a name as `\.`
  const SOURCE = `
supabase.from('s15_a.b').select('c')
supabase.from('s15_a').select('"b.c"')
`
  const FIRST = 'public.s15_a\\.b.c'
  const SECOND = 'public.s15_a.b\\.c'
  // the same keys as the overrides file spells them: a backslash of a string literal is written twice
  const literal = (key: string): string => key.replace(/\\/g, '\\\\')

  it('tells the two columns apart, each by its own spelling', async () => {
    const r = await run(
      declare(`    '${literal(FIRST)}': { read: { value: 'x' | 'y' }, reason: 'first' },
    '${literal(SECOND)}': { read: { value: 'p' | 'q' }, reason: 'second' },`),
      SOURCE
    )
    expect(r.diagnostics).toEqual([])
    const ref = (key: string) => `Overrides['columns']['${literal(key)}']['read']['value']`
    /** What `Row` says of a table */
    const rowOf = (relation: string): string => {
      const start = r.text.indexOf(`\n        ${relation}: {\n`)
      return r.text.slice(start, r.text.indexOf('\n          Insert: {', start))
    }
    expect(rowOf("'s15_a.b'")).toContain(ref(FIRST))
    expect(rowOf("'s15_a.b'")).not.toContain(ref(SECOND))
    expect(rowOf('s15_a')).toContain(ref(SECOND))
    expect(rowOf('s15_a')).not.toContain(ref(FIRST))
    const claims = JSON.parse(r.overrides!.manifest.text).claims as {
      column: string
      applied: string[]
    }[]
    expect(claims.map((c) => c.column).sort()).toEqual([FIRST, SECOND].sort())
    expect(claims.every((c) => c.applied.length > 0)).toBe(true)
  }, 180_000)

  it('names no column by the spelling that is both', async () => {
    const r = await run(
      declare(`    'public.s15_a.b.c': { read: { value: 'x' | 'y' }, reason: 'ambiguous' },`),
      SOURCE
    )
    expect(codesOf(r)).toEqual([DiagnosticCode.OverridesUnknownTarget])
    expect(messagesOf(r)[0]).toMatch(/is not a column: expected 'schema\.relation\.column'/)
  }, 180_000)

  it('names no column by a backslash that escapes nothing', async () => {
    const r = await run(
      declare(`    'public.s15_a\\\\b.c': { read: { value: 'x' | 'y' }, reason: 'r' },`),
      SOURCE
    )
    expect(codesOf(r)).toEqual([DiagnosticCode.OverridesUnknownTarget])
  }, 180_000)
})
