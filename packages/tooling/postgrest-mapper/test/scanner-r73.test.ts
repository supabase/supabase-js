import { FAILING_COVERAGE, ModuleGraph, scanFiles } from '../src'
import { operands, scan, selects } from './helpers'

// Round 73, the follow-up to the round-72 close-out (c1c68a0e). Four findings of its independent review, each reproduced
// from its witness: the classes are exercised by the matrices (`scanner-r68e-matrix.test.ts`,
// `scanner-r68r-matrix.test.ts`); these are the witnesses as written. The matrix row of the first finding (a held array as
// the alternative of a conditional group) is no witness: it lives in the reader matrix alone.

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

describe('F5 (held fallback): a held foreignTable beside an absent referencedTable plans the root', () => {
  const select = 'r|*|messages|id, channels(id)'

  it('plans the root order beside the embedded one (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare function touch(x: unknown): void',
        "const f = { t: 'channels' }",
        'touch(f)',
        "await supabase.from('messages').select('id, channels(id)').order('id', { foreignTable: f.t })"
      )
    )
    expect(operands(r)).toEqual(
      expect.arrayContaining([`${select}|id`, `${select}|channels#id`, `${select}|@channels`])
    )
    expect(escaped(r)).toEqual([5])
  })

  it('plans no root where the primary table is set (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare function touch(x: unknown): void',
        "const f = { t: 'channels' }",
        'touch(f)',
        "await supabase.from('messages').select('id, channels(id)').order('id', { referencedTable: 'channels', foreignTable: f.t })"
      )
    )
    expect(operands(r)).not.toContain(`${select}|id`)
  })

  it('plans no root where the fallback is a plain constant (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const f = { t: 'channels' }",
        "await supabase.from('messages').select('id, channels(id)').order('id', { foreignTable: f.t })"
      )
    )
    expect(operands(r)).not.toContain(`${select}|id`)
    expect(escaped(r)).toEqual([])
  })
})

describe('F9 (spread-copied name): a name kept before a spread of a computed or spread-only object', () => {
  const load = (...source: string[]) =>
    across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        ...source,
        "const s = { p: 'full', ...src }",
        "await supabase.from('users').select(columns[s.p])",
      ],
      { 'columns.ts': "export const compact = 'username'" }
    )

  it('warns at the key and plans the export a computed key writes (the witness)', () => {
    const r = load("const k = 'p'", "const src = { [k]: 'compact' }")
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|users|username'])
    expect(escaped(r, 'app.ts')).toEqual([6])
  })

  it('warns at the key and plans the export a spread-only object writes (the witness)', () => {
    const r = load("const other = { p: 'compact' }", 'const src = { ...other }')
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|users|username'])
    expect(escaped(r, 'app.ts')).toEqual([6])
  })

  it('keeps the failure where the spread selects the missing export itself (control)', () => {
    const r = load("const k = 'p'", "const src = { [k]: 'other' }")
    expect(failing(r)).toEqual([['unresolved-select', 6]])
  })
})

describe('F7 (element): the element of a held container carries its held evidence', () => {
  const visible =
    "const visible = [{ column: 'username', operator: 'eq', value: 'alice' }] as const"
  const column = "{ column: 'data->>theme', operator: 'eq', value: 'dark' }"

  it('warns at a held array element beside a located alternative (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const flag: boolean',
        visible,
        'const group: any[] = []',
        `group.push(${column})`,
        "await supabase.from('users').select('*').or([{ not: flag ? group[0] : visible[0] }])"
      )
    )
    expect(operands(r)).toEqual(['r|*|users|*|username'])
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([6])
  })

  it('warns at a held object element beside a located alternative (the witness, object)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const flag: boolean',
        visible,
        'const held: any = {}',
        `held['not'] = ${column}`,
        "await supabase.from('users').select('*').or([{ not: flag ? held['not'] : visible[0] }])"
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([6])
  })

  it('stays quiet where nothing holds the array (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const flag: boolean',
        visible,
        `const group = [${column}] as const`,
        "await supabase.from('users').select('*').or([{ not: flag ? group[0] : visible[0] }])"
      )
    )
    expect(operands(r).sort()).toEqual(['r|*|users|*|data->>theme', 'r|*|users|*|username'])
    expect(escaped(r)).toEqual([])
  })
})
