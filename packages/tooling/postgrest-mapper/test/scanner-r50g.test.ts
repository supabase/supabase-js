import { FAILING_COVERAGE } from '../src'
import { scan, selects } from './helpers'

// Round 50 (grading agent). Withholding a proof must never lose a recoverable candidate nor silence a verdict.
// - F1: an options container the scanner does not see may carry a `format` its type does not name: `explain` warns.
// - F3: a `get` that is written as `true` and not proven keeps both planned methods, and what a later literal HEAD
//   decides about a discarded change is a warning at that `get`, not a finding.
// - F4: a select argument that is `undefined` where the proof is withheld is still the default star, with a warning.
// - F8: a `var` of a function body is no binding of the parameter initializers.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)

const program = (...lines: string[]): string => lines.join('\n')

describe('F8: a function-body var is no binding of a parameter initializer', () => {
  const HEAD = [
    'declare const supabase: any',
    'const options = { head: true }',
    'function reset(target = options) {',
    '  var options = { head: true }',
    '  target.head = false',
    '  return options',
    '}',
    'reset()',
  ]

  it('counts the read of a parameter initializer for the outer binding (the witness)', () => {
    const r = scan(
      program(
        ...HEAD,
        "const q = supabase.from('users').select('username', options)",
        'q.csv()',
        'await q'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([9])
  })

  it('resolves a parameter initializer against the outer binding', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const columns = 'username'",
        "function pick(q = supabase.from('users').select(columns)) {",
        "  var columns = 'id'",
        '  return q',
        '}',
        'pick()'
      )
    )
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|users|username'])
  })

  it('keeps the body var for the body (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'const options = { head: true }',
        'function reset() {',
        '  var options = { head: true }',
        '  return options',
        '}',
        'reset()',
        "const q = supabase.from('users').select('username', options)",
        'q.csv()',
        'await q'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })
})

describe('F1: the options container of a consumed explain', () => {
  const explain = (options: string, parameter = 'opts: { analyze: boolean }') =>
    scan(
      program(
        'declare const supabase: any',
        'declare function makeOptions(): { analyze: boolean }',
        `async function load(${parameter}) {`,
        `  return await supabase.from('users').select('username').explain(${options}).throwOnError()`,
        '}',
        "await load({ analyze: false, format: 'json' } as const)"
      )
    )

  it('warns at a parameter bag that its type does not tell the format of (the witness)', () => {
    const r = explain('opts')
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
    expect(r.coverage.find((c) => c.kind === 'escaped-builder')?.reason).toContain('explain')
  })

  it.each([
    ['a call result', 'makeOptions()', ''],
    ['a spread of a parameter', '{ ...opts }', 'opts: { analyze: boolean }'],
    ['a spread after the written keys', '{ analyze: true, ...opts }', 'opts: { analyze: boolean }'],
    ['a computed key that is no constant', "{ [name]: 'json' }", 'name: string'],
    ['a member of a parameter', 'opts.explain', 'opts: { explain: { analyze: boolean } }'],
  ])('warns at an options container the scanner does not see: %s', (_what, options, parameter) => {
    const r = explain(options, parameter)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it.each([
    ['no options', ''],
    ['an undefined', 'undefined'],
    ['an explicit format', "{ format: 'json' }"],
    ['an explicit format, as const', "{ format: 'json' } as const"],
    ['an explicit format beside a flag a parameter supplies', "{ format: 'json', analyze: p }"],
    ['a flag alone', '{ analyze: true }'],
    ['a flag a parameter supplies', '{ analyze: p }'],
    ['a format a parameter supplies', '{ format: p }'],
  ])('stays quiet for %s (control)', (_what, options) => {
    expect(escaped(explain(options, 'p: boolean'))).toEqual([])
  })
})

describe('F3: a get that is written as true and not proven, a later literal HEAD', () => {
  const CONFIG = [
    '  const config = {',
    '    get: true,',
    "    label() { return 'read' },",
    '  } as const',
  ]
  const call = (options: string, select: string, discard: string, setup: string[] = CONFIG) =>
    scan(
      program(
        'declare const supabase: any',
        'async function load(flag: boolean) {',
        ...setup,
        `  const q = supabase.rpc('function_returning_row', {}, ${options}).select(${select})`,
        `  ${discard}`,
        '  return await q',
        '}'
      )
    )
  const head = "'*', { head: true }"
  const line = (setup: string[] = CONFIG): number => 3 + setup.length

  it.each(['q.csv()', 'q.single()', 'q.limit(1)', "q.eq('embed.id', 1)"])(
    'warns where the unseen get decides a discarded %s, no finding (the witness)',
    (discard) => {
      const r = call('{ get: config.get }', head, discard)
      expect(failing(r)).toEqual([])
      expect(escaped(r)).toEqual([line()])
    }
  )

  it('keeps both methods planned', () => {
    const r = call('{ get: config.get }', head, 'q.limit(1)')
    expect(new Set(selects(r).map((s) => s.split('|')[2]?.replace(/^.*:/, '')))).toEqual(
      new Set(['GET', 'POST'])
    )
  })

  it.each([
    ['a get that is not written as true', '{ get: flag }', head, 'q.csv()'],
    ['a select that sends no HEAD', '{ get: config.get }', "'*'", 'q.csv()'],
    [
      'a select with a head that is false',
      '{ get: config.get }',
      "'*', { head: false }",
      'q.csv()',
    ],
  ])('keeps the finding of %s (control)', (_what, options, select, discard) => {
    const r = call(options, select, discard)
    expect(failing(r)).toEqual([['discarded-widening', line() + 1]])
    expect(escaped(r)).toEqual([])
  })

  it('keeps the finding of a discarded explain: it is no body change (control)', () => {
    const r = call('{ get: config.get }', head, 'q.explain()')
    expect(failing(r)).toEqual([['discarded-widening', line() + 1]])
  })

  it.each(['q.csv()', 'q.single()'])(
    'stays quiet for a get that is proven, a discarded %s (control)',
    (discard) => {
      const r = call('{ get: true }', head, discard, [])
      expect(failing(r)).toEqual([])
      expect(escaped(r)).toEqual([])
    }
  )
})

describe('F4: an undefined select argument whose proof is withheld', () => {
  const read = (argument: string, setup: string[], parameter = '') =>
    scan(
      program(
        'declare const supabase: any',
        `async function load(${parameter}) {`,
        ...setup,
        `  return await supabase.from('users').select(${argument})`,
        '}'
      )
    )
  const METHOD = [
    '  const config = {',
    '    columns: undefined,',
    "    describe() { return 'all columns' },",
    '  }',
  ]

  it('is the default star, with a warning at the argument (the witness)', () => {
    const r = read('config.columns', METHOD)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([7])
    expect(selects(r)).toEqual(['r|*|users|*'])
  })

  it('is the default star through an alias of the member too', () => {
    const r = read('columns', [...METHOD, '  const columns = config.columns'])
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([8])
    expect(selects(r)).toEqual(['r|*|users|*'])
  })

  it('stays quiet where the absence is proven (control)', () => {
    const r = read('config.columns', ['  const config = { columns: undefined }'])
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|users|*'])
  })

  it('keeps the failure of a select that resolves to nothing (control)', () => {
    const r = read('columns', [], 'columns: string')
    expect(failing(r)).toEqual([['unresolved-select', 3]])
  })
})
