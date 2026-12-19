import { generateDeclarations, type AcquiredSchema, type GenerateDeclarationsResult } from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'
import { Client } from 'pg'

// The twelfth conformance round of the routine descriptor (migration 90, `s90_*`): the refusal certifier
// (`src/tracer/refusal.ts`), the only producer of the NULL a query makes itself. It gives a certificate to a statement of
// literals the grammar recognises as a whole, read the way the function's consumer reads it, and to nothing else. Each
// control pairs a statement it tells with one it leaves alone, and says which of the two a declaration meets:
//   - refused: PostgreSQL returns a NULL for the field whatever the data holds, and the generator says so;
//   - valid: no call returns a NULL, and the declaration is taken;
//   - missed refusal (outside the refusal grammar): a NULL is returned and no certificate tells it, so the declaration is
//     accepted, applied and wrong. A documented precision loss, never a reason to refuse a declaration that may be valid.
// The proof side is independent: the cases at the end are NULL-ness the tracer proves, or does not, with no refusal around.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const CALLS = [
  's90_union_literals',
  's90_values_null',
  's90_derived_null',
  's90_cte_null',
  's90_ordered_null',
  's90_derived_filtered',
  's90_cte_limited',
  's90_domain_cast',
  's90_inherited_join',
  's66_values_converted_null',
  's82_unlimited_subquery',
  's90_set_rows',
  's90_scalar_rows',
  's90_scalar_one_row',
  's90_scalar_ordered',
  's73_scalar_first_row',
  's73_scalar_first_null',
  's73_table_all_rows',
  's90_pair_ordered',
  's90_pair_one_row',
  's87_composite_first',
  's90_null_box',
  's90_null_boxes',
  's90_null_box_table',
  's90_no_boxes',
  's90_null_pair',
  's90_null_pairs',
  's90_null_pair_table',
  's90_null_solos',
  's78_collide',
  's78_collide_late_null',
  's82_collide_equal',
  's82_collide_equal_late_null',
  's90_lateral_recovered',
  's90_lateral_unfiltered',
  's90_cte_instances',
  's90_conversion_barrier',
  's90_missed_set',
]
// the computed relationships of `s74_owner` return a set of one row type, and the views are read whole
const EMBEDS = ['s90_boxes', 's90_boxes_missed', 's74_owner_nulls']
const SOURCE =
  [
    ...CALLS.map((f) => `supabase.rpc('${f}')`),
    ...EMBEDS.map(
      (e) =>
        `supabase.from('s74_owner').select('id, ${e}(id, ${e === 's74_owner_nulls' ? 'tag' : 'label'})')`
    ),
    "supabase.from('s90_literal_view').select('*')",
    "supabase.from('s90_missed_view').select('*')",
  ].join('\n') + '\n'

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

/** The row of the embed `embed` of `s74_owner`, as printed: the rows are an array of `PgrstObject<{ ... }>` */
function embedRowOf(text: string, embed: string, columns: string): string {
  const row = /row: PgrstObject<\{ (.*) \}>\n/.exec(
    entryOf(text, `r|public|s74_owner|id, ${embed}(${columns})`)
  )
  expect(row).not.toBeNull()
  return row![1]!.trim()
}

/** What `Returns` of the function `name` says, on one line */
function returnsOf(text: string, name: string): string {
  const start = text.indexOf(`        ${name}: {\n          Args:`)
  expect(start).toBeGreaterThanOrEqual(0)
  const from = text.indexOf('Returns: ', start) + 'Returns: '.length
  const ends = ['\n          SetofOptions', '\n        }']
    .map((m) => text.indexOf(m, from))
    .filter((i) => i >= 0)
  return text
    .slice(from, Math.min(...ends))
    .split('\n')
    .map((l) => l.trim())
    .join(' ')
}

/** The `Row` printed for the view `name` in `Database['public']['Views']`, on one line */
function viewRowOf(text: string, name: string): string {
  const start = text.indexOf(`        ${name}: {\n          Row: {`)
  expect(start).toBeGreaterThanOrEqual(0)
  const from = text.indexOf('{', start + `        ${name}: {\n          Row: `.length - 1)
  return text
    .slice(from, text.indexOf('\n          }', from))
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '{')
    .join('; ')
}

/** The refusals of a declaration of `signature` */
const refusals = (r: GenerateDeclarationsResult, signature: string): string[] =>
  r.diagnostics
    .filter((d) => d.code === DiagnosticCode.OverridesConflict)
    .map((d) => String(d.messageText))
    .filter((m) => m.includes(`'${signature}'`))

/** The declarations that a field is never NULL: `'*'` is the value of a function that returns a scalar */
const declaring = (fns: Record<string, string[]>): string => `export type Overrides = {
  functions: {
${Object.entries(fns)
  .map(
    ([signature, fields]) =>
      `    'public.${signature}': { returns: ${
        fields[0] === '*'
          ? '{ nullable: false }'
          : `{ fields: { ${fields.map((f) => `${f}: { nullable: false }`).join(', ')} } }`
      }, reason: 'r' },\n`
  )
  .join('')}  }
}
`

const declaringColumns = (columns: string[]): string => `export type Overrides = {
  columns: {
${columns.map((c) => `    '${c}': { read: { nullable: false }, reason: 'r' },\n`).join('')}  }
}
`

// a refused declaration spoils the file: nothing of it is applied. The declarations of a group are made together, so a
// group has no refusal at all (and its types are the narrowed ones), or it is the group of the refusals
// PostgreSQL returns a NULL for the field, and the certifier tells it
const REFUSED: Record<string, string[]> = {
  // an entirely literal UNION ALL, a VALUES list, one derived table, one WITH query, a sort of integers
  's90_union_literals()': ['v'],
  's90_values_null()': ['v'],
  's90_derived_null()': ['v'],
  's90_cte_null()': ['v'],
  's90_ordered_null()': ['v'],
  // a set returns every row, and so does a table
  's90_set_rows()': ['*'],
  's73_table_all_rows()': ['x'],
  // a scalar function and a single composite read exactly one row
  's90_scalar_one_row()': ['*'],
  's90_pair_one_row()': ['a'],
  // a whole datum that is NULL: every attribute of the wire type is NULL, however the function declares them
  's90_null_box()': ['id', 'label'],
  's90_null_boxes()': ['id', 'label'],
  's90_null_box_table()': ['id', 'label'],
  's74_owner_nulls(public.s74_owner)': ['id', 'tag'],
  // two columns of one name: the response presents the later one, which is the NULL one here
  's78_collide_late_null()': ['column1'],
  's82_collide_equal_late_null()': ['column1'],
  // accepted beside the refusals, and applied with none of them: the file is rejected as a whole
  's90_missed_set()': ['v'],
}
// no call returns a NULL for the field, whether the certifier has nothing to say of the statement or says nothing
const VALID: Record<string, string[]> = {
  // the controls of the wrappers: the same statement over no row
  's90_derived_filtered()': ['v'],
  's90_cte_limited()': ['v'],
  // a domain that is NOT NULL: the conversion of the NULL raises, and a call that raises returns no NULL
  's90_domain_cast()': ['v'],
  // a join of two tables of one inheritance tree: every row matches itself, whichever way a foreign key runs
  's90_inherited_join()': ['name'],
  // the cast function maps the first NULL to `ONLINE`: no value is NULL
  's66_values_converted_null()': ['k'],
  // a scalar function returns the first row: the sort says which one it is (a UNION ALL does not, see MISSED)
  's90_scalar_ordered()': ['*'],
  's73_scalar_first_row()': ['*'],
  // the datum is behind a filter no row passes
  's90_no_boxes()': ['id', 'label'],
  // the NULL attribute is in the column the response does not present
  's78_collide()': ['column1'],
  's82_collide_equal()': ['column1'],
}
// a NULL that no certificate tells: the declaration is accepted and applied, and no call satisfies it
const MISSED: Record<string, string[]> = {
  // the value is NULL because a relation is read
  's90_missed_set()': ['v'],
  // a domain arm: the statement is not the literals the grammar reads
  's82_unlimited_subquery()': ['v'],
  // a row type of one attribute: whether the one column is the datum or its attribute is not decided
  's90_null_solos()': ['a'],
  // a composite type made with CREATE TYPE: the catalog the tracer reads does not list its attributes
  's90_null_pairs()': ['a', 'b'],
  's90_null_pair_table()': ['a', 'b'],
  // a scalar function over a sort: only one row of literals is told
  's73_scalar_first_null()': ['*'],
  // a scalar function over rows no sort orders: which of them is the first is unspecified, so the certifier tells no row
  // of it (a withheld certificate, the NULL row may or may not be the one returned)
  's90_scalar_rows()': ['*'],
  // the rows of a computed relationship, behind a relation
  's90_boxes_missed(public.s74_owner)': ['id'],
}

let plain: GenerateDeclarationsResult
let refused: GenerateDeclarationsResult
let valid: GenerateDeclarationsResult
let missed: GenerateDeclarationsResult
let pair: GenerateDeclarationsResult
let boxes: GenerateDeclarationsResult
let viewRefused: GenerateDeclarationsResult
let viewMissed: GenerateDeclarationsResult
beforeAll(async () => {
  plain = await run('export type Overrides = {}\n')
  refused = await run(declaring(REFUSED))
  valid = await run(declaring(VALID))
  missed = await run(declaring(MISSED))
  pair = await run(
    declaring({
      's90_pair_ordered()': ['a'],
      's87_composite_first()': ['v'],
      's90_null_pair()': ['a'],
    })
  )
  boxes = await run(declaring({ 's90_boxes(public.s74_owner)': ['id'] }))
  viewRefused = await run(declaringColumns(['public.s90_literal_view.label']))
  viewMissed = await run(declaringColumns(['public.s90_missed_view.label']))
}, 900_000)

let db: Client
beforeAll(async () => {
  db = new Client({ connectionString: await stackDbUrl() })
  await db.connect()
}, 60_000)
afterAll(async () => {
  await db.end()
})

// the rows are compared as a set, the NULL last, unless the function sorts them
const order = (a: unknown, b: unknown): number =>
  a === b ? 0 : a === null ? 1 : b === null ? -1 : String(a) < String(b) ? -1 : 1

/** The column `v` of the rows of `select * from public.<fn>()`, sorted: the NULL last */
async function values(fn: string, column = 'v'): Promise<unknown[]> {
  const result = await db.query<Record<string, unknown>>(`select * from public.${fn}()`)
  return result.rows.map((r) => r[column]).sort(order)
}

/** The value of the scalar function `fn` */
async function scalar(fn: string): Promise<unknown> {
  return (await db.query<{ v: unknown }>(`select public.${fn}() as v`)).rows[0]!.v
}

describe('grammar: the statement the certifier tells, and the same wrapper over a statement it leaves alone', () => {
  it('returns the NULL row of each statement that it tells', async () => {
    for (const fn of [
      's90_union_literals',
      's90_values_null',
      's90_derived_null',
      's90_ordered_null',
    ]) {
      expect(await values(fn)).toContain(null)
    }
    expect(await values('s90_cte_null')).toEqual([null])
  })

  it('refuses the declaration that the field is never NULL, in a UNION ALL of literals, a VALUES list, one derived table, one WITH query and a sort', () => {
    for (const fn of [
      's90_union_literals',
      's90_values_null',
      's90_derived_null',
      's90_cte_null',
      's90_ordered_null',
    ]) {
      const found = refusals(refused, `public.${fn}()`)
      expect(found).toHaveLength(1)
      expect(found[0]).toContain('NULL constant')
    }
  })

  it('publishes the field as nullable where nothing is declared', () => {
    for (const fn of [
      's90_union_literals',
      's90_values_null',
      's90_derived_null',
      's90_cte_null',
      's90_ordered_null',
    ]) {
      expect(rowOf(plain.text, fn)).toMatch(/^v: (number|string) \| null$/)
    }
  })

  it('accepts it over the same wrapper with no row, and applies it (controls)', async () => {
    expect(await values('s90_derived_filtered')).toEqual([])
    expect(await values('s90_cte_limited')).toEqual([])
    expect(refusals(valid, 'public.s90_derived_filtered()')).toEqual([])
    expect(refusals(valid, 'public.s90_cte_limited()')).toEqual([])
    expect(rowOf(plain.text, 's90_derived_filtered')).toBe('v: number | null')
    expect(rowOf(valid.text, 's90_derived_filtered')).toBe('v: number')
    expect(rowOf(valid.text, 's90_cte_limited')).toBe('v: number')
  })

  it('accepts it where a conversion decides the value: a domain that is NOT NULL, a cast function (controls)', async () => {
    // the conversion of the NULL to the domain raises, so no call returns it
    await expect(values('s90_domain_cast')).rejects.toThrow(/does not allow null values/)
    // the cast function maps the first NULL of the list to `ONLINE`
    expect((await values('s66_values_converted_null', 'k')).includes(null)).toBe(false)
    expect(refusals(valid, 'public.s90_domain_cast()')).toEqual([])
    expect(refusals(valid, 'public.s66_values_converted_null()')).toEqual([])
    expect(rowOf(valid.text, 's90_domain_cast')).toBe('v: string')
    expect(rowOf(valid.text, 's66_values_converted_null')).not.toContain('| null')
  })

  it('accepts it over a join no key says matches: the rows of a child match themselves through the parent (control)', async () => {
    expect(await values('s90_inherited_join', 'name')).not.toContain(null)
    expect(refusals(valid, 'public.s90_inherited_join()')).toEqual([])
    expect(rowOf(plain.text, 's90_inherited_join')).toBe('name: string | null')
    expect(rowOf(valid.text, 's90_inherited_join')).toBe('name: string')
  })

  it('accepts a group of valid declarations with no diagnostic at all', () => {
    expect(valid.diagnostics).toEqual([])
  })

  // missed refusal (outside the refusal grammar): the first arm casts to a domain, so the statement has no certificate
  it('accepts it where one arm is a domain, a NULL no certificate tells (missed refusal)', async () => {
    expect(await values('s82_unlimited_subquery')).toContain(null)
    expect(refusals(missed, 'public.s82_unlimited_subquery()')).toEqual([])
  })
})

describe('consumption: the certificate is read the way the consumer reads the rows', () => {
  it('returns the first row to a scalar function, and every row to a set', async () => {
    // the first row of an unordered UNION ALL is not guaranteed: either of its rows is returned
    expect([1, null]).toContain(await scalar('s90_scalar_rows'))
    expect(await values('s90_set_rows', 's90_set_rows')).toEqual([1, null])
    expect(await scalar('s73_scalar_first_row')).toBe(1)
    expect(await values('s73_table_all_rows', 'x')).toEqual([1, null])
  })

  it('refuses the NULL of a set, whatever its other rows hold, and of a scalar function over exactly one row', async () => {
    expect(refusals(refused, 'public.s90_set_rows()')).toHaveLength(1)
    expect(refusals(refused, 'public.s73_table_all_rows()')).toHaveLength(1)
    expect(await scalar('s90_scalar_one_row')).toBeNull()
    expect(refusals(refused, 'public.s90_scalar_one_row()')).toHaveLength(1)
  })

  it('accepts the declaration over a scalar function whose sort puts a value, not the NULL, first (controls)', async () => {
    expect(await scalar('s90_scalar_ordered')).toBe(1)
    expect(await scalar('s73_scalar_first_row')).toBe(1)
    expect(refusals(valid, 'public.s90_scalar_ordered()')).toEqual([])
    expect(refusals(valid, 'public.s73_scalar_first_row()')).toEqual([])
    expect(rowOf(valid.text, 's90_scalar_ordered')).toBe('number')
    expect(rowOf(valid.text, 's73_scalar_first_row')).toBe('number')
  })

  // withheld: the rows of an unordered UNION ALL have no first one, so the declaration is neither refused nor guaranteed
  it('withholds the certificate over a scalar function of several rows no sort orders', () => {
    expect(refusals(missed, 'public.s90_scalar_rows()')).toEqual([])
    expect(rowOf(plain.text, 's90_scalar_rows')).toBe('number | null')
    expect(rowOf(missed.text, 's90_scalar_rows')).toBe('number')
  })

  // missed refusal (outside the refusal grammar): the first row is the NULL, and a scalar function over a sort is no
  // single row of literals
  it('accepts it over a scalar function that sorts the NULL first (missed refusal)', async () => {
    expect(await scalar('s73_scalar_first_null')).toBeNull()
    expect(refusals(missed, 'public.s73_scalar_first_null()')).toEqual([])
    expect(rowOf(plain.text, 's73_scalar_first_null')).toBe('number | null')
    expect(rowOf(missed.text, 's73_scalar_first_null')).toBe('number')
  })

  it('reads one row for a single composite: ordered, the first row has no NULL', async () => {
    const first = (await db.query(`select (public.s90_pair_ordered()).*`)).rows
    expect(first).toEqual([{ a: 1, b: 'x' }])
    // a declaration is ignored with a warning where a single composite is returned, whatever the rows hold
    expect(refusals(pair, 'public.s90_pair_ordered()')).toEqual([])
    expect(refusals(pair, 'public.s87_composite_first()')).toEqual([])
    // `s90_null_pair` is the other single composite of the group
    expect(pair.warnings.filter((w) => /'a' is not kept/.test(w))).toHaveLength(2)
    expect(pair.warnings.filter((w) => /'v' is not kept/.test(w))).toHaveLength(1)
    expect(rowOf(pair.text, 's90_pair_ordered')).toBe('a: number | null; b: string | null')
  })

  it('refuses it where the one row of a single composite has the NULL (control)', async () => {
    expect((await db.query(`select (public.s90_pair_one_row()).*`)).rows).toEqual([
      { a: null, b: 'x' },
    ])
    expect(refusals(refused, 'public.s90_pair_one_row()')).toHaveLength(1)
  })
})

describe('identity: the NULL belongs to the column the response presents', () => {
  it('returns the NULL in the later column of two with one name', async () => {
    // node-pg keeps the later of two columns with one name, as the response of PostgREST does
    expect(
      await db.query(`select * from public.s78_collide_late_null()`).then((r) => r.rows)
    ).toEqual([{ column1: null }])
    expect(await db.query(`select * from public.s78_collide()`).then((r) => r.rows)).toEqual([
      { column1: 'ok' },
    ])
    expect(
      await db.query(`select * from public.s82_collide_equal_late_null()`).then((r) => r.rows)
    ).toEqual([{ column1: null }])
    expect(await db.query(`select * from public.s82_collide_equal()`).then((r) => r.rows)).toEqual([
      { column1: 'ok' },
    ])
  })

  it('refuses the declaration where the later column is the NULL one, and accepts it where the earlier one is', () => {
    expect(refusals(refused, 'public.s78_collide_late_null()')).toHaveLength(1)
    expect(refusals(refused, 'public.s82_collide_equal_late_null()')).toHaveLength(1)
    expect(refusals(valid, 'public.s78_collide()')).toEqual([])
    expect(refusals(valid, 'public.s82_collide_equal()')).toEqual([])
  })
})

describe('whole datum: a NULL composite is a row of NULLs, whatever the attributes say', () => {
  it('returns a row whose every attribute is NULL', async () => {
    expect((await db.query(`select (public.s90_null_box()).*`)).rows).toEqual([
      { id: null, label: null },
    ])
    expect((await db.query(`select * from public.s90_null_boxes()`)).rows).toEqual([
      { id: null, label: null },
    ])
    expect((await db.query(`select * from public.s90_null_box_table()`)).rows).toEqual([
      { id: null, label: null },
    ])
  })

  it('refuses the declaration for every attribute of the wire type, for a row type, a set of one and a table', () => {
    for (const fn of ['s90_null_box', 's90_null_boxes', 's90_null_box_table']) {
      expect(refusals(refused, `public.${fn}()`)).toHaveLength(2)
    }
    expect(refusals(refused, 'public.s74_owner_nulls(public.s74_owner)')).toHaveLength(2)
  })

  it('accepts it where the datum is behind a filter no row passes (control)', async () => {
    expect((await db.query(`select * from public.s90_no_boxes()`)).rows).toEqual([])
    expect(refusals(valid, 'public.s90_no_boxes()')).toEqual([])
    expect(rowOf(plain.text, 's90_no_boxes')).toBe('id: number | null; label: string | null')
    expect(rowOf(valid.text, 's90_no_boxes')).toBe('id: number; label: string')
  })

  // missed refusal (outside the refusal grammar): a composite type made with CREATE TYPE is not in the catalog the
  // tracer reads, so its attributes are not positively known and the NULL datum has no certificate
  it('accepts it over a composite type the catalog does not list (missed refusal)', async () => {
    expect((await db.query(`select * from public.s90_null_pairs()`)).rows).toEqual([
      { a: null, b: null },
    ])
    expect((await db.query(`select * from public.s90_null_pair_table()`)).rows).toEqual([
      { a: null, b: null },
    ])
    for (const fn of ['s90_null_pairs', 's90_null_pair_table']) {
      expect(refusals(missed, `public.${fn}()`)).toEqual([])
      expect(rowOf(missed.text, fn)).toBe('a: number; b: string')
    }
    // a single composite is never narrowed: its declaration is ignored with a warning
    expect(refusals(pair, 'public.s90_null_pair()')).toEqual([])
    expect(pair.warnings.filter((w) => /'a' is not kept/.test(w))).toHaveLength(2)
  })

  // missed refusal (outside the refusal grammar): one attribute makes the one column of the body the datum or its
  // attribute, and the certifier does not decide which
  it('accepts it over a row type of one attribute (missed refusal)', async () => {
    expect((await db.query(`select * from public.s90_null_solos()`)).rows).toEqual([{ a: null }])
    expect(refusals(missed, 'public.s90_null_solos()')).toEqual([])
    expect(rowOf(missed.text, 's90_null_solos')).toBe('a: number')
  })
})

describe('proof independence: what the tracer proves does not wait on the refusal', () => {
  it('recovers the column of the row of a lateral join that a filter on its stored column proves matched', async () => {
    expect((await db.query(`select * from public.s90_lateral_recovered()`)).rows).toEqual([
      { id: 1, maybe: null },
    ])
    // `maybe` is a NULLIF: a sibling a recovery does not touch
    expect(rowOf(plain.text, 's90_lateral_recovered')).toBe('id: number; maybe: number | null')
    expect(returnsOf(plain.text, 's90_lateral_recovered')).toContain('id: number')
  })

  it('keeps the column nullable without the filter (control)', () => {
    expect(rowOf(plain.text, 's90_lateral_unfiltered')).toBe(
      'id: number | null; maybe: number | null'
    )
  })

  it('recovers one instance of a CTE and not the other', async () => {
    expect((await db.query(`select * from public.s90_cte_instances()`)).rows).toEqual([
      { xid: 1, yid: null },
    ])
    expect(rowOf(plain.text, 's90_cte_instances')).toBe('xid: number; yid: number | null')
  })

  it('does not recover the column a conversion that may return NULL reads', async () => {
    // the matched row has a NULL `t`: `infinity` has no time of day
    expect((await db.query(`select * from public.s90_conversion_barrier()`)).rows).toEqual([
      { id: 1, t: null },
    ])
    expect(rowOf(plain.text, 's90_conversion_barrier')).toBe('id: number; t: string | null')
  })
})

describe('override application: a missed refusal narrows the types, a refusal and a single composite do not', () => {
  it('narrows the call and `Returns` of a set where the NULL is missed', async () => {
    expect(await values('s90_missed_set')).toEqual([null])
    expect(refusals(missed, 'public.s90_missed_set()')).toEqual([])
    expect(missed.diagnostics).toEqual([])
    expect(rowOf(plain.text, 's90_missed_set')).toBe('v: number | null')
    expect(rowOf(missed.text, 's90_missed_set')).toBe('v: number')
    expect(returnsOf(plain.text, 's90_missed_set')).toContain('v: number | null')
    expect(returnsOf(missed.text, 's90_missed_set')).toContain('v: number')
    expect(returnsOf(missed.text, 's90_missed_set')).not.toContain('v: number | null')
  })

  it('applies nothing of a file that holds a refusal, the declaration it accepts beside it included', () => {
    expect(refusals(refused, 'public.s90_missed_set()')).toEqual([])
    expect(rowOf(refused.text, 's90_missed_set')).toBe('v: number | null')
    expect(rowOf(refused.text, 's90_union_literals')).toBe('v: number | null')
  })

  it('refuses a declaration over the rows of a computed relationship that are a whole NULL, and types the embed as it is', () => {
    expect(refusals(boxes, 'public.s90_boxes(public.s74_owner)')).toHaveLength(1)
    expect(embedRowOf(boxes.text, 's90_boxes', 'id, label')).toContain(
      's90_boxes: PgrstObject<{ id: number | null; label: string | null }>[]'
    )
  })

  it('narrows the embed where the rows of a computed relationship are behind a relation (missed refusal)', async () => {
    expect(
      (await db.query(`select (public.s90_boxes_missed(o)).* from public.s74_owner o`)).rows
    ).toEqual([
      { id: null, label: null },
      { id: null, label: null },
    ])
    expect(refusals(missed, 'public.s90_boxes_missed(public.s74_owner)')).toEqual([])
    expect(embedRowOf(plain.text, 's90_boxes_missed', 'id, label')).toContain(
      's90_boxes_missed: PgrstObject<{ id: number | null; label: string | null }>[]'
    )
    expect(embedRowOf(missed.text, 's90_boxes_missed', 'id, label')).toContain(
      's90_boxes_missed: PgrstObject<{ id: number; label: string | null }>[]'
    )
    expect(returnsOf(missed.text, 's90_boxes_missed')).toContain('id: number')
    expect(returnsOf(missed.text, 's90_boxes_missed')).not.toContain('id: number | null')
  })

  it('refuses a declaration over the column of a view that is the literals, and applies one over a view of a join', async () => {
    expect(
      await db.query(`select label from public.s90_literal_view`).then((r) => r.rows)
    ).toContainEqual({
      label: null,
    })
    const messages = viewRefused.diagnostics
      .filter((d) => d.code === DiagnosticCode.OverridesConflict)
      .map((d) => String(d.messageText))
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatch(/s90_literal_view.*NULL constant/)
    expect(viewRowOf(viewRefused.text, 's90_literal_view')).toBe('id: number; label: string | null')
    // a view of a join: missed, so the declaration is applied. The rows are NULL in every case
    expect((await db.query(`select count(label) from public.s90_missed_view`)).rows[0]).toEqual({
      count: '0',
    })
    expect(viewMissed.diagnostics).toEqual([])
    expect(viewRowOf(plain.text, 's90_missed_view')).toBe('id: number; label: string | null')
    expect(viewRowOf(viewMissed.text, 's90_missed_view')).toBe('id: number; label: string')
  })
})
