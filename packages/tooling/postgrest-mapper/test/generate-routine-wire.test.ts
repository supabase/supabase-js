import { Client } from 'pg'
import {
  buildRoutineDescriptors,
  generateDeclarations,
  type AcquiredSchema,
  type GenerateDeclarationsResult,
} from '../src'
import { DiagnosticCode } from '../src/content-mapper/options'
import { routineOfCall } from '../src/printer/routines'
import { acquireFromStack, plannerWasmPath, stackDbUrl } from './support/acquired'
import { createTempProject } from './support/project'

// A column of a routine result is told by its place on the wire, never by its name, and a result the planner cannot expand
// is as opaque to every reader as one it knows nothing of (migrations 78 and 80, `s78_*` and `s80_*`). Each case has the rows PostgreSQL
// returns, what the generator publishes for the call and for `Returns`, and the declarations it takes or refuses.

let acquired: AcquiredSchema
beforeAll(async () => {
  acquired = await acquireFromStack()
}, 120_000)

const OVERRIDES = 'src/supabase.overrides.ts'
const CALLS = [
  's78_collide',
  's78_collide_single',
  's78_collide_late_null',
  's78_named',
  's78_unnamed_second',
  's78_private_rows',
  's78_exposed_rows',
  's80_partition_rows',
  's80_partitioned_rows',
]
const SOURCE =
  CALLS.map((f) => `supabase.rpc('${f}')`).join('\n') +
  "\nsupabase.rpc('s78_collide').select('column1')\n" +
  "supabase.from('vo_orgs').select('id, s78_org_private_projects(id)')\n"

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

/** The printed entry of the call of `name` that selects `select` */
function entryOf(text: string, name: string, select: string): string {
  const start = text.indexOf(`'f|public|${name}|${select}': {`)
  expect(start).toBeGreaterThanOrEqual(0)
  return text.slice(start, text.indexOf('\n    }', start))
}

/** The row the planned call of `name` returns, as printed: `column1: string | null`. `select` is what the call selects */
function rowOf(text: string, name: string, select = '*'): string {
  const start = text.indexOf(`'f|public|${name}|${select}': {`)
  expect(start).toBeGreaterThanOrEqual(0)
  const entry = text.slice(start, text.indexOf('\n    }', start))
  const row = /row: (?:PgrstObject<\{ (.*?) \}>|(.*))\n/.exec(entry)
  expect(row).not.toBeNull()
  return (row![1] ?? row![2])!.trim()
}

/** What `Returns` of the function `name` says, on one line: `{ a: number | null; b: string }[]` */
function returnsOf(text: string, name: string): string {
  const start = text.indexOf(`        ${name}: {\n          Args:`)
  expect(start).toBeGreaterThanOrEqual(0)
  const from = text.indexOf('Returns: ', start) + 'Returns: '.length
  const ends = ['\n          SetofOptions', '\n        }']
    .map((m) => text.indexOf(m, from))
    .filter((i) => i >= 0)
  const lines = text
    .slice(from, Math.min(...ends))
    .split('\n')
    .map((l) => l.trim())
  return lines
    .map((l, i) =>
      i > 0 && !l.startsWith('}') && lines[i - 1] !== '{' ? `; ${l}` : i > 0 ? ` ${l}` : l
    )
    .join('')
    .replace('{; ', '{ ')
    .replace(/\{(\S)/, '{ $1')
}

const messages = (r: GenerateDeclarationsResult, code: number): string[] =>
  r.diagnostics
    .filter((d) => d.code === code)
    .map((d) => String(d.messageText).replace(/^\S+:\d+:\d+ /, ''))
    .sort()

const declaring = (fns: Record<string, string[]>): string => `export type Overrides = {
  functions: {
${Object.entries(fns)
  .map(
    ([signature, fields]) =>
      `    'public.${signature}': { returns: { fields: { ${fields.map((f) => `${f}: { nullable: false }`).join(', ')} } }, reason: 'r' },\n`
  )
  .join('')}  }
}
`

let plain: GenerateDeclarationsResult
let accepted: GenerateDeclarationsResult
let refused: GenerateDeclarationsResult
beforeAll(async () => {
  plain = await run('export type Overrides = {}\n')
  accepted = await run(
    declaring({
      // two columns called `column1`: the response presents the later one, which is a text and never NULL
      's78_collide()': ['column1'],
      // the controls: a column that has no other of its name
      's78_named()': ['b'],
      's78_unnamed_second()': ['column2'],
      's78_exposed_rows()': ['id'],
      's80_partitioned_rows()': ['id'],
    })
  )
  refused = await run(
    declaring({
      // the later column is NULL: the query makes the one column the response presents NULL
      's78_collide_late_null()': ['column1'],
      // the rows of a relation the planner cannot expand have no column to declare
      's78_private_rows()': ['id'],
      's80_partition_rows()': ['id'],
    })
  )
}, 480_000)

let db: Client
beforeAll(async () => {
  db = new Client({ connectionString: await stackDbUrl() })
  await db.connect()
})
afterAll(async () => {
  await db.end()
})

/** The values of `select * from public.<fn>()`, one array per row, in the order of the columns */
async function values(fn: string): Promise<unknown[][]> {
  const { rows } = await db.query({ text: `select * from public.${fn}()`, rowMode: 'array' })
  return rows as unknown[][]
}

describe('two columns with one name', () => {
  it('returns NULL in the first column and a text in the second', async () => {
    expect(await values('s78_collide')).toEqual([[null, 'ok']])
    expect(await values('s78_collide_single')).toEqual([[null, 'ok']])
    expect(await values('s78_collide_late_null')).toEqual([[1, null]])
    // the controls
    expect(await values('s78_named')).toEqual([[null, 'ok']])
    expect(await values('s78_unnamed_second')).toEqual([[null, 'ok']])
  })

  it('refuses a column the name alone reaches when several columns share it, as PostgreSQL does', () => {
    // `select('column1')` reads `pgrst_call.column1`, which PostgreSQL rejects as ambiguous (42702): the call is an
    // error, so neither the proof of the later column nor the declaration meant for it applies to it
    const refused = /error: "[^"]*column1[^"]*ambiguous[^"]*"/
    expect(entryOf(plain.text, 's78_collide', 'column1')).toMatch(refused)
    expect(entryOf(accepted.text, 's78_collide', 'column1')).toMatch(refused)
    // the call that selects the columns presents the later one, as it did
    expect(rowOf(accepted.text, 's78_collide')).toBe('column1: string')
  })

  it('claims no proof of either column in a call, `Returns` or the rows of a set', () => {
    expect(rowOf(plain.text, 's78_collide')).toBe('column1: string | null')
    expect(rowOf(plain.text, 's78_collide_single')).toBe('column1: string | null')
    expect(rowOf(plain.text, 's78_collide_late_null')).toBe('column1: string | null')
    expect(returnsOf(plain.text, 's78_collide')).toBe('{ column1: string | null }[]')
    expect(returnsOf(plain.text, 's78_collide_single')).toBe('{ column1: string | null }')
  })

  it('keeps the proof of a column that has no other of its name', () => {
    expect(rowOf(plain.text, 's78_named')).toBe('a: number | null; b: string')
    expect(returnsOf(plain.text, 's78_named')).toBe('{ a: number | null; b: string }[]')
    expect(rowOf(plain.text, 's78_unnamed_second')).toBe('a: number | null; column2: string')
    expect(returnsOf(plain.text, 's78_unnamed_second')).toBe(
      '{ a: number | null; column2: string }[]'
    )
  })

  it('takes a declaration of the name both have for the column the response presents, and prints it non-null', () => {
    expect(accepted.diagnostics).toEqual([])
    expect(rowOf(accepted.text, 's78_collide')).toBe('column1: string')
    expect(returnsOf(accepted.text, 's78_collide')).toBe('{ column1: string }[]')
    // the controls, which a declaration of another function does not change
    expect(rowOf(accepted.text, 's78_collide_single')).toBe('column1: string | null')
    expect(rowOf(accepted.text, 's78_named')).toBe('a: number | null; b: string')
  })

  it('refuses it when the presented column is the one the query makes NULL', () => {
    expect(messages(refused, DiagnosticCode.OverridesConflict)).toEqual([
      expect.stringMatching(
        /^'public\.s78_collide_late_null\(\)': 'returns\.fields\.column1': nullable: false contradicts the function's query, which makes 'column1' NULL/
      ),
    ])
    expect(rowOf(refused.text, 's78_collide_late_null')).toBe('column1: string | null')
  })
})

describe('the rows of a relation the planner cannot expand', () => {
  it('has the rows of a table the API exposes expanded, and the other not', async () => {
    expect((await values('s78_private_rows')).length).toBeGreaterThan(0)
    expect(rowOf(plain.text, 's78_exposed_rows')).toBe('id: number; slug: string')
    expect(returnsOf(plain.text, 's78_exposed_rows')).toBe('{ id: number; slug: string }[]')
  })

  it('is opaque to `Returns` as the planner finds it, whatever the body reads', () => {
    expect(returnsOf(plain.text, 's78_private_rows')).toBe('Record<string, unknown>[]')
    expect(plain.text).toContain(
      'unresolved select item `*`: the columns of view_origin_private.projects are unknown'
    )
  })

  it('refuses a declaration of a column of it, and takes the control', () => {
    expect(messages(refused, DiagnosticCode.OverridesResultForm)).toEqual([
      "'public.s78_private_rows()': the columns of 'view_origin_private.projects' are not known, so none can be declared",
      "'public.s80_partition_rows()': the columns of 'public.inh_part_projects_low' are not known, so none can be declared",
    ])
  })

  it('has the rows of a partition no more known than the private ones, whose parent the planner expands', async () => {
    // PostgREST leaves the partitions out of its table query: the function returns rows the planner has no columns for
    expect(await values('s80_partition_rows')).toEqual([[1, 1, 'n']])
    expect(await values('s80_partitioned_rows')).toEqual([[1, 1, 'n']])
    expect(returnsOf(plain.text, 's80_partition_rows')).toBe('Record<string, unknown>[]')
    expect(plain.text).toContain(
      'unresolved select item `*`: the columns of public.inh_part_projects_low are unknown'
    )
    expect(rowOf(plain.text, 's80_partitioned_rows')).toBe(
      'id: number; org_id: number; name: string'
    )
    expect(rowOf(accepted.text, 's80_partitioned_rows')).toBe(
      'id: number; org_id: number; name: string'
    )
  })

  it('is no computed relationship: the planner finds none to a relation it does not expose', () => {
    expect(plain.text).toContain(
      "PGRST200: Could not find a relationship between 'vo_orgs' and 's78_org_private_projects'"
    )
  })

  it('has no diagnostic but the three refusals', () => {
    expect(refused.diagnostics).toHaveLength(3)
  })
})

describe('the overload a call chose', () => {
  it('is found by the name and the type of every argument, never by a name alone', () => {
    const routines = buildRoutineDescriptors(acquired.supplementary)
    const call = (type: string) => ({
      rpc: { function: { schema: 'public', name: 's74_owner_items' } },
      routine: { params: [{ name: 'o', type }] },
    })
    expect(routineOfCall(routines, call('public.s74_owner'))?.signature.name).toBe(
      's74_owner_items'
    )
    // the sole argument has the name, and another type: the planner called some other function
    expect(routineOfCall(routines, call('pg_catalog.text'))).toBeUndefined()
  })
})
