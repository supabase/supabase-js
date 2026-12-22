import { FAILING_COVERAGE, ModuleGraph, scanFiles } from '../src'
import { scan, selects } from './helpers'

// Round 60 (the resolver contract). review round 59 findings, each reproduced from its exact witness: a discovery walk
// returns its candidates and whether they are all the values (`complete`); discovery plans every candidate, evidence
// (excluding a hook, a key sent for sure, a selection or an operand resolved without a warning, the format of an
// explanation) needs a complete one.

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

function across(app: string[], libs: Record<string, string>): Result {
  const main = { fileName: 'app.ts', sourceText: program(...app) }
  const modules = new ModuleGraph()
  modules.add(main.fileName, main.sourceText)
  for (const [fileName, sourceText] of Object.entries(libs)) modules.add(fileName, sourceText)
  return scanFiles([main], { modules })
}

const HOOK = '{ [key]() { return undefined } }'

describe('F1: one discovered key does not exclude a serialization hook', () => {
  // `extra` is the key the hook may drop: planned with and without it, and warned at the call
  const hooked = (r: Result, line: number) => {
    expect(failing(r)).toEqual([])
    expect(maybeKeys(r)).toEqual([['extra']])
    expect(escaped(r, 'a.ts')).toEqual([line])
  }

  it('warns at a key a loop over a literal tuple names (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "for (const key of ['label', 'toJSON'] as const) {",
        `  const { data } = await supabase.rpc('s119_wide', { a: 1, extra: ${HOOK} }).throwOnError()`,
        '}'
      )
    )
    hooked(r, 3)
  })

  it('warns at a key a defaulted parameter of literal types names (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "async function send(key: 'label' | 'toJSON' = 'label') {",
        `  return await supabase.rpc('s119_wide', { a: 1, extra: ${HOOK} }).throwOnError()`,
        '}',
        "await send('toJSON')"
      )
    )
    hooked(r, 3)
  })

  it('warns at a key an unannotated defaulted parameter names: a caller passes any key', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "async function send(key = 'label') {",
        `  return await supabase.rpc('s119_wide', { a: 1, extra: ${HOOK} })`,
        '}'
      )
    )
    hooked(r, 3)
  })

  it.each([
    ['a loop over a tuple', "for (const key of ['label', 'other'] as const) {"],
    ['a defaulted parameter', "async function send(key: 'label' | 'other' = 'label') {"],
  ])('stays quiet for %s that names no hook (control)', (_what, head) => {
    const r = scan(
      program(
        'declare const supabase: any',
        head,
        `  await supabase.rpc('s119_wide', { a: 1, extra: ${HOOK} })`,
        '}'
      )
    )
    expect(maybeKeys(r)).toEqual([[]])
    expect(escaped(r, 'a.ts')).toEqual([])
  })
})

describe('F2: a hook-bearing value is read through the shared discovery walk', () => {
  it('warns at a tuple element that holds a toJSON (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'const [payload] = [',
        '  { toJSON() { return undefined } },',
        '] as const',
        "const { data } = await supabase.rpc('s119_wide', {",
        '  a: 1,',
        '  extra: payload,',
        '}).throwOnError()'
      )
    )
    expect(failing(r)).toEqual([])
    expect(maybeKeys(r)).toEqual([['extra']])
    expect(escaped(r, 'a.ts')).toEqual([7])
  })

  it('stays quiet for a tuple element that is plain data (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const [payload] = [{ label: 'x' }] as const",
        "await supabase.rpc('s119_wide', { a: 1, extra: payload })"
      )
    )
    expect(escaped(r, 'a.ts')).toEqual([])
  })
})

describe('F3: an argument recovered through a held key keeps the coverage of an unknown one', () => {
  const rpc = (values: string) =>
    across(
      [
        "import * as values from './values'",
        'declare const supabase: any',
        'async function load(single: boolean) {',
        "  const choice = { key: 'many' }",
        "  if (single) choice.key = 'one'",
        "  if (choice.key !== 'one') return",
        "  return await supabase.rpc('s106_pick', values[choice.key])",
        '}',
      ],
      { 'values.ts': values }
    )

  it.each([
    ['the witness', 'export const many = { p: 1 }\nexport const one = { p: undefined }'],
    ['the reversed objects', 'export const many = { p: undefined }\nexport const one = { p: 1 }'],
  ])(
    'plans every key set of the function and the recovered keys as maybe-keys (%s)',
    (_what, values) => {
      const r = rpc(values)
      expect(failing(r)).toEqual([])
      expect(selects(r).sort()).toEqual(['f|*|s106_pick(?):POST|*', 'f|*|s106_pick(p):POST|*'])
      expect(r.selects.find((s) => s.target.kind === 'f' && s.target.keys)?.target).toMatchObject({
        maybe: ['p'],
      })
      expect(escaped(r)).toEqual([7])
    }
  )
})

describe('F4: a variable written again keeps its initializer as a candidate', () => {
  it('warns, with no finding, at a get read from a let written after the call (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'let read = true',
        'const q = supabase',
        "  .rpc('function_returning_row', {}, { get: read })",
        "  .select('*', { head: true })",
        'read = false',
        'q.csv()',
        'await q'
      )
    )
    expect(failing(r)).toEqual([])
  })
})

describe('F5: finite alternatives survive defaults and literal iterables', () => {
  const COLUMNS = {
    'columns.ts': "export const compact = 'username'\nexport const full = 'status'",
  }
  const load = (head: string) =>
    across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        head,
        "  await supabase.from('users').select(columns[key])",
        '}',
      ],
      COLUMNS
    )

  it.each([
    [
      'a defaulted parameter of literal types (the witness)',
      "async function load(key: 'compact' | 'full' = 'compact') {",
    ],
    ['a loop over a literal tuple', "for (const key of ['compact', 'full'] as const) {"],
  ])('plans both selections and warns at the key for %s', (_what, head) => {
    const r = load(head)
    expect(failing(r)).toEqual([])
    expect(selects(r).sort()).toEqual(['r|*|users|status', 'r|*|users|username'])
    expect(escaped(r)).toEqual([4])
  })

  it('warns at a namespace key whose alternatives are not all known (an unannotated default)', () => {
    const r = load("async function load(key = 'compact') {")
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|users|username'])
    expect(escaped(r)).toEqual([4])
  })
})

describe('F6: operands and selections use the discovery walk', () => {
  it('plans an order column a namespace key of an annotated const names (the witness)', () => {
    const r = across(
      [
        "import * as fields from './fields'",
        'declare const supabase: any',
        "const key: keyof typeof fields = 'byName'",
        "await supabase.from('users').select('*').order(fields[key])",
      ],
      { 'fields.ts': "export const byName = 'username'" }
    )
    expect(failing(r)).toEqual([])
    expect(r.operands.map((o) => o.operand)).toEqual(['username'])
  })

  it('plans a selection a const tuple element holds (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const [columns] = ['username'] as const",
        "await supabase.from('users').select(columns)"
      )
    )
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|users|username'])
  })

  it('keeps the finding of an order column that does not resolve (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const column: string',
        "await supabase.from('users').select('*').order(column)"
      )
    )
    expect(failing(r).map(([kind]) => kind)).toEqual(['unresolved-operand'])
  })
})

describe('F7: a recursive tuple element ends', () => {
  it('warns at a key a tuple names through itself (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const keys = [true ? 'label' : keys[0]]",
        "await supabase.rpc('s119_wide', {",
        '  a: 1,',
        '  extra: { [keys[0]]: 1 },',
        '})'
      )
    )
    expect(maybeKeys(r)).toEqual([['extra']])
    expect(escaped(r, 'a.ts')).toEqual([5])
  })
})

describe('F9: the path that selects explain options is evidence too', () => {
  const explain = (setup: string[]) =>
    scan(
      program(
        'declare const supabase: any',
        ...setup,
        "await supabase.from('users').select('username').explain(config.options)"
      )
    )

  it('warns where a computed spread may replace the options (the witness)', () => {
    const r = explain([
      "const field = { name: 'options' }",
      'const inner = {',
      "  [field.name]: { analyze: true, format: 'json' },",
      '} as const',
      'const config = {',
      '  options: { analyze: true },',
      '  ...inner,',
      '}',
    ])
    expect(escaped(r, 'a.ts')).toHaveLength(1)
  })

  it.each([
    ['a member bag of literals', ["const config = { options: { format: 'json' } } as const"]],
    [
      'a spread of written keys',
      [
        "const inner = { options: { analyze: true, format: 'json' } } as const",
        'const config = { options: { analyze: true }, ...inner } as const',
      ],
    ],
  ])('stays quiet for %s (control)', (_what, setup) => {
    expect(escaped(explain(setup), 'a.ts')).toEqual([])
  })
})
