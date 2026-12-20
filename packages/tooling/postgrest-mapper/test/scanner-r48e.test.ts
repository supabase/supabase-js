import { FAILING_COVERAGE } from '../src'
import { scan } from './helpers'

// Round 48. F8: the warning of a held argument of an rpc call that is declared below the code that consumes the call takes
// effect when the request is created. F5: a colon-form `__proto__` is a key of the consumer's types that the request
// never sends, a disagreement the scanner warns of. F12: a held object-valued argument may carry a serialization hook that
// drops it. Scope amendment 1: an options container the scanner does not see may carry the options that change the
// response, and warns; an ordinary opaque scalar does not.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)

const program = (...lines: string[]): string => lines.join('\n')

describe('F8: a held rpc argument declared below its consumer', () => {
  const HELD = ['const cfg = { p: 1 }', 'console.log(cfg)', 'const args = { p: cfg.p }']

  it('warns by the time the request is created, at the held member (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'async function load(columns: string) {',
        "  return await supabase.rpc('s106_pick', args).select(columns)",
        '}',
        ...HELD,
        "await load('username')"
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([7])
  })

  it('keeps a failure for a select that is not the request of the held argument (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'async function load(columns: string) {',
        "  return await supabase.from('channels').select(columns)",
        '}',
        ...HELD,
        "await supabase.rpc('s106_pick', args)",
        "await load('username')"
      )
    )
    expect(failing(r)).toEqual([['unresolved-select', 3]])
  })
})

describe('F5: a colon-form __proto__ among the keys of an rpc argument', () => {
  it.each(['{ __proto__: null, n: 1 }', "{ '__proto__': null, n: 1 }", '{ __proto__: 1, n: 1 }'])(
    'warns where the consumer reads a key the request does not send: %s',
    (args) => {
      const r = scan(
        program(
          'declare const supabase: any',
          `await supabase.rpc('polymorphic_function_with_named_and_unnamed_jsonb', ${args})`
        )
      )
      expect(failing(r)).toEqual([])
      expect(escaped(r)).toEqual([2])
    }
  )

  it('plans both key sets and treats the prototype key as fixed at the bound (the target)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const b: number, c: number, d: number, e: number, f: number, g: number, h: number',
        "await supabase.rpc('polymorphic_function_with_named_and_unnamed_jsonb', { __proto__: null, b, c, d, e, f, g, h })"
      )
    )
    const target = r.selects.map((s) => s.target).find((t) => t.kind === 'f')
    expect(target).toMatchObject({
      keys: ['__proto__', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
      maybe: ['__proto__', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
      prior: [
        {
          keys: ['__proto__', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
          maybe: ['b', 'c', 'd', 'e', 'f', 'g', 'h'],
        },
      ],
    })
  })
})

describe('F12: a held object-valued argument', () => {
  const rpc = (args: string): Result =>
    scan(
      program(
        'declare const supabase: any',
        'const extra = { value: 1 }',
        'console.log(extra)',
        `await supabase.rpc('polymorphic_function_with_named_and_unnamed_jsonb', ${args})`
      )
    )

  it('warns where the object may be replaced by a serialization hook', () => {
    const r = rpc('{ n: 1, extra }')
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it('warns for an array too, and for a held object read through an alias', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'const list = [1]',
        'console.log(list)',
        'const alias = list',
        `await supabase.rpc('polymorphic_function_with_named_and_unnamed_jsonb', { n: 1, extra: alias })`
      )
    )
    expect(escaped(r)).toEqual([5])
  })

  it('stays quiet for a value that is no object (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'const n = 1',
        'console.log(n)',
        `await supabase.rpc('polymorphic_function_with_named_and_unnamed_jsonb', { n })`
      )
    )
    expect(escaped(r)).toEqual([])
  })
})

describe('scope amendment 1: an options container the scanner does not see', () => {
  const OPAQUE = [
    ['a parameter', 'opts', 'opts: { count: "exact" }'],
    ['a call result', 'makeOptions()', ''],
    ['an optional parameter', 'opts', 'opts?: { count: "exact" }'],
  ] as const
  const CALLS: [string, (o: string) => string][] = [
    ['rpc', (o) => `supabase.rpc('s106_pick', { p: 1 }, ${o})`],
    ['select', (o) => `supabase.from('users').select('username', ${o})`],
    ['insert', (o) => `supabase.from('users').insert({ username: 'a' }, ${o})`],
    ['upsert', (o) => `supabase.from('users').upsert({ username: 'a' }, ${o})`],
    ['update', (o) => `supabase.from('users').update({ username: 'a' }, ${o})`],
    ['delete', (o) => `supabase.from('users').delete(${o})`],
  ]
  const cases = CALLS.flatMap(([call, make]) =>
    OPAQUE.map(
      ([what, expression, parameter]) => [call, what, make(expression), parameter] as const
    )
  )

  it.each(cases)('%s warns for options from %s', (_call, _what, request, parameter) => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare function makeOptions(): { count: "exact" }',
        `async function load(${parameter}) {`,
        `  return await ${request}`,
        '}',
        'await load({ count: "exact" })'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it('stays quiet for an opaque scalar argument (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'async function load(username: string, p: number) {',
        "  await supabase.from('users').insert({ username }, { count: 'exact' })",
        "  return await supabase.rpc('s106_pick', { p }, { get: true })",
        '}',
        "await load('a', 1)"
      )
    )
    expect(escaped(r)).toEqual([])
  })
})
