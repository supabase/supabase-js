import { FAILING_COVERAGE } from '../src'
import { scan, selects } from './helpers'

// Round 52 (grading agent). Positive evidence is required for absence and completeness, not only for presence: withholding
// a proof never loses a recoverable candidate nor silences a verdict.
// - F1: a call that names its type arguments fixes the types of its options whatever the value is: it warns at the options.
// - F2 (explain): the absence of a `format` is evidence only of a container that is plain data.
// - F6: an annotated literal ends the proof of a `get`, not the candidate of it.
// - F7: `undefined` is the default selection in every alternative of a select, not a string.
// - F9: a hook an object inherits through a chain of prototypes, and a function a conditional reads in one arm only.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)

const program = (...lines: string[]): string => lines.join('\n')

describe('F1: explicit type arguments fix the options type, whatever the options hold', () => {
  const FUNCTION = 'function_returning_row'
  const read = (call: string, setup: string[] = []) =>
    scan(
      program(
        'declare const supabase: any',
        ...setup,
        'async function load() {',
        `  return await ${call}`,
        '}'
      )
    )
  const line = (setup: string[] = []): number => 3 + setup.length

  it.each([
    [
      'select (the witness)',
      "supabase.from('users').select<'username'>('username', { head: true }).throwOnError()",
    ],
    [
      'select, the type arguments of a column list',
      "supabase.from('users').select<readonly ['username']>(['username'], { head: true })",
    ],
    [
      'select after a mutation',
      "supabase.from('users').insert({}).select<'username'>('username', { head: true })",
    ],
    ['rpc', `supabase.rpc<'${FUNCTION}'>('${FUNCTION}', {}, { head: true }).throwOnError()`],
    ['delete', "supabase.from('users').delete<{}>({ count: 'exact' }).eq('id', 1)"],
  ])('warns at the options of %s', (_what, call) => {
    const r = read(call)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
    expect(r.coverage.find((c) => c.kind === 'escaped-builder')?.reason).toContain('type arguments')
  })

  it('warns at the options of an explain that names its options type (the witness)', () => {
    const setup = ["const opts = { analyze: false, format: 'json' } as const"]
    const r = read(
      "supabase.from('users').select('username').explain<{ analyze: boolean }>(opts).throwOnError()",
      setup
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([line(setup)])
  })

  it('warns whatever the options are written as', () => {
    const r = read("supabase.from('users').select<'username'>('username', opts).throwOnError()", [
      'declare const opts: { head: boolean }',
    ])
    expect(escaped(r)).toEqual([4])
  })

  it.each([
    ['select', "supabase.from('users').select('username', { head: true }).throwOnError()"],
    ['explain', "supabase.from('users').select('username').explain({ format: 'json' })"],
    ['rpc', `supabase.rpc('${FUNCTION}', {}, { head: true }).throwOnError()`],
    ['delete', "supabase.from('users').delete({ count: 'exact' }).eq('id', 1)"],
  ])('stays quiet where the types of %s are inferred from the options (control)', (_what, call) => {
    expect(escaped(read(call))).toEqual([])
  })

  it.each([
    ['select, no options', "supabase.from('users').select<'username'>('username').throwOnError()"],
    [
      'select, options that are undefined',
      "supabase.from('users').select<'username'>('username', undefined).throwOnError()",
    ],
    ['explain, no options', "supabase.from('users').select('username').explain<{}>()"],
    [
      'insert, which types its options as any (control)',
      "supabase.from('users').insert<{}>({}, { count: 'exact' })",
    ],
  ])('stays quiet for explicit type arguments and %s (control)', (_what, call) => {
    expect(escaped(read(call))).toEqual([])
  })
})

describe('F2 (explain): the absence of a format is evidence of plain data only', () => {
  const explain = (setup: string[], options = 'opts') =>
    scan(
      program(
        'declare const supabase: any',
        'declare function addFormat(o: { readonly analyze: boolean; format?: "json" }): void',
        ...setup,
        `await supabase.from('users').select('username').explain(${options}).throwOnError()`
      )
    )
  const ACCESSOR = [
    'const opts = {',
    '  get analyze(): boolean {',
    '    addFormat(this)',
    '    return false',
    '  },',
    '}',
  ]

  it('warns at a container with an accessor, which may write the format (the witness)', () => {
    const r = explain(ACCESSOR)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3 + ACCESSOR.length])
  })

  it.each([
    ['an accessor written in place', '{ get analyze() { return false } }'],
    ['a method', "{ analyze: false, label() { return 'plan' } }"],
    ['a prototype setter', '{ analyze: false, __proto__: { format: "json" } }'],
  ])('warns at %s', (_what, options) => {
    const r = explain([], options)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
  })

  it.each([
    ['a flag of plain data', 'const opts = { analyze: false }'],
    ['a format that is written', "const opts = { analyze: false, format: 'json' } as const"],
    ['a spread of plain data', 'const base = { analyze: false }\nconst opts = { ...base }'],
  ])('stays quiet for %s (control)', (_what, setup) => {
    expect(escaped(explain([setup]))).toEqual([])
  })
})

describe('F6: an annotated literal ends the proof of a get, not its candidate', () => {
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

  it.each(['const read: true = true', 'const read: boolean = true'])(
    'warns at the options, no finding, for %s (the witness)',
    (read) => {
      const r = call(read)
      expect(failing(r)).toEqual([])
      expect(escaped(r)).toEqual([4])
    }
  )

  it('keeps both methods planned', () => {
    const r = call('const read: true = true', "'*', { head: true }", 'q.limit(1)')
    expect(new Set(selects(r).map((s) => s.split('|')[2]?.replace(/^.*:/, '')))).toEqual(
      new Set(['GET', 'POST'])
    )
  })

  it.each([
    ['a get that is no literal', 'declare const read: boolean', "'*', { head: true }"],
    ['a get that is false', 'const read: boolean = false', "'*', { head: true }"],
    ['a select that sends no HEAD', 'const read: true = true', "'*'"],
  ])('keeps the finding of %s (control)', (_what, read, select) => {
    const r = call(read, select)
    expect(failing(r)).toEqual([['discarded-widening', 5]])
    expect(escaped(r)).toEqual([])
  })

  it('stays quiet for a get that is proven (control)', () => {
    const r = call('const read = true')
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })
})

describe('F7: undefined is the default selection in every alternative', () => {
  const read = (argument: string, setup: string[] = []) =>
    scan(
      program(
        'declare const supabase: any',
        'async function load(compact: boolean) {',
        ...setup,
        `  return await supabase.from('users').select(${argument}).throwOnError()`,
        '}'
      )
    )

  it('plans the projection and the star (the witness)', () => {
    const r = read("compact ? 'username' : undefined")
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
    expect(selects(r).sort()).toEqual(['r|*|users|*', 'r|*|users|username'])
  })

  it.each([
    ['undefined in the first alternative', "compact ? undefined : 'username'"],
    ['a nested conditional', "compact ? 'username' : compact ? undefined : 'id'"],
    ['a parenthesized undefined', "compact ? 'username' : (undefined)"],
  ])('plans every alternative of %s', (_what, argument) => {
    const r = read(argument)
    expect(failing(r)).toEqual([])
    expect(selects(r)).toContain('r|*|users|*')
    expect(selects(r)).toContain('r|*|users|username')
  })

  it('keeps `undefined` no string for another reader (control): an unresolved select still fails', () => {
    const r = read('compact ? undefined : columns', ['  const columns = String(compact)'])
    expect(failing(r)).toEqual([['unresolved-select', 4]])
  })

  it('warns where the default of an alternative is a candidate the proof of which is withheld', () => {
    const r = read("compact ? 'username' : config.columns", [
      '  const config = {',
      '    columns: undefined,',
      "    describe() { return 'all columns' },",
      '  }',
    ])
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([7])
    expect(selects(r).sort()).toEqual(['r|*|users|*', 'r|*|users|username'])
  })

  it('stays quiet for alternatives that are strings (control)', () => {
    const r = read("compact ? 'username' : 'id'")
    expect(escaped(r)).toEqual([])
    expect(selects(r).sort()).toEqual(['r|*|users|id', 'r|*|users|username'])
  })
})

describe('F9: a hook a value may hold, through the way it is reached', () => {
  const FUNCTION = 'polymorphic_function_with_named_and_unnamed_jsonb'
  const rpc = (value: string, setup: string[] = []) =>
    scan(
      program(
        'declare const supabase: any',
        'declare const enabled: boolean',
        ...setup,
        `await supabase.rpc('${FUNCTION}', { n: 1, extra: ${value} })`
      )
    )

  it('warns at a hook behind two prototype setters (the witness)', () => {
    const r = rpc('{ __proto__: { __proto__: { toJSON() { return undefined } } } }')
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
  })

  it('warns at a function that one arm of a conditional spreads and the other holds (the witness)', () => {
    const r = rpc('enabled ? { ...callback } : callback', ['const callback = () => 1'])
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it.each([
    [
      'a prototype chain of three',
      '{ __proto__: { __proto__: { __proto__: { toJSON: () => 1 } } } }',
    ],
    ['a spread inside a prototype', '{ __proto__: { ...{ toJSON: () => 1 } } }'],
    ['a prototype behind a conditional', '{ __proto__: enabled ? { toJSON: () => 1 } : null }'],
  ])('warns at %s', (_what, value) => {
    const r = rpc(value)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
  })

  it.each([
    ['a spread that copies no inherited hook', '{ ...{ __proto__: { toJSON() {} } } }', []],
    [
      'a spread of a function in both arms',
      'enabled ? { ...callback } : { ...callback }',
      ['const callback = () => 1'],
    ],
    ['a prototype chain with no hook', '{ __proto__: { __proto__: { value: 1 } } }', []],
    [
      'a spread of a prototype chain that is copied',
      '{ ...{ __proto__: { __proto__: { toJSON() {} } } } }',
      [],
    ],
  ])('stays quiet for %s (control)', (_what, value, setup) => {
    expect(escaped(rpc(value, setup))).toEqual([])
  })
})
