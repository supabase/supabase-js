import { FAILING_COVERAGE, ModuleGraph, scanFiles } from '../src'
import { operands, scan, selects } from './helpers'

// Round 64 (the readers). Every reader of the scope4 contract projects the one discovery result: the selection, the
// schema, the structured `or` and `match` containers, the strict column lookups and the embedded order tables.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result, fileName = 'a.ts'): number[] =>
  r.coverage
    .filter((c) => c.kind === 'escaped-builder' && c.location.fileName === fileName)
    .map((c) => c.location.line)
    .sort((a, b) => a - b)

const program = (...lines: string[]): string => lines.join('\n')

/** `app` is the file the scan walks and `libs` the modules it imports, which no walk covers. */
function across(app: string[], libs: Record<string, string>): Result {
  const main = { fileName: 'app.ts', sourceText: program(...app) }
  const modules = new ModuleGraph()
  modules.add(main.fileName, main.sourceText)
  for (const [fileName, sourceText] of Object.entries(libs)) modules.add(fileName, sourceText)
  return scanFiles([main], { modules })
}

describe('F8: an incomplete namespace key survives the projection of the export it selects', () => {
  it('warns at the key of a conditional export (the witness)', () => {
    const r = across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        "export async function load(key: keyof typeof columns = 'compact') {",
        '  const projection = columns[key]',
        "  return await supabase.from('users').select(projection)",
        '}',
      ],
      {
        'columns.ts': program(
          'declare const flag: boolean',
          "export const compact = flag ? 'username' : 'status'"
        ),
      }
    )
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|users|status', 'r|*|users|username'])
    expect(escaped(r, 'app.ts')).toEqual([4])
  })

  it('warns at the key below a further static member (the witness)', () => {
    const r = across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        "export async function load(key: keyof typeof columns = 'compact') {",
        '  const projection = columns[key].projection',
        "  return await supabase.from('users').select(projection)",
        '}',
      ],
      {
        'columns.ts': program(
          'declare const flag: boolean',
          "export const compact = { projection: flag ? 'username' : 'status' }"
        ),
      }
    )
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|users|status', 'r|*|users|username'])
    // the key warns where it is written; the object of the module no walk covers warns at the select, a cause of its own
    expect(escaped(r, 'app.ts')).toEqual([4, 5])
  })
})

describe('trap 4: an incomplete key and an unresolved export are different causes', () => {
  it('warns at the key and keeps the failure of the export that does not resolve', () => {
    const r = across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        'declare const dyn: string',
        "export async function load(flag: boolean, key: keyof typeof columns = 'compact') {",
        '  const projection = flag ? columns[key] : dyn',
        "  return await supabase.from('users').select(projection)",
        '}',
      ],
      { 'columns.ts': "export const compact = 'username'" }
    )
    expect(failing(r)).toEqual([['unresolved-select', 6]])
    expect(selects(r)).toEqual(['r|*|users|username'])
    expect(escaped(r, 'app.ts')).toEqual([5])
  })

  it('warns at the key alone where the key is the only cause (control)', () => {
    const r = across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        "export async function load(key: keyof typeof columns = 'compact') {",
        '  const projection = columns[key]',
        "  return await supabase.from('users').select(projection)",
        '}',
      ],
      { 'columns.ts': "export const compact = 'username'" }
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'app.ts')).toEqual([4])
  })

  it('keeps the failure of an export that does not resolve through a complete key (control)', () => {
    const r = across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        "await supabase.from('users').select(columns.wide)",
      ],
      { 'columns.ts': program('declare const dyn: string', 'export const wide = dyn') }
    )
    expect(failing(r)).toEqual([['unresolved-select', 3]])
    expect(escaped(r, 'app.ts')).toEqual([])
  })
})

describe('trap 2: GET keeps its planned, proven and visible unproven facts', () => {
  it('reads a tuple-derived GET flag as true before a HEAD select', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'const [read] = [true] as const',
        'const q = supabase',
        "  .rpc('function_returning_row', {}, { get: read })",
        "  .select('*', { head: true })",
        'q.csv()',
        'await q'
      )
    )
    expect(failing(r)).toEqual([])
  })
})

describe('F10: a partial structured column keeps its candidate and warns at the column', () => {
  it('plans the defaulted column of an or condition and warns there (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "type Field = 'username'",
        "export async function load(column: Field = 'username') {",
        "  return await supabase.from('users').select('*').or([",
        "    { column, operator: 'eq', value: 'alice' },",
        '  ])',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(operands(r)).toEqual(['r|*|users|*|username'])
    expect(escaped(r)).toEqual([5])
  })
})

describe('F11: every strict column lookup is graded against its changed source', () => {
  it('warns at a changed neq column the star select embeds nothing for (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const filter = { column: 'username' }",
        "filter.column = 'data->>theme'",
        "if (filter.column === 'data->>theme') {",
        "  await supabase.from('users').select('*')",
        "    .neq(filter.column, 'dark')",
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([6])
  })

  it('warns at a changed column of a structured or condition', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const filter = { column: 'username' }",
        "filter.column = 'data->>theme'",
        "await supabase.from('users').select('*').or([",
        "  { column: filter.column, operator: 'eq', value: 'dark' },",
        '])'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5])
  })

  it('stays quiet on an unchanged neq column (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const filter = { column: 'username' }",
        "await supabase.from('users').select('*').neq(filter.column, 'dark')"
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })
})

describe('F12: structured readers distribute over their containers', () => {
  it('plans the column of a tree read out of a tuple (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'const [tree] = [[',
        "  { column: 'data->>theme', operator: 'eq', value: 'dark' },",
        ']] as const',
        "await supabase.from('users').select('*').or(tree)"
      )
    )
    expect(failing(r)).toEqual([])
    expect(operands(r)).toEqual(['r|*|users|*|data->>theme'])
    expect(escaped(r)).toEqual([])
  })

  it('plans the key of a match object read out of a tuple (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const [filters] = [{ 'data->>theme': 'dark' }] as const",
        "await supabase.from('users').select('*').match(filters)"
      )
    )
    expect(failing(r)).toEqual([])
    expect(operands(r)).toEqual(['r|*|users|*|data->>theme'])
  })

  it('plans every group of a tree whose nested group is chosen', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const c: boolean',
        "const one = { column: 'username', operator: 'eq', value: 'a' } as const",
        "const two = { column: 'status', operator: 'eq', value: 'b' } as const",
        "await supabase.from('users').select('*').or([{ and: [c ? one : two] }])"
      )
    )
    expect(failing(r)).toEqual([])
    expect(operands(r)).toEqual(['r|*|users|*|status', 'r|*|users|*|username'])
  })

  it('skips a tree with no local evidence (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const tree: any[]',
        "await supabase.from('users').select('*').or(tree)"
      )
    )
    expect(failing(r)).toEqual([])
    expect(operands(r)).toEqual([])
  })
})

describe('F13: an order is planned on every embed its table may name', () => {
  it('plans the column on each recovered table (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "for (const table of ['messages', 'messages.channels'] as const) {",
        "  if (table !== 'messages') continue",
        "  await supabase.from('users')",
        "    .select('username, messages(id, message, channels(id))')",
        "    .order('message', { referencedTable: table })",
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(operands(r)).toEqual([
      'r|*|users|username, messages(id, message, channels(id))|messages#message',
      'r|*|users|username, messages(id, message, channels(id))|messages.channels#message',
      'r|*|users|username, messages(id, message, channels(id))|@messages',
      'r|*|users|username, messages(id, message, channels(id))|@messages.channels',
    ])
  })
})
