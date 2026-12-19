import { Client } from 'pg'
import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'

// Three defects of the NULL tracer, with the rows PostgreSQL returns for each: the functions are those of migration 73
// (`s73_*`). A test that fails today is marked `it.failing` and names the finding of the redesign review (F1, F2, F4):
// it passes once the finding is fixed, and the marker is then removed. The controls beside it pass today and must keep
// passing: they are what a fix must not give up. The functions of migration 75 (`s75_*`) are the consumption modes of a
// result and the cases of d1 section 4.3, 4.4 and 4.6: each is pinned as it is today with the rows it returns, and only
// where today's answer breaks the error direction (a proof of what can be NULL, a refusal of a declaration that is true)
// is the answer marked `it.failing`. An honest unknown is pinned as the type it is; a declaration that is false and
// accepted is a missed refusal the redesign owes nobody, and no test requires its outcome; the one marker of such a miss
// (design 4.3, the unfiltered lateral subquery) is an improvement that flips only when the exact join witness is
// retained, and a refusal of anything else keeps it failing. The marker of a finding asserts
// a generation that succeeds with no diagnostic and the declared type, and what must hold for the marker to mean anything
// (the plain type, the planned call) is asserted by a test of its own, outside the expected failure.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'

const FUNCTIONS = [
  's73_distinct_user_equality',
  's73_distinct_builtin',
  's73_child_labels',
  's73_required_child_labels',
  's73_scalar_first_row',
  's73_scalar_first_null',
  's73_table_all_rows',
  's75_setof_all_rows',
  's75_setof_empty',
  's75_scalar_empty',
  's75_lateral_whole_row_all',
  's72_lateral_whole_row',
  's72_plain_whole_row_all',
  's75_cte_two_aliases',
  's75_cte_one_alias',
  's75_coalesce_full_join',
  's75_coalesce_full_join_nullable_key',
  's75_intersect_tuples',
  's75_intersect_common_null_tuple',
  's75_subquery_no_row',
  's75_subquery_two_rows',
  's75_unequal_srfs',
  's75_equal_srfs',
]
const SOURCE = FUNCTIONS.map((f) => `supabase.rpc('${f}')`).join('\n') + '\n'

async function run(overrides: string, source = SOURCE): Promise<GenerateDeclarationsResult> {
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

/** The entry the planned call of `name` is printed as (`'f|public|<name>|*': { calls: [...] }`), `undefined` where there is none */
function plannedEntry(text: string, name: string): string | undefined {
  const start = text.indexOf(`'f|public|${name}|*': {`)
  return start < 0 ? undefined : text.slice(start, text.indexOf('\n    }', start))
}

/**
 * Whether the generated declarations plan the call of `name` AND answer it with a row: what a marker needs to mean
 * anything, asserted outside it. The key alone is not enough: a printer that cannot type the call prints `error:` under
 * the same key, with no `row:`, and a marker that reads the row would then fail for the wrong reason and stay green.
 */
function planned(text: string, name: string): boolean {
  const entry = plannedEntry(text, name)
  return entry !== undefined && !/\n\s+error: /.test(entry) && /\n\s+row: /.test(entry)
}

/** The overrides module a claim is read from, shortened to `OV` */
const shortened = (text: string): string =>
  text.replaceAll(/import\('[^']*supabase\.overrides\.js'\)/g, 'OV')

/** What the planned call of `name` returns per row, as printed: `repo_name: string | null`, or `number | null` */
function rowOf(text: string, name: string): string {
  const entry = plannedEntry(text, name)
  expect(entry).toBeDefined()
  const row = /row: (?:PgrstObject<\{ (.*?) \}>|(.*))\n/.exec(entry!)
  expect(row).not.toBeNull()
  return shortened((row![1] ?? row![2])!.trim())
}

/** What `Functions['<name>']['Returns']` of the public schema is, as printed: the members on one line */
function returnsOf(text: string, name: string): string {
  const start = text.indexOf(`\n        ${name}: {`)
  expect(start).toBeGreaterThanOrEqual(0)
  const entry = text.slice(start, text.indexOf('\n        }', start + 1))
  const returns = /Returns: ([\s\S]*?)(?:\n {10}SetofOptions|$)/.exec(entry)?.[1]
  expect(returns).toBeDefined()
  return shortened(returns!.replaceAll(/\s+/g, ' ').trim())
}

/** The messages of the diagnostics that refuse a declaration, those of `signature` only */
const refusals = (r: GenerateDeclarationsResult, signature: string): string[] =>
  r.diagnostics
    .filter((d) => d.code === DiagnosticCode.OverridesConflict)
    .map((d) => String(d.messageText))
    .filter((m) => m.includes(`'${signature}'`))

/**
 * Exactly one refusal per declared field, each attributed to its own field (`'returns.fields.<name>'`) and resting on the
 * join (`nullable side of a LEFT JOIN`): two identical messages for `id` would not refuse `s71_label`
 */
function expectJoinRefusalPerField(messages: string[]): void {
  for (const name of ['id', 's71_label']) {
    const mine = messages.filter((m) => m.includes(`'returns.fields.${name}'`))
    expect(mine).toHaveLength(1)
    expect(mine[0]).toContain('nullable side of a LEFT JOIN')
  }
}

// a refused declaration spoils the file: nothing of it is applied. Each declaration is generated alone
const column = (key: string, read = '{ nullable: false }'): string => `export type Overrides = {
  columns: { '${key}': { read: ${read}, reason: 'r' } }
}
`
const returns = (signature: string, returns: string): string => `export type Overrides = {
  functions: { '${signature}': { returns: ${returns}, reason: 'r' } }
}
`
/** `returns: { fields: { <field>: { nullable: false } } }` */
const field = (signature: string, name: string): string =>
  returns(signature, `{ fields: { ${name}: { nullable: false } } }`)

const escapeRegExp = (text: string): string => text.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The value type the stored claim on `public.s73_parent.label` gives, as the planned rows print it */
const STORED_VALUE = "OV.Overrides['columns']['public.s73_parent.label']['read']['value']"

let plain: GenerateDeclarationsResult
let storedLabel: GenerateDeclarationsResult
let lateralAll: GenerateDeclarationsResult
let lateralDirect: GenerateDeclarationsResult
let lateralFiltered: GenerateDeclarationsResult
let firstRow: GenerateDeclarationsResult
let firstNull: GenerateDeclarationsResult
let allRows: GenerateDeclarationsResult
let setofAll: GenerateDeclarationsResult
let setofEmpty: GenerateDeclarationsResult
let cteIdA: GenerateDeclarationsResult
let cteIdB: GenerateDeclarationsResult
let fullJoin: GenerateDeclarationsResult
let fullJoinNullKey: GenerateDeclarationsResult
let intersectA: GenerateDeclarationsResult
let intersectCommonA: GenerateDeclarationsResult
let unequalB: GenerateDeclarationsResult
beforeAll(async () => {
  plain = await run('export type Overrides = {}\n')
  // the claim carries a value, so that the rows that read the stored column can be told from rows that do not
  storedLabel = await run(
    column('public.s73_parent.label', "{ nullable: false, value: 'one' | 'two' }")
  )
  lateralAll = await run(
    returns(
      'public.s75_lateral_whole_row_all()',
      '{ fields: { id: { nullable: false }, s71_label: { nullable: false } } }'
    )
  )
  lateralDirect = await run(
    returns(
      'public.s72_plain_whole_row_all()',
      '{ fields: { id: { nullable: false }, s71_label: { nullable: false } } }'
    )
  )
  lateralFiltered = await run(
    returns(
      'public.s72_lateral_whole_row()',
      '{ fields: { id: { nullable: false }, s71_label: { nullable: false } } }'
    )
  )
  firstRow = await run(returns('public.s73_scalar_first_row()', '{ nullable: false }'))
  firstNull = await run(returns('public.s73_scalar_first_null()', '{ nullable: false }'))
  allRows = await run(
    returns('public.s73_table_all_rows()', '{ fields: { x: { nullable: false } } }')
  )
  setofAll = await run(returns('public.s75_setof_all_rows()', '{ nullable: false }'))
  setofEmpty = await run(returns('public.s75_setof_empty()', '{ nullable: false }'))
  cteIdA = await run(field('public.s75_cte_two_aliases()', 'id_a'))
  cteIdB = await run(field('public.s75_cte_two_aliases()', 'id_b'))
  fullJoin = await run(field('public.s75_coalesce_full_join()', 'id'))
  fullJoinNullKey = await run(field('public.s75_coalesce_full_join_nullable_key()', 'id'))
  intersectA = await run(field('public.s75_intersect_tuples()', 'a'))
  intersectCommonA = await run(field('public.s75_intersect_common_null_tuple()', 'a'))
  unequalB = await run(field('public.s75_unequal_srfs()', 'b'))
}, 900_000)

/** The values of `column` in the rows of `select * from public.<fn>()`, with the number of rows */
async function execute(fn: string, column: string): Promise<{ rows: number; nulls: number }> {
  const client = new Client({ connectionString: await stackDbUrl() })
  await client.connect()
  try {
    const { rows } = await client.query<Record<string, unknown>>(`select * from public.${fn}()`)
    return { rows: rows.length, nulls: rows.filter((r) => r[column] === null).length }
  } finally {
    await client.end()
  }
}

/** The rows of `select * from public.<call>`, every column as the driver returns it */
async function rowsOf(call: string): Promise<Record<string, unknown>[]> {
  const client = new Client({ connectionString: await stackDbUrl() })
  await client.connect()
  try {
    return (await client.query<Record<string, unknown>>(`select * from public.${call}`)).rows
  } finally {
    await client.end()
  }
}

/** The elements of a set-returning function of one scalar, in the order it returns them */
async function elementsOf(fn: string): Promise<unknown[]> {
  return (await rowsOf(`${fn}() as t(x)`)).map((r) => r.x)
}

/** The value of the scalar function `fn`, or the SQLSTATE of the error it raises */
async function valueOf(fn: string): Promise<unknown> {
  const client = new Client({ connectionString: await stackDbUrl() })
  await client.connect()
  try {
    return (await client.query<{ v: unknown }>(`select public.${fn}() as v`)).rows[0]!.v
  } catch (e) {
    return { sqlstate: (e as { code?: string }).code }
  } finally {
    await client.end()
  }
}

describe('F1: IS DISTINCT FROM calls the equality operator of the type', () => {
  it('returns NULL where a user operator does, for two values that are not NULL', async () => {
    expect(await execute('s73_distinct_user_equality', 'differs')).toEqual({ rows: 1, nulls: 1 })
    expect(await execute('s73_distinct_builtin', 'differs')).toEqual({ rows: 1, nulls: 0 })
  })

  it('keeps the proof of the builtin operators (control)', () => {
    expect(rowOf(plain.text, 's73_distinct_builtin')).toBe('differs: boolean')
  })

  it('plans the call the marker reads', () => {
    expect(planned(plain.text, 's73_distinct_user_equality')).toBe(true)
  })

  it.failing('F1: does not prove a user equality operator true or false', () => {
    expect(rowOf(plain.text, 's73_distinct_user_equality')).toBe('differs: boolean | null')
  })
})

describe('F2: a declaration about a stored column removes that column, not the NULL of a join', () => {
  it('returns the NULL of the join (a NULL key is legal), and none where every child has a parent', async () => {
    expect(await execute('s73_child_labels', 'label')).toEqual({ rows: 2, nulls: 1 })
    expect(await execute('s73_required_child_labels', 'label')).toEqual({ rows: 2, nulls: 0 })
  })

  it('keeps both NULLs without the declaration (control)', () => {
    expect(rowOf(plain.text, 's73_child_labels')).toBe('label: string | null')
    expect(rowOf(plain.text, 's73_required_child_labels')).toBe('label: string | null')
  })

  // the stored claim has a value, which only a row that reads the stored column can print: both siblings must carry it
  it('applies the claim where nothing but the stored column makes the NULL: its value, no NULL (control)', () => {
    expect(storedLabel.diagnostics).toEqual([])
    expect(rowOf(storedLabel.text, 's73_required_child_labels')).toBe(`label: ${STORED_VALUE}`)
    expect(returnsOf(storedLabel.text, 's73_required_child_labels')).toBe(`{ label: ${STORED_VALUE} }[]`)
  })

  // asserted live, outside the marker below: a marker that fails on an absent or errored row stays green
  it('plans both calls with a row in the run that declares the stored column (what the marker needs)', () => {
    expect(planned(storedLabel.text, 's73_child_labels')).toBe(true)
    expect(planned(storedLabel.text, 's73_required_child_labels')).toBe(true)
  })

  // the optional NULL is the nullable-key sibling's only: the required-key sibling's exact type is asserted in the control above
  it('gives both siblings the claimed value, in the RPC row and in Functions.Returns (what the marker needs)', () => {
    const value = escapeRegExp(STORED_VALUE)
    for (const name of ['s73_child_labels', 's73_required_child_labels']) {
      expect(rowOf(storedLabel.text, name)).toMatch(new RegExp(`^label: ${value}( \\| null)?$`))
      expect(returnsOf(storedLabel.text, name)).toMatch(new RegExp(`^\\{ label: ${value}( \\| null)? \\}\\[\\]$`))
    }
  })

  // one expected failure per generated surface, each asserting the exact NULL-preserving type: a correction that
  // reaches only one of them leaves the other marker failing, and a merge that promotes both removes both markers
  it.failing('F2: keeps the NULL of the left join on the nullable-key sibling, in the RPC row', () => {
    expect(rowOf(storedLabel.text, 's73_child_labels')).toBe(`label: ${STORED_VALUE} | null`)
  })

  it.failing('F2: keeps the NULL of the left join on the nullable-key sibling, in Functions.Returns', () => {
    expect(returnsOf(storedLabel.text, 's73_child_labels')).toBe(`{ label: ${STORED_VALUE} | null }[]`)
  })
})

describe('F1 (single composite): a function that returns ONE composite prints every field nullable, computed-only included', () => {
  const EMBED = "supabase.from('computed_parents').select('id, computed_only_child(id, parent_id)')\n"

  it('returns a row of NULLs where it has no row to return (the composite itself is NULL)', async () => {
    const rows = await rowsOf('computed_only_child(null::public.computed_parents)')
    expect(rows).toEqual([{ id: null, parent_id: null }])
  })

  it('prints the embed of the computed-only function with every field nullable, and no Functions entry (pin)', async () => {
    const r = await run('export type Overrides = {}\n', EMBED)
    const key = "'r|public|computed_parents|id, computed_only_child(id, parent_id)'"
    const start = r.text.indexOf(key)
    expect(start).toBeGreaterThanOrEqual(0)
    const entry = r.text.slice(start, r.text.indexOf('\n    }', start))
    expect(entry).toContain('computed_only_child: PgrstObject<{ id: number | null; parent_id: number | null }>')
    expect(r.text).not.toMatch(/\n {8}computed_only_child: \{\n {10}Args:/)
  })
})

/** The `row:` line of the planned embed `'r|public|<parent>|*, <fn>(*)'`, as printed */
function embedRowOf(text: string, parent: string, fn: string): string {
  const start = text.indexOf(`'r|public|${parent}|*, ${fn}(*)': {`)
  expect(start).toBeGreaterThanOrEqual(0)
  const entry = text.slice(start, text.indexOf('\n    }', start))
  const row = /\n\s+row: (.*)\n/.exec(entry)
  expect(row).not.toBeNull()
  return shortened(row![1]!.trim())
}

/**
 * The members of `Functions['<name>']['Returns']` of each overload of `name`, in printed order, keyed by the overload
 * that returns them: `public` takes `public.users` (its argument type has `catchphrase`), `personal` takes
 * `personal.users` (it has none). The same approach as `returnsOfOverloads` of generate-overrides-function-rows.test.ts
 */
function overloadReturns(text: string, name: string): { public: string[]; personal: string[] } {
  const start = text.indexOf(`\n        ${name}: `)
  expect(start).toBeGreaterThanOrEqual(0)
  // the entry ends where the next function starts: the members of an overload are indented deeper
  const end = text.slice(start + 1).search(/\n {8}\S/)
  const entry = shortened(text.slice(start, end < 0 ? undefined : start + 1 + end))
  const overloads = entry
    .split(/\n {10}\| \{/)
    .slice(1)
    .map((overload) => {
      const argument = /\bp: (.*)\n/.exec(overload)?.[1] ?? ''
      const returns = /Returns: ([\s\S]*?)(?:\n {12}SetofOptions|\n {10}\}|$)/.exec(overload)?.[1]
      expect(returns).toBeDefined()
      const body = /^\{([\s\S]*)\}\[\]$/.exec(returns!.trim())?.[1]
      expect(body).toBeDefined()
      const members = body!
        .split(/;|\n/)
        .map((m) => m.trim())
        .filter((m) => m !== '')
      return { argument, members }
    })
  expect(overloads).toHaveLength(2)
  const [stored, other] = overloads.sort(
    (a, b) => Number(b.argument.includes('catchphrase')) - Number(a.argument.includes('catchphrase'))
  )
  expect(stored!.argument).toContain('catchphrase')
  expect(other!.argument).not.toContain('catchphrase')
  return { public: stored!.members, personal: other!.members }
}

// The embeds of a computed relationship are consumed through the relationship, not through `Functions` (an unnamed
// argument keeps the relationship and drops the routine: `exposed: false`). Each control is the same assertion in two
// states: the plain generation prints the whole embedded row with the exact plain types, and with the ONE declaration
// of a nullable field that field alone loses its NULL while every other field and the outer relationship keep their
// exact plain type. Both states are acceptance controls of a conforming merged generator.
describe('computed relationships: the embedded row in two states (plain, one declared field)', () => {
  // `arity_child(public.arity_parents)` and `computed_child(public.computed_parents)`: computed-only SETOF results
  // (`ROWS 1`, so the relationship is to-one and nullable) next to a competing same-name overload that is no relationship
  // (type_inference_cases.sql:127-147, 237-252). `id` is the proven primary key, `parent_id` an honest unknown whose
  // declaration the oracle measures as accepted (`tracerClass: nullable`)
  const CASES = [
    { fn: 'arity_child', parent: 'arity_parents' },
    { fn: 'computed_child', parent: 'computed_parents' },
  ].map(({ fn, parent }) => ({
    fn,
    parent,
    signature: `public.${fn}(public.${parent})`,
    source: `supabase.from('${parent}').select('*, ${fn}(*)')\n`,
    rowWith: (parentId: string): string =>
      `PgrstObject<{ id: number; ${fn}: PgrstObject<{ id: number; parent_id: ${parentId} }> | null }>`,
  }))

  // `s23_rows(public.users)` is one of two overloads of the same name (the other takes `personal.users` and prints
  // every field nullable): the embed is the independent evidence of which one the mapper resolved. The proven fields
  // are `id`, `username` and `channel_id`; `data` and `message` are honest unknowns (frozen `Returns` of the public
  // overload, fixtures/published-rpc@d1ffcc21-r9.d.ts:7782-7791)
  const S23_SOURCE = "supabase.from('users').select('*, s23_rows(*)')\n"
  const parentFields =
    "username: string; data: Json | null; age_range: unknown | null; status: SupabaseDatabase['public']['Enums']['user_status'] | null; catchphrase: unknown | null"
  const s23RowWith = (message: string): string =>
    `PgrstObject<{ ${parentFields}; s23_rows: PgrstObject<{ id: number; data: Json | null; message: ${message}; username: string; channel_id: number }>[] }>`

  // generated once per state, like every other control of this file: a generation outlasts the 5s timeout of a test
  const plainEmbeds: Record<string, GenerateDeclarationsResult> = {}
  const declaredEmbeds: Record<string, GenerateDeclarationsResult> = {}
  beforeAll(async () => {
    const none = 'export type Overrides = {}\n'
    for (const c of CASES) {
      plainEmbeds[c.fn] = await run(none, c.source)
      declaredEmbeds[c.fn] = await run(field(c.signature, 'parent_id'), c.source)
    }
    plainEmbeds.s23_rows = await run(none, S23_SOURCE)
    declaredEmbeds.s23_rows = await run(
      field('public.s23_rows(public.users)', 'message'),
      S23_SOURCE
    )
  }, 300_000)

  for (const { fn, parent, rowWith } of CASES) {
    it(`prints the plain embed of ${fn}: id is proven, parent_id and the relationship are nullable`, () => {
      expect(embedRowOf(plainEmbeds[fn]!.text, parent, fn)).toBe(rowWith('number | null'))
    })

    it(`narrows only parent_id of ${fn} when it alone is declared: id and the relationship NULL are preserved`, () => {
      expect(declaredEmbeds[fn]!.diagnostics).toEqual([])
      expect(embedRowOf(declaredEmbeds[fn]!.text, parent, fn)).toBe(rowWith('number'))
    })
  }

  it('prints the complete plain embedded row of s23_rows(public.users): three proven fields, data and message nullable', () => {
    expect(embedRowOf(plainEmbeds.s23_rows!.text, 'users', 's23_rows')).toBe(
      s23RowWith('string | null')
    )
  })

  it('narrows only message of s23_rows(public.users) when it alone is declared: every other field is exactly preserved', () => {
    expect(declaredEmbeds.s23_rows!.diagnostics).toEqual([])
    expect(embedRowOf(declaredEmbeds.s23_rows!.text, 'users', 's23_rows')).toBe(
      s23RowWith('string')
    )
  })

  // the Returns of both overloads (frozen fixture published-rpc@d1ffcc21-r9.d.ts:7768-7791): `public.users` is the traced
  // SQL overload (three proven fields), `personal.users` the PL/pgSQL one that prints every field nullable. The one
  // declaration names `s23_rows(public.users)` alone: it must narrow that overload's `message` and nothing else
  const PUBLIC_RETURNS = [
    'id: number',
    'data: Json | null',
    'message: string | null',
    'username: string',
    'channel_id: number',
  ]
  const PERSONAL_RETURNS = [
    'id: number | null',
    'data: Json | null',
    'message: string | null',
    'username: string | null',
    'channel_id: number | null',
  ]

  it('prints both Returns overloads of s23_rows exactly as the frozen fixture does when nothing is declared', () => {
    expect(overloadReturns(plainEmbeds.s23_rows!.text, 's23_rows')).toEqual({
      public: PUBLIC_RETURNS,
      personal: PERSONAL_RETURNS,
    })
  })

  it('narrows only message of the public.users Returns of s23_rows when it alone is declared: the personal.users overload is exactly preserved', () => {
    expect(declaredEmbeds.s23_rows!.diagnostics).toEqual([])
    expect(overloadReturns(declaredEmbeds.s23_rows!.text, 's23_rows')).toEqual({
      public: PUBLIC_RETURNS.map((m) => (m === 'message: string | null' ? 'message: string' : m)),
      personal: PERSONAL_RETURNS,
    })
  })
})

describe('F4: a scalar SQL function returns the first row of its query', () => {
  it('returns 1, a NULL where the NULL is the first row, and the NULL row where the function is a set', async () => {
    const client = new Client({ connectionString: await stackDbUrl() })
    await client.connect()
    try {
      const value = async (fn: string): Promise<unknown> =>
        (await client.query<{ v: unknown }>(`select public.${fn}() as v`)).rows[0]!.v
      expect(await value('s73_scalar_first_row')).toBe(1)
      expect(await value('s73_scalar_first_null')).toBeNull()
    } finally {
      await client.end()
    }
    expect(await execute('s73_table_all_rows', 'x')).toEqual({ rows: 2, nulls: 1 })
  })

  it('refuses the declaration where the first row is NULL, and where the set has a NULL row (controls)', () => {
    expect(refusals(firstNull, 'public.s73_scalar_first_null()')).toHaveLength(1)
    expect(refusals(allRows, 'public.s73_table_all_rows()')).toHaveLength(1)
  })

  it('plans the call, with a nullable result, in the plain run and in the run that declares it', () => {
    expect(rowOf(plain.text, 's73_scalar_first_row')).toBe('number | null')
    expect(rowOf(firstRow.text, 's73_scalar_first_row')).not.toBe('')
  })

  it.failing(
    'F4: accepts nullable: false for a scalar whose first row is not NULL, and types it number',
    () => {
      expect(firstRow.diagnostics).toEqual([])
      expect(rowOf(firstRow.text, 's73_scalar_first_row')).toBe('number')
    }
  )
})

describe('F5 (consumption): a set of scalars is judged per element, not as a scalar or as a table', () => {
  it('returns both elements, in the order of the body, the second NULL; the table returns the same rows', async () => {
    expect(await elementsOf('s75_setof_all_rows')).toEqual([1, null])
    expect(await elementsOf('s73_table_all_rows')).toEqual([1, null])
  })

  it('types the element nullable, as the table is (control)', () => {
    expect(rowOf(plain.text, 's75_setof_all_rows')).toBe('number | null')
    expect(rowOf(plain.text, 's73_table_all_rows')).toBe('x: number | null')
  })

  it('refuses nullable: false for the set of scalars, as for the table (control)', () => {
    expect(refusals(setofAll, 'public.s75_setof_all_rows()')).toHaveLength(1)
    expect(refusals(allRows, 'public.s73_table_all_rows()')).toHaveLength(1)
  })

  it('proves no NULL element in a set that has no element, and says so redundantly (control)', async () => {
    expect(await elementsOf('s75_setof_empty')).toEqual([])
    expect(rowOf(plain.text, 's75_setof_empty')).toBe('number')
    expect(setofEmpty.diagnostics).toEqual([])
  })
})

describe('4.3: outer-join evidence crosses a lateral subquery, and one alias of a CTE is not another', () => {
  it('returns the NULL row of the join through the lateral subquery, whole, when no filter says it matched', async () => {
    expect(await rowsOf('s75_lateral_whole_row_all()')).toEqual([
      { id: 1, s71_label: 'Ada' },
      { id: null, s71_label: null },
    ])
    // an honest unknown today; the declaration of its fields is false, a missed refusal the tracer is allowed. The
    // redesign should refuse it once the exact join witness is retained (the join's miss is certain, design 4.3): the
    // marker below pins that, the filtered twin is s72_lateral_whole_row
    expect(rowOf(plain.text, 's75_lateral_whole_row_all')).toBe(
      'id: number | null; s71_label: string | null'
    )
  })

  it('returns a NULL for the alias nothing filters, and none for the alias the filter reads', async () => {
    const rows = await rowsOf('s75_cte_two_aliases()')
    expect(rows).toEqual([
      { id_a: 1, id_b: 1 },
      { id_a: 1, id_b: null },
    ])
    expect(rowOf(plain.text, 's75_cte_two_aliases')).toBe('id_a: number; id_b: number | null')
    expect(await rowsOf('s75_cte_one_alias()')).toEqual([{ id_a: 1 }, { id_a: 1 }])
    expect(rowOf(plain.text, 's75_cte_one_alias')).toBe('id_a: number')
  })

  it('accepts nullable: false for the filtered alias, and refuses it for the other (controls)', () => {
    expect(cteIdA.diagnostics).toEqual([])
    expect(refusals(cteIdB, 'public.s75_cte_two_aliases()')).toHaveLength(1)
  })
})

describe('4.3: the miss of a join read in a lateral subquery is a refusal once the join witness is retained', () => {
  // `n = 2` has no match (SQL75:30-36), so both fields are NULL there: the declaration is false. Today the evidence is
  // discarded at the lateral boundary (trace.ts:2284-2299: `nullable` is kept, `queryNull` and the recovery are dropped),
  // and the tracer says nothing: a permitted missed refusal. The same row read without the subquery refuses, and the
  // twin with the filter, which recovers the NULL, accepts.
  it('refuses both fields of the same row read without the subquery (control)', () => {
    const messages = refusals(lateralDirect, 'public.s72_plain_whole_row_all()')
    expect(messages).toHaveLength(2)
    expectJoinRefusalPerField(messages)
  })

  it('accepts both fields of the twin whose filter says the join matched (control)', () => {
    expect(lateralFiltered.diagnostics).toEqual([])
    expect(planned(lateralFiltered.text, 's72_lateral_whole_row')).toBe(true)
  })

  it('plans the unfiltered call, nullable (what the marker needs)', () => {
    expect(planned(lateralAll.text, 's75_lateral_whole_row_all')).toBe(true)
  })

  // flips only when the refusal rests on the join: the message names the nullable side of the LEFT JOIN, and the
  // filtered twin above keeps accepting
  it.failing('4.3: refuses nullable: false for both fields, on the nullable side of the left join', () => {
    const messages = refusals(lateralAll, 'public.s75_lateral_whole_row_all()')
    expect(messages).toHaveLength(2)
    expectJoinRefusalPerField(messages)
  })
})

describe('4.4: two NULLs a row never has together', () => {
  it('has a value in every row of a COALESCE over the two sides of a FULL JOIN of keys that are not NULL', async () => {
    expect((await rowsOf('s75_coalesce_full_join()')).map((r) => r.id).sort()).toEqual([1, 2, 3])
    // the tracer cannot prove it: the honest type
    expect(rowOf(plain.text, 's75_coalesce_full_join')).toBe('id: number | null')
    expect(rowOf(fullJoin.text, 's75_coalesce_full_join')).not.toBe('')
  })

  it.failing('4.4: accepts nullable: false for it, and types the column number', () => {
    expect(fullJoin.diagnostics).toEqual([])
    expect(rowOf(fullJoin.text, 's75_coalesce_full_join')).toBe('id: number')
  })

  it('has a NULL where a key of the FULL JOIN can be NULL, and refuses the declaration (control)', async () => {
    expect((await rowsOf('s75_coalesce_full_join_nullable_key()')).map((r) => r.id)).toContain(null)
    expect(refusals(fullJoinNullKey, 'public.s75_coalesce_full_join_nullable_key()')).toHaveLength(
      1
    )
  })

  it('keeps one row of an INTERSECT whose arms are NULL in `a` in different tuples, so no NULL', async () => {
    expect(await rowsOf('s75_intersect_tuples()')).toEqual([{ a: 7, b: 0 }])
    expect(rowOf(plain.text, 's75_intersect_tuples')).toBe('a: number | null; b: number')
    expect(rowOf(intersectA.text, 's75_intersect_tuples')).not.toBe('')
  })

  it.failing('4.4: accepts nullable: false for `a` of that INTERSECT, and types it number', () => {
    expect(intersectA.diagnostics).toEqual([])
    expect(rowOf(intersectA.text, 's75_intersect_tuples')).toBe('a: number; b: number')
  })

  it('keeps the NULL tuple both arms hold, and refuses the declaration (control)', async () => {
    expect(await rowsOf('s75_intersect_common_null_tuple()')).toEqual([{ a: null, b: 1 }])
    expect(refusals(intersectCommonA, 'public.s75_intersect_common_null_tuple()')).toHaveLength(1)
  })
})

describe('4.6: the rows a result is sure to have', () => {
  it('is NULL for a scalar function that finds no row, and nullable in the plain type', async () => {
    expect(await valueOf('s75_scalar_empty')).toBeNull()
    expect(rowOf(plain.text, 's75_scalar_empty')).toBe('number | null')
  })

  it('is NULL for a scalar subquery with no row, an error (21000) for one with two, never the second one', async () => {
    expect(await rowsOf('s75_subquery_no_row()')).toEqual([{ n: null }])
    expect(rowOf(plain.text, 's75_subquery_no_row')).toBe('n: number | null')
    expect(await valueOf('s75_subquery_two_rows')).toEqual({ sqlstate: '21000' })
    // a call that never returns a row has no NULL one: `n: number` is provable, an honest unknown today
    expect(rowOf(plain.text, 's75_subquery_two_rows')).toBe('n: number | null')
  })

  it('pads the shorter set-returning function with NULL, and nothing where they are of one length', async () => {
    expect(await rowsOf('s75_unequal_srfs()')).toEqual([
      { a: 1, b: 1 },
      { a: 2, b: 2 },
      { a: null, b: 3 },
    ])
    expect(await rowsOf('s75_equal_srfs()')).toEqual([
      { a: 1, b: 4 },
      { a: 2, b: 5 },
      { a: 3, b: 6 },
    ])
    // both are unknowns today: for the unequal pair that is the truth (`a` is NULL in the last row), for the equal pair a
    // precision loss the redesign should prove
    expect(rowOf(plain.text, 's75_unequal_srfs')).toBe('a: number | null; b: number | null')
    expect(rowOf(plain.text, 's75_equal_srfs')).toBe('a: number | null; b: number | null')
  })

  it('removes only the NULL of the declared field when one of two unequal set-returning functions is declared', async () => {
    // the shorter function pads `a` with NULL in the last row; `b` comes from the longer one and is never NULL. A
    // declaration of `b` alone is true and must leave `a` nullable, in the planned row and in `Returns`
    expect((await rowsOf('s75_unequal_srfs()')).at(-1)).toEqual({ a: null, b: 3 })
    expect(unequalB.diagnostics).toEqual([])
    expect(rowOf(unequalB.text, 's75_unequal_srfs')).toBe('a: number | null; b: number')
    expect(returnsOf(unequalB.text, 's75_unequal_srfs')).toBe('{ a: number | null b: number }[]')
  })
})
