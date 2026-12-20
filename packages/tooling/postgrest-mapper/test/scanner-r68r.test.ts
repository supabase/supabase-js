import { FAILING_COVERAGE, ModuleGraph, scanFiles, type ScanOptions } from '../src'
import { operands, scan, selects } from './helpers'

// Round 68, the readers slice. Astra conformance round 67 F9-F15, each reproduced from its witness: a reader projects
// the one discovery it holds (its gaps, what holds it), and every class is exercised by the reader matrix
// (`scanner-r68r-matrix.test.ts`); these are the witnesses as written.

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

describe('F9: a held select beside an independent cause keeps the failure', () => {
  it('warns at the held source and reports the unresolved alternative (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const flag: boolean',
        'declare function pick(): string',
        "const held = { col: 'username' as const }",
        'console.log(held)',
        "await supabase.from('users').select(flag ? held.col : pick())"
      )
    )
    expect(failing(r)).toEqual([['unresolved-select', 6]])
    expect(escaped(r)).toEqual([6])
  })
})

describe('F10: a held schema name keeps the exposed fallback', () => {
  it('plans every exposed schema beside the initializer (the witness)', () => {
    const r = across(
      ["import { users } from './db'", "await users.select('handle:username')"],
      {
        'db.ts': program(
          'declare const supabase: any',
          "const cfg: { s: 'public' | 'personal' } = { s: 'public' }",
          "cfg.s = 'personal'",
          "export const users = supabase.schema(cfg.s).from('users')"
        ),
      },
      { exposedSchemas: ['public', 'personal'] }
    )
    expect(selects(r)).toEqual(['r|personal,public|users|handle:username'])
  })
})

describe('F11: a held or lost namespace key warns whatever export survives', () => {
  const DB = {
    'db.ts': program(
      'declare const supabase: any',
      "export const label = 'users'",
      "export const first = supabase.from('users')",
      "export const q = supabase.from('users').select('id')"
    ),
  }

  it('warns at a held key whose initializer names no builder (the witness)', () => {
    const r = across(
      [
        "import * as db from './db'",
        "const cfg: { key: keyof typeof db } = { key: 'label' }",
        "cfg.key = 'first'",
        "const q = db[cfg.key].select('*')",
        'q.csv()',
        'await q',
      ],
      DB
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'app.ts')).toEqual([4])
  })

  it('warns at a lost key of a bare namespace use (the witness)', () => {
    const r = across(
      ["import * as db from './db'", 'let key: keyof typeof db', "key = 'q'", 'await db[key]'],
      DB
    )
    expect(escaped(r, 'app.ts')).toEqual([4])
  })
})

describe('F12: an unresolved referencedTable reads the foreignTable fallback', () => {
  it('plans the fallback table (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "function load(ref?: 'messages') {",
        '  return supabase',
        "    .from('users')",
        "    .select('username, messages(id)')",
        "    .order('message', { referencedTable: ref, foreignTable: 'messages' })",
        '}',
        'export { load }'
      )
    )
    expect(operands(r)).toEqual(
      expect.arrayContaining([
        'r|*|users|username, messages(id)|@messages',
        'r|*|users|username, messages(id)|messages#message',
      ])
    )
  })
})

describe('F13: an element written after a spread in a tree is read', () => {
  it('plans the column of the condition after the spread (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const base = [{ column: 'username', operator: 'eq', value: 'alice' }] as const",
        "await supabase.from('users').select('*').or([",
        '  ...base,',
        "  { column: 'data->>theme', operator: 'eq', value: 'dark' },",
        '])'
      )
    )
    expect(operands(r)).toContain('r|*|users|*|data->>theme')
    expect(failing(r)).toEqual([])
  })
})

describe('F14: a held tree with no column located warns at its use', () => {
  const TREE = [
    "const tree: { column: 'data->>theme'; operator: 'eq'; value: string }[] = []",
    "tree.push({ column: 'data->>theme', operator: 'eq', value: 'dark' })",
  ]

  it('warns at the tree (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        ...TREE,
        "await supabase.from('users').select('*').or(tree)"
      )
    )
    expect(escaped(r)).toEqual([4])
  })

  it('stays quiet on a declared tree (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "declare const tree: { column: 'id'; operator: 'eq'; value: number }[]",
        "await supabase.from('users').select('*').or(tree)"
      )
    )
    expect(escaped(r)).toEqual([])
  })
})

describe('F15: a column a spread supplies warns where its value is written', () => {
  it('warns at the column of the spread object (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const source = { column: 'username' as const }",
        'console.log(source)',
        "await supabase.from('users').select('*').or([",
        "  { ...source, operator: 'eq', value: 'alice' },",
        '])'
      )
    )
    expect(escaped(r)).toEqual([2])
  })
})
