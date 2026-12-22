import { generateDeclarations } from '../src'
import type { AcquiredSchema, GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'
import { Client } from 'pg'

// The eighteenth conformance round of the routine descriptor (migration 96, `s96_*`). One rule: a foreign key proves that a
// join or an embed finds its row only where the operator it checks every pair with (`pg_constraint.conpfeqop`) is the
// `pg_catalog` one of the two columns' declared types, so that the ordinary `=` PostgREST joins with is the key's. The rule is
// read at acquisition (`CatalogForeignKey.comparable`) and decides every proof alike:
//   - the label of a correlated join, and the embed of the rows of a function, of a `text` key checked by `bpchar` equality;
//   - the embed of a table, below another embed, and of a view over the table (renamed columns too);
//   - a `varchar` key (checked by `text` equality, no operator of its own), which stays nullable: a precision loss;
//   - the controls: `text` and `bigint` keys of one type on both sides prove the join and every embed.
// A refused declaration spoils the file, so the declarations that must be accepted are made in a run of their own.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'

const OPS_SELECT = 'parent_id,s96_ops_parent(label)'
const CHAR_SELECT = 'parent_id,s94_char_parent(label)'
const NEST_SELECT = 'id,s96_nest_child(parent_id,s94_char_parent(label))'
const RENAMED_SELECT = 'pid,s94_char_parent(label)'
const VC_SELECT = 'parent_id,s96_vc_parent(label)'
const BIG_SELECT = 'parent_id,s96_big_parent(label)'
const SAME_SELECT = 'parent_id,s95_same_parent(label)'
const SAME_RENAMED_SELECT = 'pid,s95_same_parent(label)'

const CALLS = [
  `supabase.rpc('s96_ops_except_label')`,
  `supabase.rpc('s96_ops_except_children').select('${OPS_SELECT}')`,
  `supabase.from('s94_text_child').select('${CHAR_SELECT}')`,
  `supabase.from('s96_nest_root').select('${NEST_SELECT}')`,
  `supabase.from('s96_text_child_view').select('${CHAR_SELECT}')`,
  `supabase.from('s96_text_child_renamed').select('${RENAMED_SELECT}')`,
  `supabase.rpc('s96_vc_except_label')`,
  `supabase.rpc('s96_vc_except_children').select('${VC_SELECT}')`,
  `supabase.from('s96_vc_child').select('${VC_SELECT}')`,
  `supabase.rpc('s96_big_label')`,
  `supabase.rpc('s96_big_children').select('${BIG_SELECT}')`,
  `supabase.from('s96_big_child').select('${BIG_SELECT}')`,
  `supabase.from('s95_same_child').select('${SAME_SELECT}')`,
  `supabase.from('s96_big_child_view').select('${BIG_SELECT}')`,
  `supabase.from('s96_same_child_renamed').select('${SAME_RENAMED_SELECT}')`,
  `supabase.rpc('s95_except_same_label')`,
  `supabase.rpc('s95_except_same_children').select('${SAME_SELECT}')`,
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

/** The row the planned call of the function `name` returns, as printed: `label: string | null` */
function rowOf(text: string, name: string): string {
  const row = /row: (?:PgrstObject<\{ (.*?) \}>|(.*))\n/.exec(entryOf(text, `f|public|${name}|*`))
  expect(row).not.toBeNull()
  return (row![1] ?? row![2])!.trim()
}

/** The embed `embed` of the entry `key`, as printed: `PgrstObject<{ label: string }> | null` */
function embedOf(text: string, key: string, embed: string): string {
  const m = new RegExp(`${embed}: (PgrstObject<\\{[^}]*\\}>(?: \\| null)?)(?:;| \\}>)`).exec(
    entryOf(text, key)
  )
  expect(m).not.toBeNull()
  return m![1]!
}

const ofFunction = (name: string, select: string): string => `f|public|${name}|${select}`
const ofRelation = (name: string, select: string): string => `r|public|${name}|${select}`
const NULLABLE = 'PgrstObject<{ label: string }> | null'
const NON_NULL = 'PgrstObject<{ label: string }>'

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

// the label of a join of a key checked by `bpchar` equality is NULL for the child that finds no parent, which the
// declaration says it may be (the label of a `varchar` key is nullable by the same rule, though no row misses)
const MAY_BE_NULL = ['s96_ops_except_label()', 's96_vc_except_label()']
const mayBeNull = `export type Overrides = {
  functions: {
${MAY_BE_NULL.map((s) => `    'public.${s}': { returns: { fields: { label: { nullable: true } } }, reason: 'r' },\n`).join('')}  }
}
`

let plain: GenerateDeclarationsResult
let nullable: GenerateDeclarationsResult
beforeAll(async () => {
  plain = await run('export type Overrides = {}\n')
  nullable = await run(mayBeNull)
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

describe('the comparison a foreign key is acquired with', () => {
  const keys = (): Map<string, boolean | undefined> =>
    new Map(acquired.supplementary.foreignKeys.map((k) => [k.constraint, k.comparable]))

  it('is the equality of the key, which PostgreSQL chooses from the operator class of the referenced index', async () => {
    const operators = await rows(
      `select conname, conpfeqop::regoperator[]::text as op from pg_constraint
       where conname in ('s96_ops_child_parent_id_fkey', 's96_vc_child_parent_id_fkey', 's96_big_child_parent_id_fkey',
                         's95_same_child_parent_id_fkey', 's94_text_child_parent_id_fkey')
       order by conname`
    )
    expect(operators).toEqual([
      { conname: 's94_text_child_parent_id_fkey', op: '{"=(character,character)"}' },
      { conname: 's95_same_child_parent_id_fkey', op: '{"=(text,text)"}' },
      { conname: 's96_big_child_parent_id_fkey', op: '{"=(bigint,bigint)"}' },
      { conname: 's96_ops_child_parent_id_fkey', op: '{"=(character,character)"}' },
      { conname: 's96_vc_child_parent_id_fkey', op: '{"=(text,text)"}' },
    ])
  })

  it('is acquired as comparable only where the operator takes exactly the two declared types', () => {
    const comparable = keys()
    // `text` columns checked by `bpchar` equality, and `varchar` columns checked by `text` equality, are not
    expect(comparable.get('s96_ops_child_parent_id_fkey')).toBe(false)
    expect(comparable.get('s94_text_child_parent_id_fkey')).toBe(false)
    expect(comparable.get('s96_vc_child_parent_id_fkey')).toBe(false)
    // `text`/`text` and `int8`/`int8` are
    expect(comparable.get('s95_same_child_parent_id_fkey')).toBe(true)
    expect(comparable.get('s96_big_child_parent_id_fkey')).toBe(true)
  })

  it('is read the same way for the keys the tracer reads (`enforcedKeys`)', () => {
    const holder = (name: string) =>
      acquired.supplementary.relations.find((r) => r.schema === 'public' && r.name === name)
    expect(holder('s96_ops_child')?.enforcedKeys.map((k) => k.comparable)).toEqual([false])
    expect(holder('s96_vc_child')?.enforcedKeys.map((k) => k.comparable)).toEqual([false])
    expect(holder('s95_same_child')?.enforcedKeys.map((k) => k.comparable)).toEqual([true])
    expect(holder('s96_big_child')?.enforcedKeys.map((k) => k.comparable)).toEqual([true])
  })
})

describe('a `text` key checked by `bpchar` equality (a non-default operator class of the referenced index)', () => {
  it('returns the NULL of the join: the difference leaves `A `, which the `text` join tells from `A`', async () => {
    expect(await rows('select label from public.s96_ops_except_label()')).toEqual([{ label: null }])
  })

  it('keeps the label nullable in the call and in `Returns`, and a declaration that it may be NULL is no refusal', () => {
    expect(rowOf(plain.text, 's96_ops_except_label')).toBe('label: string | null')
    expect(returnsOf(plain.text, 's96_ops_except_label')).toContain('label: string | null')
    expect(nullable.diagnostics).toEqual([])
    expect(refusals(nullable, 'public.s96_ops_except_label()')).toEqual([])
    expect(rowOf(nullable.text, 's96_ops_except_label')).toBe('label: string | null')
  })

  it('keeps the embed of the rows of a function nullable', async () => {
    expect(
      await rows(
        `select f.parent_id, p.label from public.s96_ops_except_children() f
         left join public.s96_ops_parent p on f.parent_id = p.id`
      )
    ).toEqual([{ parent_id: 'A ', label: null }])
    expect(
      embedOf(plain.text, ofFunction('s96_ops_except_children', OPS_SELECT), 's96_ops_parent')
    ).toBe(NULLABLE)
  })
})

describe('the embed of a table whose key is checked by `bpchar` equality', () => {
  it('returns no parent for `A `: the join is the `text` equality of the two columns', async () => {
    expect(
      await rows(
        `select c.parent_id, p.label from public.s94_text_child c
         left join public.s94_char_parent p on c.parent_id = p.id`
      )
    ).toEqual([{ parent_id: 'A ', label: null }])
  })

  it('stays nullable, as a root embed and below another embed', () => {
    expect(embedOf(plain.text, ofRelation('s94_text_child', CHAR_SELECT), 's94_char_parent')).toBe(
      NULLABLE
    )
    expect(embedOf(plain.text, ofRelation('s96_nest_root', NEST_SELECT), 's94_char_parent')).toBe(
      NULLABLE
    )
  })

  it('stays nullable through a pass-through view, and a view that renames the key column', async () => {
    expect(
      await rows(
        `select c.parent_id, p.label from public.s96_text_child_view c
         left join public.s94_char_parent p on c.parent_id = p.id`
      )
    ).toEqual([{ parent_id: 'A ', label: null }])
    expect(
      embedOf(plain.text, ofRelation('s96_text_child_view', CHAR_SELECT), 's94_char_parent')
    ).toBe(NULLABLE)
    expect(
      embedOf(plain.text, ofRelation('s96_text_child_renamed', RENAMED_SELECT), 's94_char_parent')
    ).toBe(NULLABLE)
  })
})

describe('a `varchar` key, checked by `text` equality', () => {
  it('is no key the rule proves with: the embeds and the label stay nullable, which a precision loss only', async () => {
    // the key finds its parent here: the rule withholds a proof it cannot make, not one that is false
    expect(await rows('select label from public.s96_vc_except_label()')).toEqual([{ label: 'one' }])
    expect(rowOf(plain.text, 's96_vc_except_label')).toBe('label: string | null')
    expect(returnsOf(plain.text, 's96_vc_except_label')).toContain('label: string | null')
    expect(
      embedOf(plain.text, ofFunction('s96_vc_except_children', VC_SELECT), 's96_vc_parent')
    ).toBe(NULLABLE)
    expect(embedOf(plain.text, ofRelation('s96_vc_child', VC_SELECT), 's96_vc_parent')).toBe(
      NULLABLE
    )
  })

  it('accepts the declaration that the label may be NULL (no refusal)', () => {
    expect(refusals(nullable, 'public.s96_vc_except_label()')).toEqual([])
    expect(rowOf(nullable.text, 's96_vc_except_label')).toBe('label: string | null')
  })
})

describe('a key whose two columns are of one type, checked by the equality of it (controls)', () => {
  it('proves the label of a join of `bigint` columns, and of the `text` columns of a correlated difference', async () => {
    expect(await rows('select label from public.s96_big_label() order by label')).toEqual([
      { label: 'one' },
      { label: 'two' },
    ])
    expect(rowOf(plain.text, 's96_big_label')).toBe('label: string')
    expect(returnsOf(plain.text, 's96_big_label')).not.toContain('string | null')
    expect(rowOf(plain.text, 's95_except_same_label')).toBe('label: string')
    expect(returnsOf(plain.text, 's95_except_same_label')).not.toContain('string | null')
  })

  it('restores the embed of the rows of a function', () => {
    expect(embedOf(plain.text, ofFunction('s96_big_children', BIG_SELECT), 's96_big_parent')).toBe(
      NON_NULL
    )
    expect(
      embedOf(plain.text, ofFunction('s95_except_same_children', SAME_SELECT), 's95_same_parent')
    ).toBe(NON_NULL)
  })

  it('proves the embed of a table (planner `fk-proven`)', () => {
    expect(embedOf(plain.text, ofRelation('s96_big_child', BIG_SELECT), 's96_big_parent')).toBe(
      NON_NULL
    )
    expect(embedOf(plain.text, ofRelation('s95_same_child', SAME_SELECT), 's95_same_parent')).toBe(
      NON_NULL
    )
  })

  it('proves the embed of a view over the table, the key column renamed or not', () => {
    expect(
      embedOf(plain.text, ofRelation('s96_big_child_view', BIG_SELECT), 's96_big_parent')
    ).toBe(NON_NULL)
    expect(
      embedOf(
        plain.text,
        ofRelation('s96_same_child_renamed', SAME_RENAMED_SELECT),
        's95_same_parent'
      )
    ).toBe(NON_NULL)
  })
})
