import { FAILING_COVERAGE, ModuleGraph, scanFiles } from '../src'
import { scan, selects } from './helpers'

// Round 56 (provenance). review round 55 findings, each reproduced from its exact witness:
// - F2: a held computed key withholds proof, never the object it names (the planner reads its keys);
// - F5: an annotation on an alias of a builder of a module no walk covers keeps the warning at the local uses;
// - F6: a namespace key that names a projection and the default selection (`undefined`) is a selection;
// - F7: a literal `get` read out of a tuple is the candidate of its source;
// - F9: the initializer of an annotated key is read for a visible serialization hook;
// - F10: a default export has one identity, so the active guard sees a cycle through it.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result, fileName = 'app.ts'): number[] =>
  r.coverage
    .filter((c) => c.kind === 'escaped-builder' && c.location.fileName === fileName)
    .map((c) => c.location.line)
    .sort((a, b) => a - b)

const program = (...lines: string[]): string => lines.join('\n')

/** `app` is the file the scan walks and `libs` the modules it imports (walked only where `walked` names them). */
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

describe('F2: a held computed key keeps the object it names for planning', () => {
  const FUNCTION = 'polymorphic_function_with_named_and_unnamed_jsonb'
  const VALUES = { 'values.ts': 'export const payload = { n: 1, extra: 2 }' }
  const rpc = (argument: string, setup: string[] = []) =>
    across(
      [
        "import * as values from './values'",
        'declare const supabase: any',
        "const choice = { key: 'payload' } as const",
        'console.log(choice)',
        ...setup,
        `const r = supabase.rpc('${FUNCTION}', ${argument})`,
      ],
      VALUES
    )
  const line = (setup: string[] = []): number => 5 + setup.length

  it('plans the keys of the exported object and warns at the argument (the witness)', () => {
    const r = rpc('values[choice.key]')
    // round 60: an argument recovered through a held key keeps every key set planned (scanner-r60p F3)
    expect(selects(r)).toEqual([`f|*|${FUNCTION}(extra,n):POST|*`, `f|*|${FUNCTION}(?):POST|*`])
    expect(escaped(r)).toEqual([line()])
    expect(failing(r)).toEqual([])
  })

  it('plans the keys through an alias of the member', () => {
    const setup = ['const args = values[choice.key]']
    const r = rpc('args', setup)
    expect(selects(r)).toEqual([`f|*|${FUNCTION}(extra,n):POST|*`, `f|*|${FUNCTION}(?):POST|*`])
    expect(escaped(r)).toEqual([line(setup)])
    expect(failing(r)).toEqual([])
  })

  it('still reads a value of a held key as uncertain (control)', () => {
    // the property is planned as written and may be absent, as `scanner-r54p` F1 requires
    const r = across(
      [
        "import * as values from './values'",
        'declare const supabase: any',
        "const choice = { key: 'many' }",
        "if (Math.random() > 1) choice.key = 'one'",
        "const q = supabase.rpc('s106_pick', { p: values[choice.key] }, { get: true })",
      ],
      { 'values.ts': 'export const many = 1\nexport const one = undefined' }
    )
    expect(r.selects.map((s) => (s.target.kind === 'f' ? s.target.maybe : undefined))).toEqual([
      ['p'],
    ])
    expect(escaped(r)).toEqual([5])
  })
})

describe('F5: an annotation on a foreign alias keeps the warning of the use', () => {
  const BASE = {
    'base.ts': program(
      'declare const supabase: any',
      "export const first = supabase.from('users').select('*')",
      "export const second = supabase.from('users').select('*')"
    ),
  }
  const USE = ["import { q } from './chosen'", 'q.csv()', 'await q']

  it('warns at each local use of an annotated alias of a namespace choice (the witness)', () => {
    const r = across(USE, {
      ...BASE,
      'chosen.ts': program(
        "import * as db from './base'",
        'declare const flag: boolean',
        "const key = flag ? 'first' : 'second'",
        'export const q: typeof db.first = db[key]'
      ),
    })
    expect(escaped(r)).toEqual([2, 3])
    expect(failing(r)).toEqual([])
  })

  it('warns at each local use of an annotated alias of a request of a module no walk covers', () => {
    const r = across(USE, {
      'chosen.ts': program(
        'declare const supabase: any',
        "export const q: object = supabase.from('users').select('*')"
      ),
    })
    expect(escaped(r)).toEqual([2, 3])
    expect(failing(r)).toEqual([])
  })

  it('leaves the warning to the walk of the module that holds the alias (control)', () => {
    const r = across(
      USE,
      {
        'chosen.ts': program(
          'declare const supabase: any',
          "export const q: object = supabase.from('users').select('*')"
        ),
      },
      ['chosen.ts']
    )
    expect(escaped(r)).toEqual([])
    expect(escaped(r, 'chosen.ts')).toEqual([2])
  })

  it('stays quiet for an annotated alias of a value that is no builder (control)', () => {
    const r = across(USE, {
      'chosen.ts': program('declare const supabase: any', 'export const q: object = {}'),
    })
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toEqual([])
  })
})

describe('F6: a namespace choice between a projection and the default selection', () => {
  const COLUMNS = {
    'columns.ts': "export const compact = 'username'\nexport const full = undefined",
  }
  const load = (libs: Record<string, string>) =>
    across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        "async function load(key: 'compact' | 'full') {",
        "  return await supabase.from('users').select(columns[key])",
        '}',
      ],
      libs
    )

  it('plans the projection and the star, and warns at the key (the witness)', () => {
    const r = load(COLUMNS)
    expect(failing(r)).toEqual([])
    expect(selects(r).sort()).toEqual(['r|*|users|*', 'r|*|users|username'])
    expect(escaped(r)).toEqual([4])
  })

  it('plans an export that is an annotated conditional with undefined', () => {
    const r = load({
      'columns.ts': program(
        'declare const flag: boolean',
        "export const compact = 'username'",
        "export const full: 'id' | undefined = flag ? 'id' : undefined"
      ),
    })
    expect(failing(r)).toEqual([])
    expect(selects(r).sort()).toEqual(['r|*|users|*', 'r|*|users|id', 'r|*|users|username'])
  })

  it('still fails where an export the key names is no selection (control)', () => {
    const r = load({
      'columns.ts': "export const compact = 'username'\nexport const full = String(1)",
    })
    expect(failing(r)).toEqual([['unresolved-select', 4]])
  })

  it('still fails where the key names an export the module does not have (control)', () => {
    const r = load({ 'columns.ts': "export const compact = 'username'" })
    expect(failing(r).map(([kind]) => kind)).toEqual(['unresolved-select'])
  })
})

describe('F7: a literal get read out of a tuple is the candidate of its source', () => {
  const call = (read: string) =>
    scan(
      program(
        'declare const supabase: any',
        'async function load() {',
        `  ${read}`,
        "  const q = supabase.rpc('function_returning_row', {}, { get: read }).select('*', { head: true })",
        '  q.csv()',
        '  return await q',
        '}'
      )
    )

  it.each([
    'const [read] = [true] as const',
    'const [, read] = [false, true] as const',
    'const [[read]] = [[true]] as const',
    'const [read] = [true]',
  ])('warns at the options, no finding, for %s (the witness)', (read) => {
    const r = call(read)
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'a.ts')).toEqual([4])
  })

  it.each([
    ['a tuple of false', 'const [read] = [false] as const', 5],
    ['the other element of a tuple', 'const [, read] = [true, false] as const', 5],
    ['a tuple that is a parameter', 'declare const tuple: [boolean]\n  const [read] = tuple', 6],
  ])('keeps the finding of %s (control)', (_what, read, line) => {
    const r = call(read)
    expect(failing(r)).toEqual([['discarded-widening', line]])
    expect(escaped(r, 'a.ts')).toEqual([])
  })

  // round 62 (was a finding): the element a spread shifts is `true` where `rest` is empty, a written value the walk loses
  // (`Walk.lost`), so the options warn and nothing is graded by the method
  it('warns at the options, no finding, for a tuple that spreads before the element', () => {
    const r = call('declare const rest: boolean[]\n  const [read] = [...rest, true]')
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'a.ts')).toEqual([5])
  })
})

describe('F9: the initializer of an annotated key is read for a serialization hook', () => {
  const FUNCTION = 'polymorphic_function_with_named_and_unnamed_jsonb'
  const rpc = (key: string, extra: string) =>
    scan(
      program(
        'declare const supabase: any',
        key,
        `await supabase.rpc('${FUNCTION}', { n: 1, extra: ${extra} })`
      )
    )

  it.each([
    ['a method', "const key: string = 'toJSON'", '{ [key]() { return undefined } }'],
    ['a data property', "const key: string = 'toJSON'", '{ [key]: 1 }'],
    ['a conditional initializer', "const key: string = true ? 'toJSON' : 'a'", '{ [key]: 1 }'],
    ['an alias of the annotated key', "const k: string = 'toJSON'\nconst key = k", '{ [key]: 1 }'],
  ])('warns at %s (the witness)', (_what, key, extra) => {
    const r = rpc(key, extra)
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'a.ts')).toEqual([key.split('\n').length + 2])
  })

  it('stays quiet for an annotated key that is no hook (control)', () => {
    const r = rpc("const key: string = 'label'", '{ [key]: 1 }')
    expect(escaped(r, 'a.ts')).toEqual([])
  })
})

describe('F10: a default export has one identity', () => {
  const DEFAULT = "import other from './%'\nexport default true ? 'username' : other"
  it('ends where two default exports read each other', () => {
    const r = across(
      [
        "import columns from './a'",
        'declare const supabase: any',
        "await supabase.from('users').select(columns)",
      ],
      { 'a.ts': DEFAULT.replace('%', 'b'), 'b.ts': DEFAULT.replace('%', 'a') }
    )
    expect(failing(r)).toEqual([['unresolved-select', 3]])
  })

  it('resolves independent alternatives that read one default export each (control)', () => {
    const r = across(
      [
        "import columns from './a'",
        'declare const supabase: any',
        'declare const flag: boolean',
        "await supabase.from('users').select(flag ? columns : columns)",
      ],
      { 'a.ts': "declare const flag: boolean\nexport default flag ? 'id' : 'username'" }
    )
    expect(failing(r)).toEqual([])
    expect(selects(r).sort()).toEqual(['r|*|users|id', 'r|*|users|username'])
  })
})
