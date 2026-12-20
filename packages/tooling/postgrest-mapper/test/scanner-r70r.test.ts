import { FAILING_COVERAGE, ModuleGraph, scanFiles } from '../src'
import { operands, scan, selects } from './helpers'

// Round 70, the readers slice. Conformance round 69 F3, F5, F6, F7, F9 and F12, each reproduced from its witness: every class
// is exercised by the reader matrix (`scanner-r68r-matrix.test.ts`); these are the witnesses as written.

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

describe('F3: an empty match alternative sends nothing', () => {
  it('grades the discarded match of an rpc root as partial (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const flag: boolean',
        "const q = supabase.rpc('s106_pick')",
        "q.match(flag ? { username: 'alice' } : {})",
        'await q'
      )
    )
    const widening = r.coverage.filter((c) => c.kind === 'discarded-widening')
    expect(widening.map((c) => [c.location.line, c.partial === true])).toEqual([[4, true]])
  })

  it('keeps the finding where every alternative sends a key (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const flag: boolean',
        "const q = supabase.rpc('s106_pick')",
        "q.match(flag ? { username: 'alice' } : { id: 1 })",
        'await q'
      )
    )
    const widening = r.coverage.filter((c) => c.kind === 'discarded-widening')
    expect(widening.map((c) => [c.location.line, c.partial === true])).toEqual([[4, false]])
  })
})

describe('F5: a withheld primary table reads the foreignTable fallback', () => {
  it('plans the fallback table and column (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "let ref: 'messages.channels' | undefined = 'messages.channels'",
        'ref = undefined',
        'await supabase',
        "  .from('users')",
        "  .select('username, messages(id, channels(id))')",
        "  .order('message', {",
        '    referencedTable: ref,',
        "    foreignTable: 'messages',",
        '  })'
      )
    )
    const select = 'r|*|users|username, messages(id, channels(id))'
    expect(operands(r)).toEqual(
      expect.arrayContaining([
        `${select}|@messages.channels`,
        `${select}|messages.channels#message`,
        `${select}|@messages`,
        `${select}|messages#message`,
      ])
    )
  })

  it('plans the fallback of a held primary table (the witness, held)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare function touch(x: unknown): void',
        "const cfg: { ref?: 'messages.channels' } = { ref: 'messages.channels' }",
        'touch(cfg)',
        'await supabase',
        "  .from('users')",
        "  .select('username, messages(id, channels(id))')",
        "  .order('message', { referencedTable: cfg.ref, foreignTable: 'messages' })"
      )
    )
    const select = 'r|*|users|username, messages(id, channels(id))'
    expect(operands(r)).toEqual(
      expect.arrayContaining([`${select}|@messages`, `${select}|messages#message`])
    )
    expect(escaped(r)).not.toEqual([])
  })
})

describe('F6: a bare held namespace consumption warns at the key', () => {
  const DB = {
    'db.ts': program(
      'declare const supabase: any',
      "export const label = 'users'",
      "export const first = supabase.from('users')",
      "export const q = supabase.from('users').select('id')"
    ),
  }

  it('warns at the held key of a bare use (the witness)', () => {
    const r = across(
      [
        "import * as db from './db'",
        "const cfg: { key: keyof typeof db } = { key: 'label' }",
        "cfg.key = 'q'",
        'await db[cfg.key]',
      ],
      DB
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'app.ts')).toEqual([4])
  })

  it('warns at the held key of a then (the witness, a result method)', () => {
    const r = across(
      [
        "import * as db from './db'",
        "const cfg: { key: keyof typeof db } = { key: 'label' }",
        "cfg.key = 'q'",
        'db[cfg.key].then(console.log)',
      ],
      DB
    )
    expect(escaped(r, 'app.ts')).toEqual([4])
  })

  it('stays quiet on a held key read as a value (control)', () => {
    const r = across(
      [
        "import * as db from './db'",
        "const cfg: { key: keyof typeof db } = { key: 'label' }",
        "cfg.key = 'q'",
        'console.log(db[cfg.key])',
      ],
      DB
    )
    expect(escaped(r, 'app.ts')).toEqual([])
  })
})

describe('F7: a held subtree with no located column warns beside a located sibling', () => {
  it('warns at the held group (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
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
        "await supabase.from('users').select('*').or([",
        "  { column: 'username', operator: 'eq', value: 'alice' },",
        '  { and: group },',
        '])'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([14])
  })

  it('plans the column of a locally written tree spread (the witness, spread)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const extra = [{ column: 'data->>theme', operator: 'eq', value: 'dark' }] as const",
        "await supabase.from('users').select('*').or([",
        "  { column: 'username', operator: 'eq', value: 'alice' },",
        '  ...extra,',
        '])'
      )
    )
    expect(operands(r)).toEqual(
      expect.arrayContaining(['r|*|users|*|username', 'r|*|users|*|data->>theme'])
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })
})

describe('F12: a changed order column and unstable table options both warn', () => {
  it('warns at both causes and keeps the earlier failure (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare function touch(x: unknown): void',
        'declare function pick(): string',
        'declare const flag: boolean',
        "const cfg = { col: 'id' as const }",
        'touch(cfg)',
        "const opts = { referencedTable: 'messages' as const }",
        'touch(opts)',
        "const q = supabase.from('users')",
        "  .select(flag ? 'username, messages(id)' : pick())",
        '  .order(cfg.col,',
        '    opts)',
        'q.csv()',
        'await q'
      )
    )
    // the earlier independent failure stands; each cause warns where it is written
    expect(failing(r)).toEqual([['unresolved-select', 10]])
    const warned = r.coverage.filter((c) => c.kind === 'escaped-builder')
    expect(warned.map((c) => c.location.line).sort((a, b) => a - b)).toEqual([11, 12])
    // the discarded change after the warnings is no finding
    expect(r.coverage.filter((c) => c.kind === 'discarded-widening')).toEqual([])
  })
})

describe('F9: a namespace key kept before a spread that writes it names no export', () => {
  const load = (key: string) =>
    across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        "const src = { p: 'compact' as const }",
        `const s = { p: ${key}, ...src }`,
        "await supabase.from('users').select(columns[s.p])",
      ],
      { 'columns.ts': "export const compact = 'username'" }
    )

  it('warns at the key and plans the export the spread writes (the witness)', () => {
    const r = load("'full'")
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|users|username'])
    expect(escaped(r, 'app.ts')).toEqual([5])
  })

  it('keeps the failure where the key selects the missing export itself (control)', () => {
    const r = across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        'declare const flag: boolean',
        "const s = { p: flag ? 'compact' : 'full' }",
        "await supabase.from('users').select(columns[s.p])",
      ],
      { 'columns.ts': "export const compact = 'username'" }
    )
    expect(failing(r)).toEqual([['unresolved-select', 5]])
  })
})
