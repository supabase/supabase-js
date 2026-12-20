import { FAILING_COVERAGE, scanFiles } from '../src'
import { scan, selects } from './helpers'

// Round 34, argument evidence. The keys of an rpc `args` object and of a `match` object are read from the object
// literal the call names. A literal that something else may change before the request reads it is a candidate for
// planning, but not proof of what the request carries: the scanner warns (`escaped-builder`) at an rpc argument that
// may change, and so it does at a `match` that is not provably empty (round 36: a warning, not a finding).

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)

/** `lines` as a program: the first is line 1 */
const program = (...lines: string[]): string => lines.join('\n')

describe('F1: a match object that may have changed before the call', () => {
  it('is a warning when a property is added to the object first (the witness)', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const filters = {}',
        "  Object.assign(filters, { username: 'missing' })",
        "  const q = supabase.rpc('function_returning_row')",
        '  q.match(filters)',
        '  await q.throwOnError()',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5])
  })

  it('is a warning when a property that was undefined is set first', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const filters = { username: undefined }',
        "  filters.username = 'missing'",
        "  const q = supabase.rpc('function_returning_row')",
        '  q.match(filters)',
        '  await q.throwOnError()',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5])
  })

  it('is a warning for the key of an embed that was undefined when the object was written', () => {
    const r = scan(
      program(
        'async function f() {',
        "  const filters = { 'channels.id': undefined }",
        "  filters['channels.id'] = 1",
        "  const q = supabase.from('messages').select('id,channels(id)')",
        '  q.match(filters)',
        '  await q',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5])
  })

  it('is a warning, not a finding, when read from another object that may have changed: the empty match it plans is not what is sent', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const source = { id: undefined }',
        '  source.id = 1',
        "  const q = supabase.rpc('function_returning_row')",
        '  q.match({ id: source.id })',
        '  await q.throwOnError()',
        '}'
      )
    )
    // `id` is written `undefined`, so the match plans to send nothing, but a change of `source` since then moves it (r38v)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5])
  })

  it.each([
    ['an empty literal', 'q.match({})'],
    ['a literal whose property is undefined', 'q.match({ id: undefined })'],
    ['a const that is read only here', 'const none = {}\n  q.match(none)'],
    [
      'a const of a const, each read only once',
      'const none = { id: undefined }\n  const alias = none\n  q.match(alias)',
    ],
    ['a property that is an undefined const', 'const u = undefined\n  q.match({ id: u })'],
  ])('is no change when it sends nothing: %s', (_, expression) => {
    const r = scan(
      program(
        'async function f() {',
        "  const q = supabase.rpc('function_returning_row')",
        `  ${expression}`,
        '  await q',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })

  // precision loss: a read after the call cannot change what it sent, but the count of reads does not tell it
  it('is a warning when the empty object is read again, even after the call', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const filters = {}',
        "  const q = supabase.rpc('function_returning_row')",
        '  q.match(filters)',
        '  console.log(filters)',
        '  await q',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })
})

describe('F3: the literal key set of an argument that may change is still planned', () => {
  it('plans the keys of an object that is read again', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const args = { n: 1, extra: 2 }',
        "  const result = await supabase.rpc('polymorphic_function_with_named_and_unnamed_jsonb', args)",
        '  console.log(args.extra)',
        '  return result',
        '}'
      )
    )
    expect(selects(r)).toEqual([
      'f|*|polymorphic_function_with_named_and_unnamed_jsonb(extra,n):POST|*',
    ])
    expect(escaped(r)).toEqual([3])
  })

  it('plans the keys of an object another file holds', () => {
    const files = [
      {
        fileName: 'app.ts',
        sourceText: program(
          "import { args } from './inputs'",
          "import * as inputs from './inputs'",
          "supabase.rpc('f', args)",
          "supabase.rpc('g', inputs.args)"
        ),
      },
      { fileName: 'inputs.ts', sourceText: 'export const args = { p: 1 }' },
    ]
    const r = scanFiles(files)
    expect(selects(r)).toEqual(['f|*|f(p):POST|*', 'f|*|g(p):POST|*'])
    expect(escaped(r)).toEqual([3, 4])
  })

  it('plans the keys of an object that a member path reaches, quietly when nothing else reads the root', () => {
    const r = scan(program('const T = { args: { p: 1 } }', "supabase.rpc('f', T.args)"))
    expect(selects(r)).toEqual(['f|*|f(p):POST|*'])
    // `T` is read only here: nothing can have changed `T.args` since it was written (r38v)
    expect(escaped(r)).toEqual([])
  })

  it('plans the keys of an exported object', () => {
    const r = scan(program('export const args = { p: 1 }', "supabase.rpc('f', args)"))
    expect(selects(r)).toEqual(['f|*|f(p):POST|*'])
    expect(escaped(r)).toEqual([2])
  })
})

describe('the evidence of an argument object is read once, per binding', () => {
  const quiet = (...lines: string[]): void => {
    const r = scan(program(...lines))
    expect(selects(r)).toEqual(['f|*|f(p):POST|*'])
    expect(escaped(r)).toEqual([])
  }

  it('does not warn for an object the call is the only reader of', () => {
    quiet('const args = { p: 1 }', "supabase.rpc('f', args)")
    quiet('const base = { p: 1 }', 'const args = base', "supabase.rpc('f', args)")
    quiet("supabase.rpc('f', { p: 1 })")
  })

  it('does not count a binding that has the name in another scope', () => {
    quiet(
      'const args = { p: 1 }',
      'function other(args: { p: number }) {',
      '  return args.p',
      '}',
      'function again() {',
      '  const args = { q: 2 }',
      '  return args.q',
      '}',
      "supabase.rpc('f', args)"
    )
  })

  it('counts a reader in a function that does not declare the name', () => {
    const r = scan(
      program(
        'const args = { p: 1 }',
        'function show() {',
        '  return args.p',
        '}',
        "supabase.rpc('f', args)"
      )
    )
    expect(escaped(r)).toEqual([5])
  })

  it('counts the second const of a chain', () => {
    const r = scan(
      program('const base = { p: 1 }', 'const args = base', "supabase.rpc('f', args)", 'use(base)')
    )
    expect(selects(r)).toEqual(['f|*|f(p):POST|*'])
    expect(escaped(r)).toEqual([3])
  })

  it('keeps a value read through a member of an object it cannot follow as a maybe-key, with no warning', () => {
    const r = scan(
      program('function f(opts: { p?: number }) {', "  supabase.rpc('f', { p: opts.p })", '}')
    )
    expect(selects(r)).toEqual(['f|*|f(p):POST|*'])
    expect(r.selects[0]?.target).toMatchObject({ kind: 'f', keys: ['p'], maybe: ['p'] })
    expect(escaped(r)).toEqual([])
  })
})

describe('F4: a harmless read of an argument object is a warning, not a failure', () => {
  const source = (call: string): string =>
    program(
      'async function f() {',
      '  const args = { p: 1 }',
      `  const q = ${call}`,
      '  q.limit(1)',
      '  await q',
      '  console.log(args.p)',
      '}'
    )

  it('keeps the key as the call sends it, and warns at the argument', () => {
    const r = scan(source("supabase.rpc('s106_pick', args, { get: true })"))
    expect(selects(r)).toEqual(['f|*|s106_pick(p):GET|*'])
    // round 36: the warned request gets no discarded-widening finding, so the keys come from the recorded target
    const target = r.selects[0]?.target
    expect(target).toMatchObject({ kind: 'f', keys: ['p'], method: 'GET' })
    // round 66 (conf65 F5): holding the argument never strengthens its lower bound: `args` is read again, so its key is
    // not established
    expect(target?.kind === 'f' ? target.maybe : null).toEqual(['p'])
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
  })
})

describe('F8: an argument object that may change', () => {
  it('warns although no widening operation is discarded', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const args = { p: 1 }',
        "  const q = supabase.rpc('s106_pick', args).limit(0)",
        '  Object.assign(args, { p: undefined })',
        '  const { data } = await q.throwOnError()',
        '  return data',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
    expect(selects(r)).toEqual(['f|*|s106_pick(p):POST|*'])
  })

  it('warns for a namespace import and keeps the keys', () => {
    const r = scanFiles([
      {
        fileName: 'app.ts',
        sourceText: program(
          "import * as inputs from './inputs'",
          "const q = supabase.rpc('s106_pick', inputs.args)",
          'q.limit(0)',
          'await q'
        ),
      },
      { fileName: 'inputs.ts', sourceText: 'export const args = { p: 1 }' },
    ])
    expect(selects(r)).toEqual(['f|*|s106_pick(p):POST|*'])
    expect(escaped(r)).toEqual([2])
  })

  it('plans the literal a property read through another object was written with, and warns at it', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const opts = { p: 1 }',
        '  Object.assign(opts, { p: undefined })',
        "  const q = supabase.rpc('s106_pick', { p: opts.p })",
        '  q.limit(0)',
        '  await q',
        '}'
      )
    )
    // the static type of `opts.p` is a number, so `p` is planned as a sent key, but `opts` was changed after it was
    // written: the value is a warning (r38v)
    const target = r.selects[0]?.target
    expect(target).toMatchObject({ kind: 'f', keys: ['p'] })
    expect(target).not.toHaveProperty('maybe')
    expect(escaped(r)).toEqual([4])
  })
})
