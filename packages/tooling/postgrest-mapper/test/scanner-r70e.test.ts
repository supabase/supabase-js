import { FAILING_COVERAGE, ModuleGraph, scanFiles } from '../src'
import { operands, scan } from './helpers'

// Round 70, the engine slice. review round 69 findings F1, F2, F4 and F8, each reproduced from its witness: a projected
// default keeps the evidence of the absence it replaces, a spread that alone writes a property fails no operand, a
// partial computed index keeps the elements it recovers, and a template keeps collecting causes past a substitution
// that names nothing. The classes are in the engine matrix (`scanner-r68e-matrix.test.ts`).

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

describe('F1: a projected default keeps the evidence of the absence it replaces', () => {
  it('warns at a member of a default a held object chose by its absence (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'const patch: { options?: { extra: object } } = {}',
        'patch.options = {',
        '  extra: { toJSON() { return undefined } },',
        '}',
        'const { options = { extra: {} } } = patch',
        "await supabase.rpc('s119_wide', {",
        '  a: 1,',
        '  extra: options.extra,',
        '}).throwOnError()'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([9])
  })

  it('stays quiet on a member of a default out of an object nothing else reads (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'const patch: { options?: { extra: object } } = {}',
        'const { options = { extra: {} } } = patch',
        "await supabase.rpc('s119_wide', { a: 1, extra: options.extra }).throwOnError()"
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })
})

describe('F2: a spread that alone writes a property fails no operand', () => {
  it('plans the column a spread of a binding writes (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const source = { column: 'username' } as const",
        'const config = { ...source }',
        "await supabase.from('users')",
        "  .select('*')",
        "  .eq(config.column, 'alice')"
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
    expect(operands(r)).toEqual(['r|*|users|*|username'])
  })

  it('still fails where the spread is of an unresolved value (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare function pick(): { column: string }',
        'const config = { ...pick() }',
        "await supabase.from('users').select('*').eq(config.column, 'alice')"
      )
    )
    expect(failing(r).map(([kind]) => kind)).toEqual(['unresolved-operand'])
  })
})

describe('F4: a partial computed index keeps the elements it recovers', () => {
  it('plans the element a defaulted index reads out of a written tuple (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "type Slot = '0'",
        "export async function load(slot: Slot = '0') {",
        "  const columns = ['data->>theme'] as const",
        "  await supabase.from('users')",
        "    .select('*')",
        "    .eq(columns[slot], 'dark')",
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([7])
    expect(operands(r)).toEqual(['r|*|users|*|data->>theme'])
  })
})

describe('F8: a template keeps collecting causes past a substitution that names nothing', () => {
  const load = (template: string): Result =>
    across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        'declare function pick(): string',
        'export async function load(key: keyof typeof columns) {',
        "  await supabase.from('users')",
        `    .select(${template})`,
        '}',
      ],
      { 'columns.ts': "export const compact = 'id'\nexport const full = 'id, username'" }
    )

  it('keeps the failure of an unresolved value after a key that names nothing (the witness)', () => {
    const r = load('`${columns[key]},${pick()}`')
    expect(failing(r)).toEqual([['unresolved-select', 6]])
  })

  it('keeps the failure of an unresolved value before a key that names nothing (both orders)', () => {
    const r = load('`${pick()},${columns[key]}`')
    expect(failing(r)).toEqual([['unresolved-select', 6]])
  })

  it('warns, and keeps no failure, at a key that names nothing beside a literal (control)', () => {
    const r = load('`${columns[key]},id`')
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'app.ts')).toEqual([6])
  })
})
