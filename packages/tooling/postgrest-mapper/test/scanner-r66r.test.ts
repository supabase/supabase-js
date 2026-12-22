import { FAILING_COVERAGE, ModuleGraph, scanFiles, type ScanOptions } from '../src'
import { operands, scan, selects } from './helpers'

// Round 66, the readers slice. review round 65 findings F9-F14, each reproduced from its witness: the scanner's readers
// project the one shared discovery (gap causes, the alternatives a member is read out of) instead of reconstructing it.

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
function across(app: string[], libs: Record<string, string>, options: ScanOptions = {}): Result {
  const main = { fileName: 'app.ts', sourceText: program(...app) }
  const modules = new ModuleGraph()
  modules.add(main.fileName, main.sourceText)
  for (const [fileName, sourceText] of Object.entries(libs)) modules.add(fileName, sourceText)
  return scanFiles([main], { ...options, modules })
}

describe('F9: every cause of an incomplete selection is graded together', () => {
  const COLUMNS = {
    'columns.ts': program("export const compact = 'id'", "export const full = 'id, username'"),
  }

  it('warns at each incomplete namespace key and keeps no failure (the witness)', () => {
    const r = across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        'export async function load(',
        '  flag: boolean,',
        "  a: keyof typeof columns = 'compact',",
        "  b: keyof typeof columns = 'full'",
        ') {',
        "  return await supabase.from('users').select(",
        '    flag',
        '      ? columns[a]',
        '      : columns[b]',
        '  )',
        '}',
      ],
      COLUMNS
    )
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|users|id', 'r|*|users|id, username'])
    expect(escaped(r, 'app.ts')).toEqual([10, 11])
  })

  it('keeps the failure of an export written again beside the key warning (the witness)', () => {
    const r = across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        "export async function load(key: keyof typeof columns = 'full') {",
        "  return await supabase.from('users').select(columns[key])",
        '}',
      ],
      {
        'columns.ts': program(
          "export const compact = 'id'",
          "export let full = 'id, username'",
          "full = 'id'"
        ),
      }
    )
    expect(failing(r)).toEqual([['unresolved-select', 4]])
    expect(selects(r)).toEqual(['r|*|users|id, username'])
    expect(escaped(r, 'app.ts')).toEqual([4])
  })

  it('keeps an independently unresolved alternative beside an annotated alias (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare function pick(): string',
        "const cols: string = 'id'",
        'export async function load(flag: boolean) {',
        "  return await supabase.from('users').select(flag ? cols : pick())",
        '}'
      )
    )
    expect(failing(r)).toEqual([['unresolved-select', 5]])
    expect(selects(r)).toEqual(['r|*|users|id'])
    expect(escaped(r)).toEqual([5])
  })

  it('stays quiet of failures on an incomplete key alone (control)', () => {
    const r = across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        "export async function load(key: keyof typeof columns = 'full') {",
        "  return await supabase.from('users').select(columns[key])",
        '}',
      ],
      COLUMNS
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'app.ts')).toEqual([4])
  })

  it('warns at an annotated alias with no independent cause and keeps no failure (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const cols: string = 'id'",
        "await supabase.from('users').select(cols)"
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
  })
})

describe('F10: a partial schema keeps the exposed schemas beside its candidates', () => {
  const DB = {
    'db.ts': program(
      'declare const supabase: any',
      "let schema: 'public' | 'personal' = 'public'",
      "schema = 'personal'",
      "export const users = supabase.schema(schema).from('users')"
    ),
  }
  const APP = ["import { users } from './db'", "await users.select('handle:username')"]

  it('plans every exposed schema (the witness)', () => {
    const r = across(APP, DB, { exposedSchemas: ['public', 'personal'] })
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|personal,public|users|handle:username'])
  })

  it('plans any exposed schema where none is configured', () => {
    const r = across(APP, DB)
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|users|handle:username'])
  })

  it('keeps a complete schema name as it is (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "await supabase.schema('personal').from('users').select('handle:username')"
      ),
      { exposedSchemas: ['public', 'personal'] }
    )
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|personal|users|handle:username'])
  })
})

describe('F11: a lost namespace key warns whatever export survives', () => {
  const DB = {
    'db.ts': program(
      'declare const supabase: any',
      "export const label = 'users'",
      "export const first = supabase.from('users')"
    ),
  }

  it('warns at a lost key whose surviving export is no builder (the witness)', () => {
    const r = across(
      [
        "import * as db from './db'",
        "let key: keyof typeof db = 'label'",
        "key = 'first'",
        "const q = db[key].select('*')",
        'q.csv()',
        'await q',
      ],
      DB
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'app.ts')).toEqual([4])
  })

  it('stays quiet on a non-builder export read through a key nothing writes again (control)', () => {
    const r = across(
      [
        "import * as db from './db'",
        "let key: keyof typeof db = 'label'",
        'export const n = db[key].length',
      ],
      DB
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'app.ts')).toEqual([])
  })
})

describe('F12: referencedTable falls back to foreignTable per alternative', () => {
  it('plans the foreignTable of the options that name no referencedTable (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'for (const options of [',
        "  { referencedTable: 'messages.channels' },",
        "  { foreignTable: 'messages' },",
        '] as const) {',
        "  if (!('foreignTable' in options)) continue",
        "  await supabase.from('users')",
        "    .select('username, messages(id, message, channels(id))')",
        "    .order('message', options)",
        '}'
      )
    )
    const select = 'r|*|users|username, messages(id, message, channels(id))|'
    expect(failing(r)).toEqual([])
    // the loop element is read twice (held evidence): the table it names may be unset with no fallback, the root
    // (conf71 F5)
    expect(operands(r)).toEqual([
      `${select}messages#message`,
      `${select}messages.channels#message`,
      `${select}message`,
      `${select}@messages`,
      `${select}@messages.channels`,
    ])
  })

  it('keeps a recovered table beside unknown options', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const rest: { referencedTable?: string }',
        "supabase.from('t').select('a, e(id)').order('z', { referencedTable: 'e', ...rest })"
      )
    )
    expect(operands(r)).toEqual(['r|*|t|a, e(id)|e#z', 'r|*|t|a, e(id)|z', 'r|*|t|a, e(id)|@e'])
  })
})

describe('F13: a tree column keeps the evidence of the containers it is read out of', () => {
  it('warns at the column of a held tree (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'const tree: {',
        "  column: 'username' | 'data->>theme'",
        "  operator: 'eq'",
        '  value: string',
        '}[] = [',
        "  { column: 'username', operator: 'eq', value: 'dark' },",
        ']',
        "tree[0]!.column = 'data->>theme'",
        "await supabase.from('users').select('*').or(tree)"
      )
    )
    expect(failing(r)).toEqual([])
    expect(operands(r)).toEqual(['r|*|users|*|username'])
    expect(escaped(r)).toEqual([7])
  })

  it('warns at the tree use where a written tree is lost (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'let tree',
        "tree = [{ column: 'data->>theme', operator: 'eq', value: 'dark' }]",
        "await supabase.from('users').select('*').or(tree)"
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it('warns at the column of a held nested group', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const group = [{ column: 'username', operator: 'eq', value: 'a' }]",
        "group.push({ column: 'data->>theme', operator: 'eq', value: 'b' })",
        "await supabase.from('users').select('*').or([{ and: group }])"
      )
    )
    expect(failing(r)).toEqual([])
    expect(operands(r)).toEqual(['r|*|users|*|username'])
    expect(escaped(r)).toEqual([2])
  })

  it('stays quiet on a tree read once (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const tree = [{ column: 'username', operator: 'eq', value: 'dark' }] as const",
        "await supabase.from('users').select('*').or(tree)"
      )
    )
    expect(failing(r)).toEqual([])
    expect(operands(r)).toEqual(['r|*|users|*|username'])
    expect(escaped(r)).toEqual([])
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
    expect(escaped(r)).toEqual([])
  })
})

describe('F14: a tree column warns where it is written, from the or call', () => {
  it('keeps the earlier unresolved operand and warns at the column (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "type Field = 'username'",
        "export async function load(column: Field = 'username', dynamic: string) {",
        '  const tree = [',
        '    {',
        '      column,',
        "      operator: 'eq', value: 'alice',",
        '    },',
        '  ] as const',
        "  return await supabase.from('users')",
        "    .select('*')",
        "    .neq(dynamic, 'alice')",
        '    .or(tree)',
        '}'
      )
    )
    expect(failing(r)).toEqual([['unresolved-operand', 12]])
    expect(operands(r)).toEqual(['r|*|users|*|username'])
    expect(escaped(r)).toEqual([6])
  })
})
