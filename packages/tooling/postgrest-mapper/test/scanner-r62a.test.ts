import { FAILING_COVERAGE, ModuleGraph, scanFiles } from '../src'
import { scan, selects } from './helpers'

// Round 62 (alternatives). review round 61 findings, each reproduced from its exact witness: the finite alternatives of a
// loop element are first-class (`writtenValues`), so every consumer reads each of them (a member projection, a GET flag,
// a serialization hook, a namespace key), and evidence keeps the incompleteness of the walk it reads.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result, fileName = 'a.ts'): number[] =>
  r.coverage
    .filter((c) => c.kind === 'escaped-builder' && c.location.fileName === fileName)
    .map((c) => c.location.line)
    .sort((a, b) => a - b)

const maybeKeys = (r: Result) =>
  r.selects.map((s) => (s.target.kind === 'f' ? (s.target.maybe ?? []) : undefined))

const program = (...lines: string[]): string => lines.join('\n')

/** `app` is the file the scan walks and `libs` the modules it imports, which no walk covers. */
function across(app: string[], libs: Record<string, string>): Result {
  const main = { fileName: 'app.ts', sourceText: program(...app) }
  const modules = new ModuleGraph()
  modules.add(main.fileName, main.sourceText)
  for (const [fileName, sourceText] of Object.entries(libs)) modules.add(fileName, sourceText)
  return scanFiles([main], { modules })
}

describe('F1: a hook among the alternatives of a loop is seen', () => {
  it('warns at a member of the elements of a loop that holds a toJSON (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'for (const item of [',
        "  { payload: { label: 'x' } },",
        '  { payload: { toJSON() { return undefined } } },',
        '] as const) {',
        "  const { data } = await supabase.rpc('s119_wide', {",
        '    a: 1,',
        '    extra: item.payload,',
        '  }).throwOnError()',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(maybeKeys(r)).toEqual([['extra']])
    expect(escaped(r)).toEqual([8])
  })

  it('warns at a loop element whose iterable spreads a hook (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'for (const payload of [',
        "  { label: 'x' },",
        '  ...[{ toJSON() { return undefined } }],',
        '] as const) {',
        "  await supabase.rpc('s119_wide', { a: 1, extra: payload })",
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(maybeKeys(r)).toEqual([['extra']])
    expect(escaped(r)).toEqual([6])
  })

  it('stays quiet for a member of loop elements that are plain data (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "for (const item of [{ payload: { label: 'x' } }, { payload: { label: 'y' } }] as const) {",
        "  await supabase.rpc('s119_wide', { a: 1, extra: item.payload })",
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })
})

describe('F2: a hoisted var is initialized in the scope it is written in', () => {
  it('warns at a hook a var names through a block binding (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "export const key = 'label'",
        'async function load() {',
        "  const key = 'toJSON'",
        '  var hook = key',
        "  return await supabase.rpc('s119_wide', {",
        '    a: 1,',
        '    extra: {',
        '      [hook]() { return undefined },',
        '    },',
        '  }).throwOnError()',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(maybeKeys(r)).toEqual([['extra']])
    expect(escaped(r)).toEqual([8])
  })

  it('stays quiet for a var that names no hook in its block (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "export const key = 'toJSON'",
        'async function load() {',
        "  const key = 'label'",
        '  var hook = key',
        "  return await supabase.rpc('s119_wide', { a: 1, extra: { [hook]() { return 1 } } })",
        '}'
      )
    )
    expect(maybeKeys(r)).toEqual([[]])
    expect(escaped(r)).toEqual([])
  })
})

describe('F5: a namespace key read out of loop elements', () => {
  const DB = {
    'db.ts': program(
      'declare const supabase: any',
      "export const first = supabase.from('users')",
      "export const second = supabase.from('users')"
    ),
  }

  it('follows the builders a member of the loop elements names, and warns at the key (the witness)', () => {
    const r = across(
      [
        "import * as db from './db'",
        'for (const item of [',
        "  { key: 'first' },",
        "  { key: 'second' },",
        '] as const) {',
        "  const q = db[item.key].select('*')",
        '  q.csv()',
        '  await q',
        '}',
      ],
      DB
    )
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|users|*'])
    expect(escaped(r, 'app.ts')).toContain(6)
  })

  it('warns at the key where discovery loses the builder a written alternative names', () => {
    const r = across(
      [
        "import * as db from './db'",
        'declare const flag: boolean',
        "for (const item of [flag ? { key: 'first' } : { key: 'second' }] as const) {",
        "  const q = db[item.key].select('*')",
        '  q.csv()',
        '  await q',
        '}',
      ],
      DB
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'app.ts')).toContain(4)
  })

  it('warns at the key where a spread may replace the key a loop element is written with (lost)', () => {
    const r = across(
      [
        "import * as db from './db'",
        'export async function load(rest: { key: string }) {',
        "  for (const item of [{ key: 'first', ...rest }] as const) {",
        "    const q = db[item.key].select('*')",
        '    q.csv()',
        '    await q',
        '  }',
        '}',
      ],
      DB
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'app.ts')).toEqual([4])
  })

  it('stays quiet for a key of a parameter on a namespace with no builders (control)', () => {
    const r = across(
      [
        "import * as values from './values'",
        'declare const supabase: any',
        'export async function load(key: string) {',
        '  const value = values[key]',
        "  await supabase.from('users').select('username').eq('id', 1)",
        '}',
      ],
      { 'values.ts': "export const a = 'x'" }
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'app.ts')).toEqual([])
  })
})

describe('F6: a GET flag among finite alternatives', () => {
  it('keeps a get that every loop element writes true (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'for (const read of [true, true] as const) {',
        '  const q = supabase',
        "    .rpc('function_returning_row', {}, { get: read })",
        "    .select('*', { head: true })",
        '  q.csv()',
        '  await q',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
  })

  it('keeps a get that a finite namespace key names among exported true flags', () => {
    const r = across(
      [
        "import * as flags from './flags'",
        'declare const supabase: any',
        "export async function load(key: 'a' | 'b' = 'a') {",
        '  const q = supabase',
        "    .rpc('function_returning_row', {}, { get: flags[key] })",
        "    .select('*', { head: true })",
        '  q.csv()',
        '  await q',
        '}',
      ],
      { 'flags.ts': 'export const a = true\nexport const b = true' }
    )
    expect(failing(r)).toEqual([])
  })
})

describe('F7: an alias keeps the incompleteness of a namespace key', () => {
  const COLUMNS = { 'columns.ts': "export const compact = 'username'" }

  it('warns at the key an alias reads (the witness)', () => {
    const r = across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        "async function load(key: keyof typeof columns = 'compact') {",
        '  const projection = columns[key]',
        "  return await supabase.from('users').select(projection)",
        '}',
      ],
      COLUMNS
    )
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|users|username'])
    expect(escaped(r, 'app.ts')).toEqual([4])
  })

  it('warns at the key written inline (control)', () => {
    const r = across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        "async function load(key: keyof typeof columns = 'compact') {",
        "  return await supabase.from('users').select(columns[key])",
        '}',
      ],
      COLUMNS
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'app.ts')).toEqual([4])
  })

  it('still fails an alias of a selection that does not resolve (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare function pick(): string',
        'const projection = pick()',
        "await supabase.from('users').select(projection)"
      )
    )
    expect(failing(r)).toEqual([['unresolved-select', 4]])
  })
})

describe('F10: every container on the path of explain options is evidence', () => {
  it('warns where a property initializer reads a container a computed spread may replace (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const field = { name: 'options' }",
        'const inner = {',
        "  [field.name]: { analyze: true, format: 'json' },",
        '} as const',
        'const config = {',
        '  options: { analyze: true },',
        '  ...inner,',
        '}',
        'const box = { opts: config.options }',
        "await supabase.from('users').select('username').explain(box.opts)"
      )
    )
    expect(escaped(r)).toHaveLength(1)
  })

  it('stays quiet for a property initializer of a plain container (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const config = { options: { format: 'json' } } as const",
        'const box = { opts: config.options }',
        "await supabase.from('users').select('username').explain(box.opts)"
      )
    )
    expect(escaped(r)).toEqual([])
  })
})

describe('F11: many finite alternatives do not grow the stack', () => {
  it('scans a loop over twenty thousand numeric literals', () => {
    const ids = Array.from({ length: 20_000 }, (_, i) => String(i)).join(', ')
    const r = scan(
      program(
        'declare const supabase: any',
        `for (const id of [${ids}]) {`,
        "  await supabase.rpc('s106_pick', { p: id })",
        '}'
      )
    )
    expect(selects(r)).toEqual(['f|*|s106_pick(p):POST|*'])
  })
})
