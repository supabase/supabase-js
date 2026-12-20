import { FAILING_COVERAGE, ModuleGraph, scanFiles } from '../src'
import { scan, selects } from './helpers'

// Round 54 (provenance). Resolving more never drops the evidence the unresolved path carried: a value reached through a
// computed key carries the held state of the key that chose it, and what a key may name is read of every export it names.
// - F1: `values[mode.key]` of a held key is as uncertain as it was before the key resolved to one export;
// - F7: a choice of builders that does not join keeps the foreign evidence of its key, and warns at the local use;
// - F8: the exports a finite key names are one set of candidates, and an annotated alias is discovered, not proven;
// - F9: a destructured literal `get` is the candidate of its source;
// - F10: the conditional selection helpers carry the path they walk;
// - F11: a computed key that may name `toJSON` is a hook.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result, fileName = 'app.ts'): number[] =>
  r.coverage
    .filter((c) => c.kind === 'escaped-builder' && c.location.fileName === fileName)
    .map((c) => c.location.line)
    .sort((a, b) => a - b)

const program = (...lines: string[]): string => lines.join('\n')

/**
 * `app` is the file the scan walks and `libs` the modules it imports: read through the module graph, and walked only where
 * `walked` names them (the scan of a module warns in its own walk, where there is one).
 */
function across(app: string[], libs: Record<string, string>, walked: string[] = []): Result {
  const main = { fileName: 'app.ts', sourceText: program(...app) }
  const files = [main]
  const modules = new ModuleGraph()
  modules.add(main.fileName, main.sourceText)
  for (const [fileName, sourceText] of Object.entries(libs)) {
    modules.add(fileName, sourceText)
    if (walked.includes(fileName)) files.push({ fileName, sourceText })
  }
  return scanFiles(files, { modules })
}

describe('F1: a value reached through a held computed key carries the key', () => {
  const VALUES = { 'values.ts': 'export const many = 1\nexport const one = undefined' }
  const MODE = [
    'async function load(single: boolean, flag: boolean) {',
    "  const mode = { key: 'many' }",
    "  if (single) mode.key = 'one'",
    "  if (mode.key !== 'one') return",
  ]
  const rpc = (value: string, setup: string[] = []) =>
    across(
      [
        "import * as values from './values'",
        'declare const supabase: any',
        ...MODE,
        ...setup,
        `  const q = supabase.rpc('s106_pick', { p: ${value} }, { get: true })`,
        '  q.limit(0)',
        '  return await q.throwOnError()',
        '}',
      ],
      VALUES
    )
  // the line of the request, after what the program writes before it
  const at = (setup: string[] = []): number => 3 + MODE.length + setup.length
  // the key `p` is planned as written and may be absent (`maybe`), where it was sent for sure
  const planned = (r: Result): [string[], (string[] | undefined)[]] => [
    selects(r).sort(),
    r.selects.map((s) => (s.target.kind === 'f' ? s.target.maybe : undefined)),
  ]

  it('warns at the argument and plans the key both ways (the witness)', () => {
    const r = rpc('values[mode.key]')
    expect(escaped(r)).toEqual([at()])
    expect(failing(r)).toEqual([])
    expect(planned(r)).toEqual([['f|*|s106_pick(p):GET|*'], [['p']]])
  })

  it.each([
    ['an alias of the member', 'chosen', ['  const chosen = values[mode.key]']],
    ['an arm of a conditional', 'flag ? values[mode.key] : 2', []],
    ['a key that is an alias of the held member', 'values[key]', ['  const key = mode.key']],
  ])('warns for %s', (_what, value, setup) => {
    const r = rpc(value, setup)
    expect(escaped(r)).toEqual([at(setup)])
    expect(failing(r)).toEqual([])
    expect(planned(r)).toEqual([['f|*|s106_pick(p):GET|*'], [['p']]])
  })

  it('warns at the select string a held key names (a value reader of the same member)', () => {
    const r = across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        'async function load(single: boolean) {',
        "  const mode = { key: 'compact' }",
        "  if (single) mode.key = 'full'",
        "  return await supabase.from('users').select(columns[mode.key]).throwOnError()",
        '}',
      ],
      { 'columns.ts': "export const compact = 'username'\nexport const full = 'username,status'" }
    )
    expect(escaped(r)).toEqual([6])
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|users|username'])
  })

  it.each([
    ['a key that is a constant', 'values[key]', ["  const key = 'many'"]],
    [
      'a key of an object nothing else reads',
      'values[only.key]',
      ["  const only = { key: 'many' }"],
    ],
  ])('stays quiet for %s (control)', (_what, value, setup) => {
    const r = rpc(value, setup)
    expect(escaped(r)).toEqual([])
    expect(planned(r)).toEqual([['f|*|s106_pick(p):GET|*'], [undefined]])
  })

  it('stays quiet for a key that is a parameter of literal types (control)', () => {
    const r = across(
      [
        "import * as values from './values'",
        'declare const supabase: any',
        "async function load(key: 'many' | 'one') {",
        "  const q = supabase.rpc('s106_pick', { p: values[key] }, { get: true })",
        '  return await q.throwOnError()',
        '}',
      ],
      VALUES
    )
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toEqual([])
  })
})

describe('F7: a choice of builders that does not join keeps the evidence of its key', () => {
  const BASE = {
    'base.ts': program(
      'declare const supabase: any',
      "export const first = supabase.from('users').select('*')",
      "export const second = supabase.from('users').select('*')"
    ),
  }
  const chosen = (key: string): string =>
    program(
      "import * as db from './base'",
      'declare const flag: boolean',
      `const key = ${key}`,
      'export const q = db[key]'
    )
  const USE = ["import { q } from './chosen'", 'q.csv()', 'await q']

  it('warns at each local use when the module of the key is not walked (the witness)', () => {
    const r = across(USE, { ...BASE, 'chosen.ts': chosen("flag ? 'first' : 'second'") })
    expect(escaped(r)).toEqual([2, 3])
    expect(failing(r)).toEqual([])
  })

  it('warns where a single export is read through the same module (control)', () => {
    const r = across(USE, { ...BASE, 'chosen.ts': chosen("'first'") })
    expect(escaped(r)).toEqual([2, 3])
  })

  it('leaves the warning to the walk of the module that holds the key (control)', () => {
    const r = across(USE, { ...BASE, 'chosen.ts': chosen("flag ? 'first' : 'second'") }, [
      'chosen.ts',
    ])
    expect(escaped(r)).toEqual([])
    expect(escaped(r, 'chosen.ts')).toEqual([4])
  })

  it('warns at the key where it is in the file of the use (control)', () => {
    const r = across(
      [
        "import * as db from './base'",
        'declare const flag: boolean',
        "const key = flag ? 'first' : 'second'",
        'const q = db[key]',
        'q.csv()',
        'await q',
      ],
      BASE
    )
    expect(escaped(r)).toContain(4)
  })
})

describe('F8: the exports a finite key names, and an annotated alias', () => {
  const COLUMNS = {
    'columns.ts': "export const compact = 'username'\nexport const full = 'username,status'",
  }
  const load = (argument: string, setup: string[] = [], libs: Record<string, string> = COLUMNS) =>
    across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        'async function load(key: "compact" | "full", flag: boolean) {',
        ...setup,
        `  return await supabase.from('users').select(${argument}).throwOnError()`,
        '}',
      ],
      libs
    )

  it('plans each export the key names, and warns at the key (the witness)', () => {
    const r = load('columns[key]')
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
    expect(selects(r).sort()).toEqual(['r|*|users|username', 'r|*|users|username,status'])
  })

  it('plans the exports a conditional key names', () => {
    const r = load('columns[pick]', ["  const pick = flag ? 'compact' : 'full'"])
    expect(failing(r)).toEqual([])
    expect(selects(r).sort()).toEqual(['r|*|users|username', 'r|*|users|username,status'])
  })

  it('still fails where an export the key names is no string (control)', () => {
    const r = load('columns[key]', [], {
      'columns.ts': "export const compact = 'username'\nexport const full = String(1)",
    })
    expect(failing(r)).toEqual([['unresolved-select', 4]])
  })

  const alias = (declaration: string, argument = 'columns') =>
    scan(
      program(
        'declare const supabase: any',
        'async function load(compact: boolean) {',
        `  ${declaration}`,
        `  return await supabase.from('users').select(${argument}).throwOnError()`,
        '}'
      )
    )

  it('plans the projection and the star of an annotated conditional alias, and warns (the witness)', () => {
    const r = alias("const columns: 'username' | undefined = compact ? 'username' : undefined")
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'a.ts')).toEqual([4])
    expect(selects(r).sort()).toEqual(['r|*|users|*', 'r|*|users|username'])
  })

  it('plans both strings of an annotated alias of two', () => {
    const r = alias("const columns: 'id' | 'username' = compact ? 'id' : 'username'")
    expect(failing(r)).toEqual([])
    expect(selects(r).sort()).toEqual(['r|*|users|id', 'r|*|users|username'])
  })

  it('plans an annotated string alias as initialized and warns, instead of going quiet', () => {
    const r = alias("const columns: string = 'username'")
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'a.ts')).toEqual([4])
    expect(selects(r)).toEqual(['r|*|users|username'])
  })

  it('stays quiet for an alias that is not annotated (control)', () => {
    const r = alias("const columns = compact ? 'username' : undefined")
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'a.ts')).toEqual([])
    expect(selects(r).sort()).toEqual(['r|*|users|*', 'r|*|users|username'])
  })
})

describe('F9: a destructured literal get is the candidate of its source', () => {
  const call = (read: string, select = "'*', { head: true }", discard = 'q.csv()') =>
    scan(
      program(
        'declare const supabase: any',
        'async function load() {',
        `  ${read}`,
        `  const q = supabase.rpc('function_returning_row', {}, { get: read }).select(${select})`,
        `  ${discard}`,
        '  return await q',
        '}'
      )
    )
  const escapedLines = (r: Result): number[] => escaped(r, 'a.ts')

  it.each([
    'const { read } = { read: true } as const',
    'const { read } = { read: true }',
    'let read = true',
  ])('warns at the options, no finding, for %s (the witness)', (read) => {
    const r = call(read)
    expect(failing(r)).toEqual([])
    expect(escapedLines(r)).toEqual([4])
  })

  it('keeps both methods planned', () => {
    const r = call('const { read } = { read: true } as const', "'*', { head: true }", 'q.limit(1)')
    expect(new Set(selects(r).map((s) => s.split('|')[2]?.replace(/^.*:/, '')))).toEqual(
      new Set(['GET', 'POST'])
    )
  })

  it.each([
    [
      'a destructured name that is no literal',
      'declare const config: { read: boolean }\n  const { read } = config',
      6,
    ],
    ['a destructured false', 'const { read } = { read: false } as const', 5],
  ])('keeps the finding of %s (control)', (_what, read, line) => {
    const r = call(read)
    expect(failing(r)).toEqual([['discarded-widening', line]])
    expect(escapedLines(r)).toEqual([])
  })
})

describe('F10: the conditional selection helpers carry the path they walk', () => {
  const select = (...lines: string[]) =>
    scan(program('declare const supabase: any', 'declare const flag: boolean', ...lines))

  it('ends at a conditional that names itself in an alternative', () => {
    const r = select(
      "const columns = true ? 'username' : columns",
      "await supabase.from('users').select(columns)"
    )
    expect(failing(r)).toEqual([['unresolved-select', 4]])
  })

  it('ends at a conditional that names itself next to undefined', () => {
    const r = select(
      'const columns = flag ? undefined : columns',
      "await supabase.from('users').select(columns)"
    )
    expect(failing(r)).toEqual([['unresolved-select', 4]])
  })

  it('resolves independent branches that read one alias each', () => {
    const r = select(
      "const base = flag ? 'id' : undefined",
      "await supabase.from('users').select(flag ? base : base)"
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'a.ts')).toEqual([])
    expect(selects(r).sort()).toEqual(['r|*|users|*', 'r|*|users|id'])
  })
})

describe('F8: a namespace member that follows itself through its exports', () => {
  it('ends where two modules read each other through a member', () => {
    const r = across(
      [
        "import * as a from './a'",
        'declare const supabase: any',
        "await supabase.from('users').select(a.x)",
      ],
      {
        'a.ts':
          "import * as b from './b'\ndeclare const flag: boolean\nexport const x = flag ? b.y : 'id'",
        'b.ts':
          "import * as a from './a'\ndeclare const flag: boolean\nexport const y = flag ? a.x : 'name'",
      }
    )
    // no end to read (`x` is `y` or `id`, `y` is `x` or `name`): the select does not resolve, where it overflowed the stack
    expect(failing(r)).toEqual([['unresolved-select', 3]])
  })
})

describe('F11: a computed key that may name toJSON is a serialization hook', () => {
  const FUNCTION = 'polymorphic_function_with_named_and_unnamed_jsonb'
  const rpc = (key: string, extra: string) =>
    scan(
      program(
        'declare const supabase: any',
        `async function run(key: ${key}) {`,
        `  return await supabase.rpc('${FUNCTION}', { n: 1, extra: ${extra} })`,
        '}'
      )
    )

  it.each([
    ['a method', '{ [key]() { return undefined } }'],
    ['a data property', '{ [key]: 1 }'],
  ])('warns at %s whose key may be toJSON (the witness)', (_what, extra) => {
    const r = rpc("'toJSON' | 'label'", extra)
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'a.ts')).toEqual([3])
  })

  it.each([
    ['a key that is no hook', "'label' | 'other'", '{ [key]: 1 }'],
    ['a key that names one other property', "'label'", '{ [key]: 1 }'],
  ])('stays quiet for %s (control)', (_what, key, extra) => {
    expect(escaped(rpc(key, extra), 'a.ts')).toEqual([])
  })

  it('warns at the hook that a single key names, as before (control)', () => {
    expect(escaped(rpc("'toJSON'", '{ [key]() { return undefined } }'), 'a.ts')).toEqual([3])
  })
})
