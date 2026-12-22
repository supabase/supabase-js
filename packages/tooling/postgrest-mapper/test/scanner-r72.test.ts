import { FAILING_COVERAGE, ModuleGraph, scanFiles } from '../src'
import { operands, scan, selects } from './helpers'

// Round 72, the close-out slice. Conformance round 71 F2, F5, F6, F7 and F9, each reproduced from its witness: every class
// is exercised by the matrices (`scanner-r68e-matrix.test.ts`, `scanner-r68r-matrix.test.ts`); these are the witnesses as
// written.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result, fileName = 'a.ts'): number[] =>
  r.coverage
    .filter((c) => c.kind === 'escaped-builder' && c.location.fileName === fileName)
    .map((c) => c.location.line)
    .sort((a, b) => a - b)

const program = (...lines: string[]): string => lines.join('\n')

function across(app: string[], libs: Record<string, string>): Result {
  const main = { fileName: 'app.ts', sourceText: program(...app) }
  const modules = new ModuleGraph()
  modules.add(main.fileName, main.sourceText)
  for (const [fileName, sourceText] of Object.entries(libs)) modules.add(fileName, sourceText)
  return scanFiles([main], { modules })
}

describe('F2: a complete computed write a spread copies is no missing value', () => {
  it('plans the operand the computed key writes (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const k = 'column'",
        "const source = { [k]: 'username' } as const",
        'const config = { ...source }',
        "await supabase.from('users').select('*').eq(config.column, 'alice')"
      )
    )
    expect(failing(r)).toEqual([])
    expect(operands(r)).toEqual(['r|*|users|*|username'])
  })
})

describe('F5: a held primary table that may be unset keeps the root order', () => {
  it('plans the root and the embedded order (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const cfg: { ref: 'channels' | undefined } = { ref: 'channels' }",
        'cfg.ref = undefined',
        "await supabase.from('messages')",
        "  .select('id, channels(id)')",
        "  .order('channels(id)', { referencedTable: cfg.ref })"
      )
    )
    const select = 'r|*|messages|id, channels(id)'
    expect(operands(r)).toEqual(
      expect.arrayContaining([`${select}|channels(id)`, `${select}|channels#channels(id)`])
    )
    expect(escaped(r)).not.toEqual([])
  })
})

describe('F6: a consumed alias of a held namespace member warns at the key', () => {
  const DB = {
    'db.ts': program(
      'declare const supabase: any',
      "export const label = 'users'",
      "export const first = supabase.from('users')",
      "export const q = supabase.from('users').select('id')"
    ),
  }
  const load = (use: string) =>
    across(
      [
        "import * as db from './db'",
        "const cfg: { key: keyof typeof db } = { key: 'label' }",
        "cfg.key = 'q'",
        'const selected = db[cfg.key]',
        use,
      ],
      DB
    )

  it('warns at the held key of an awaited alias (the witness)', () => {
    const r = load('await selected')
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'app.ts')).toEqual([4])
  })

  it('warns at the held key of an alias that is a receiver', () => {
    expect(escaped(load('await selected.select()'), 'app.ts')).toEqual([4])
  })

  it('stays quiet on an alias read as a value (control)', () => {
    expect(escaped(load('console.log(selected)'), 'app.ts')).toEqual([])
  })
})

describe('F7: held tree evidence survives a locating sibling and a local spread', () => {
  const GROUP = [
    'declare const supabase: any',
    'declare const flag: boolean',
    'const group: {',
    "  column: 'data->>theme'",
    "  operator: 'eq'",
    '  value: string',
    '}[] = []',
    'group.push({',
    "  column: 'data->>theme',",
    "  operator: 'eq',",
    "  value: 'dark',",
    '})',
    "const visible = [{ column: 'username', operator: 'eq', value: 'alice' }] as const",
  ]

  it('warns at a conditional group whose held alternative locates none (the witness)', () => {
    const r = scan(
      program(
        ...GROUP,
        "await supabase.from('users').select('*').or([",
        '  { and: flag ? group : visible },',
        '])'
      )
    )
    expect(operands(r)).toEqual(['r|*|users|*|username'])
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([15])
  })

  it('stays quiet where the alternatives hold nothing (control)', () => {
    const r = scan(
      program(
        ...GROUP,
        "const other = [{ column: 'id', operator: 'eq', value: '1' }] as const",
        "await supabase.from('users').select('*').or([",
        '  { and: flag ? other : visible },',
        '])'
      )
    )
    expect(operands(r)).toEqual(['r|*|users|*|id', 'r|*|users|*|username'])
    expect(escaped(r)).toEqual([])
  })

  it('warns at a held tree a spread initializes (the witness, spread destination)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const visible = [{ column: 'username', operator: 'eq', value: 'alice' }] as const",
        'const tree: { column: string; operator: string; value: string }[] = [...visible]',
        "tree.push({ column: 'data->>theme', operator: 'eq', value: 'dark' })",
        "await supabase.from('users').select('*').or(tree)"
      )
    )
    expect(operands(r)).toEqual(['r|*|users|*|username'])
    expect(failing(r)).toEqual([])
    expect(escaped(r)).not.toEqual([])
  })
})

describe('F9: a missing export a key genuinely selects stays a failure beside a retained name', () => {
  const COLUMNS = { 'columns.ts': "export const compact = 'username'" }

  it('keeps the failure of the selected missing export (the witness)', () => {
    const r = across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        'declare const flag: boolean',
        "const src = { p: flag ? 'compact' : 'full' }",
        "const s = { p: 'old', ...src }",
        "await supabase.from('users').select(columns[s.p])",
      ],
      COLUMNS
    )
    expect(failing(r)).toEqual([['unresolved-select', 6]])
  })

  it('keeps the failure through a computed write (the computed form, held on base)', () => {
    const r = across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        'declare const flag: boolean',
        "const k = 'p'",
        "const src = { [k]: flag ? 'compact' : 'full' }",
        "const s = { p: 'old', ...src }",
        "await supabase.from('users').select(columns[s.p])",
      ],
      COLUMNS
    )
    expect(failing(r)).toEqual([['unresolved-select', 7]])
  })

  it('warns at a name a complete computed write overwrites (the witness, opposite error)', () => {
    const r = across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        "const k = 'p'",
        "const s = { p: 'full', [k]: 'compact' }",
        "await supabase.from('users').select(columns[s.p])",
      ],
      COLUMNS
    )
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|users|username'])
    expect(escaped(r, 'app.ts')).toEqual([5])
  })
})
