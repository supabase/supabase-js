import { FAILING_COVERAGE, ModuleGraph, scanFiles } from '../src'
import { scan, selects } from './helpers'

// Round 58 (provenance). review round 57 findings, each reproduced from its exact witness:
// - F1: a serialization hook named through any variable source (a `let`, a destructured name, a default, a loop
//   variable, an element or a member of those) is the visible evidence of a hook, warned and planned both ways;
// - F4: the object a held key names is the contents of the argument, never the presence of the property that holds it;
// - F5: a finite annotated key of a namespace still names the exports it chooses between;
// - F6: a tuple element followed by a static property is the candidate of its source;
// - F7: the uncertainty of a selection is that of the exports its discovery used;
// - F10: the active path survives the probe of a template substitution.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result, fileName = 'app.ts'): number[] =>
  r.coverage
    .filter((c) => c.kind === 'escaped-builder' && c.location.fileName === fileName)
    .map((c) => c.location.line)
    .sort((a, b) => a - b)

const maybeKeys = (r: Result) =>
  r.selects.map((s) => (s.target.kind === 'f' ? (s.target.maybe ?? []) : undefined))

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

const FUNCTION = 'polymorphic_function_with_named_and_unnamed_jsonb'

describe('F1: a visible serialization hook behind any variable source', () => {
  const HOOK = '{ [key]() { return undefined } }'
  const rpc = (setup: string[], extra = HOOK) =>
    scan(
      program(
        'declare const supabase: any',
        ...setup,
        `await supabase.rpc('${FUNCTION}', { n: 1, extra: ${extra} })`
      )
    )
  // `extra` is the key that the hook may drop: planned with and without it, and warned at the call
  const hooked = (r: Result, line: number) => {
    expect(failing(r)).toEqual([])
    expect(maybeKeys(r)).toEqual([['extra']])
    expect(escaped(r, 'a.ts')).toEqual([line])
  }

  it.each([
    ['a let (the witness)', ["let key = 'toJSON'"]],
    ['a let conditional', ["let key = true ? 'toJSON' : 'a'"]],
    ['an alias of a let', ["let k = 'toJSON'", 'const key = k']],
    ['a destructured name', ["const { key } = { key: 'toJSON' }"]],
    ['a name of a tuple', ["const [key] = ['toJSON'] as const"]],
    ['a name of a tuple of objects', ["const [{ key }] = [{ key: 'toJSON' }] as const"]],
    ['a member of a let object', ["let cfg = { k: 'toJSON' }", 'const key = cfg.k']],
    ['an element of a const tuple', ["const names = ['toJSON'] as const", 'const key = names[0]']],
  ])('warns at a key named through %s', (_what, setup) => {
    hooked(rpc(setup), setup.length + 2)
  })

  it('warns at a key a template of a let builds', () => {
    hooked(rpc(["let part = 'JSON'"], '{ [`to${part}`]() { return undefined } }'), 3)
  })

  it('warns at a key a default parameter names', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "async function f(key = 'toJSON') {",
        `  return await supabase.rpc('${FUNCTION}', { n: 1, extra: ${HOOK} })`,
        '}'
      )
    )
    hooked(r, 3)
  })

  it('warns at a key a loop variable names', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "for (const key of ['toJSON']) {",
        `  await supabase.rpc('${FUNCTION}', { n: 1, extra: ${HOOK} })`,
        '}'
      )
    )
    hooked(r, 3)
  })

  it('warns at a key an imported let names', () => {
    const r = across(
      [
        "import { key } from './key'",
        'declare const supabase: any',
        `await supabase.rpc('${FUNCTION}', { n: 1, extra: ${HOOK} })`,
      ],
      { 'key.ts': "export let key = 'toJSON'" }
    )
    expect(failing(r)).toEqual([])
    expect(maybeKeys(r)).toEqual([['extra']])
    expect(escaped(r)).toEqual([3])
  })

  it.each([
    ['a let', "let key = 'label'"],
    ['a destructured name', "const { key } = { key: 'label' }"],
    ['a tuple', "const [key] = ['label'] as const"],
  ])('stays quiet for %s that names no hook (control)', (_what, key) => {
    const r = rpc([key])
    expect(maybeKeys(r)).toEqual([[]])
    expect(escaped(r, 'a.ts')).toEqual([])
  })

  it('warns at a data property that is a hook all the same', () => {
    hooked(rpc(["let key = 'toJSON'"], '{ [key]: 1 }'), 3)
  })

  // a variable written again is not what it was initialized with: the walk ends there, and a key it cannot resolve may
  // be a hook (the coordinator's correction to the round-58 fix)
  it.each([
    ['a plain assignment', ["let key = 'a'", "key = 'toJSON'"]],
    ['a compound assignment', ["let key = 'to'", "key += 'JSON'"]],
    [
      'an assignment in a function',
      ["let key = 'a'", "function arm() { key = 'toJSON' }", 'arm()'],
    ],
    ['a destructuring assignment', ["let key = 'a'", ";[key] = ['toJSON']"]],
    ['an assignment of a loop head', ["let key = 'a'", "for (key of ['toJSON']) console.log(key)"]],
    ['an assignment behind a cast', ["let key = 'a'", ";(key as string) = 'toJSON'"]],
  ])('warns at a key a let names that is written again by %s', (_what, setup) => {
    hooked(rpc(setup), setup.length + 2)
  })

  it('warns at a key an alias of a let written again names', () => {
    hooked(rpc(["let k = 'a'", "k = 'toJSON'", 'const key = k']), 5)
  })

  it('warns at a key an imported let written again names', () => {
    const r = across(
      [
        "import { key } from './key'",
        'declare const supabase: any',
        `await supabase.rpc('${FUNCTION}', { n: 1, extra: ${HOOK} })`,
      ],
      { 'key.ts': "export let key = 'a'\nexport function arm() { key = 'toJSON' }" }
    )
    expect(failing(r)).toEqual([])
    expect(maybeKeys(r)).toEqual([['extra']])
    expect(escaped(r)).toEqual([3])
  })

  it.each([
    ['a parameter', ['declare const key: string']],
    ['a call', ['declare function name(): string', 'const key = name()']],
  ])('warns at a computed key %s names that is not resolved', (_what, setup) => {
    hooked(rpc(setup), setup.length + 2)
  })

  it('warns at an unresolved computed key of a data property', () => {
    hooked(rpc(['declare const key: string'], '{ [key]: 1 }'), 3)
  })

  it('stays quiet for a key that names no hook and a let nothing writes (control)', () => {
    const r = rpc(["let key = 'label'", 'console.log(key)'])
    expect(maybeKeys(r)).toEqual([[]])
    expect(escaped(r, 'a.ts')).toEqual([])
  })
})

describe('F4: the object a held key names is contents, not presence', () => {
  const VALUES = { 'values.ts': "export const payload = { label: 'x' }" }
  const rpc = (argument: string) =>
    across(
      [
        "import * as values from './values'",
        'declare const supabase: any',
        "const choice = { key: 'payload' } as const",
        'console.log(choice)',
        `const r = supabase.rpc('${FUNCTION}', ${argument})`,
      ],
      VALUES
    )

  it('keeps the property that holds the object a held key names a maybe-key (the witness)', () => {
    const r = rpc('{ n: 1, extra: values[choice.key] }')
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual([`f|*|${FUNCTION}(extra,n):POST|*`])
    expect(maybeKeys(r)).toEqual([['extra']])
    expect(escaped(r)).toEqual([5])
  })

  it('still plans the keys of the object itself where the argument is the held member (control)', () => {
    const r = across(
      [
        "import * as values from './values'",
        'declare const supabase: any',
        "const choice = { key: 'payload' } as const",
        'console.log(choice)',
        `const r = supabase.rpc('s119_wide', values[choice.key])`,
      ],
      { 'values.ts': 'export const payload = { n: 1, extra: 2 }' }
    )
    // round 60: an argument recovered through a held key keeps every key set planned (scanner-r60p F3)
    expect(selects(r)).toEqual(['f|*|s119_wide(extra,n):POST|*', 'f|*|s119_wide(?):POST|*'])
    expect(escaped(r)).toEqual([5])
  })
})

describe('F5: a finite annotated key still names the exports it chooses between', () => {
  const BASE = {
    'base.ts': program(
      'declare const supabase: any',
      "export const first = supabase.from('users').select('*')",
      "export const second = supabase.from('users').select('*')"
    ),
  }
  const USE = ["import { q } from './chosen'", 'q.csv()', 'await q']

  it('warns at each local use of an annotated alias of an annotated namespace choice (the witness)', () => {
    const r = across(USE, {
      ...BASE,
      'chosen.ts': program(
        "import * as db from './base'",
        'declare const flag: boolean',
        "type Key = 'first' | 'second'",
        "const key: Key = flag ? 'first' : 'second'",
        'export const q: typeof db.first = db[key]'
      ),
    })
    expect(escaped(r)).toEqual([2, 3])
    expect(failing(r)).toEqual([])
  })

  it('plans the exports an annotated key chooses between as selections, and warns at the key', () => {
    const r = across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        'declare const flag: boolean',
        "type Key = 'compact' | 'full'",
        "const key: Key = flag ? 'compact' : 'full'",
        "await supabase.from('users').select(columns[key])",
      ],
      { 'columns.ts': "export const compact = 'username'\nexport const full = undefined" }
    )
    expect(failing(r)).toEqual([])
    expect(selects(r).sort()).toEqual(['r|*|users|*', 'r|*|users|username'])
    expect(escaped(r)).toEqual([6])
  })

  it('names the exports a let key chooses between as it does a typed one', () => {
    const r = across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        "let key = 'compact'",
        "await supabase.from('users').select(columns[key])",
      ],
      { 'columns.ts': "export const compact = 'username'" }
    )
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|users|username'])
  })

  it('still fails where the annotated key names no export (control)', () => {
    const r = across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        "const key: string = 'missing'",
        "await supabase.from('users').select(columns[key])",
      ],
      { 'columns.ts': "export const compact = 'username'" }
    )
    expect(failing(r).map(([kind]) => kind)).toEqual(['unresolved-select'])
  })
})

describe('F6: a tuple element followed by a static property is the candidate of its source', () => {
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
    'const [{ read }] = [{ read: true }] as const',
    'const [{ read }] = [{ read: true }]',
    'const [{ a: [read] }] = [{ a: [true] }] as const',
    'const { a: [{ read }] } = { a: [{ read: true }] } as const',
    'let cfg = { read: true }\n  const { read } = cfg',
  ])('warns at the options, no finding, for %s (the witness)', (read) => {
    const r = call(read)
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'a.ts')).toEqual([4 + read.split('\n').length - 1])
  })

  it.each([
    ['a tuple of false', 'const [{ read }] = [{ read: false }] as const', 5],
    ['a tuple that omits the property', 'const [{ read }] = [{ other: true }] as const', 5],
    [
      'a tuple that is a parameter',
      'declare const tuple: [{ read: boolean }]\n  const [{ read }] = tuple',
      6,
    ],
  ])('keeps the finding of %s (control)', (_what, read, line) => {
    const r = call(read)
    expect(failing(r)).toEqual([['discarded-widening', line]])
    expect(escaped(r, 'a.ts')).toEqual([])
  })

  // round 62 (were findings): `read` is `true` where `rest` is empty or has no `read`, a written value the walk loses
  // (`Walk.lost`), so the options warn and nothing is graded by the method
  it.each([
    [
      'a tuple that spreads before the element',
      'declare const rest: { read: boolean }[]\n  const [{ read }] = [...rest, { read: true }]',
    ],
    [
      'an object that spreads after the property',
      'declare const rest: { read: boolean }\n  const [{ read }] = [{ read: true, ...rest }]',
    ],
  ])('warns at the options, no finding, for %s', (_what, read) => {
    const r = call(read)
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'a.ts')).toEqual([5])
  })
})

describe('F7: the uncertainty of a selection is that of the exports its discovery used', () => {
  const load = (libs: Record<string, string>, walked: string[]) =>
    across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        "async function load(key: 'compact' | 'full') {",
        "  return await supabase.from('users').select(columns[key])",
        '}',
      ],
      libs,
      walked
    )
  const COLUMNS = program(
    'declare const flag: boolean',
    "export const compact = 'username'",
    "export const full: 'status' | undefined = flag ? 'status' : undefined"
  )

  it.each([
    ['walked', ['columns.ts']],
    ['not walked', []],
  ])('warns at the key where the exporter is %s (the witness)', (_what, walked) => {
    const r = load({ 'columns.ts': COLUMNS }, walked)
    expect(failing(r)).toEqual([])
    expect(selects(r).sort()).toEqual(['r|*|users|*', 'r|*|users|status', 'r|*|users|username'])
    // the typed `undefined` and the key that names several exports each warn (conf65 F9: every cause together)
    expect(escaped(r)).toEqual([4, 4])
  })
})

describe('F10: the active path survives the probe of a template substitution', () => {
  it('ends where a key reads a namespace member through itself', () => {
    const r = across(
      [
        "import * as cols from './columns'",
        'declare const supabase: any',
        // the alternative that names the key is never evaluated, and no resolver can tell
        'const key = true ? "compact" : `${cols[key]}`',
        "await supabase.from('users').select(cols[key])",
      ],
      { 'columns.ts': "export const compact = 'username'" }
    )
    // round 60: the key is incomplete, the export it names is planned and the key warns (scanner-r60p F5); the read
    // inside the key is an incomplete access to a loaded namespace, which warns too (conf67 F2)
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|users|username'])
    expect(escaped(r)).toEqual([3, 4])
  })

  it('resolves a substitution of another key that reads the namespace (control)', () => {
    const r = across(
      [
        "import * as cols from './columns'",
        'declare const supabase: any',
        "const part = 'compact'",
        'const key = `${part}`',
        "await supabase.from('users').select(cols[key])",
      ],
      { 'columns.ts': "export const compact = 'username'" }
    )
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|users|username'])
  })
})
