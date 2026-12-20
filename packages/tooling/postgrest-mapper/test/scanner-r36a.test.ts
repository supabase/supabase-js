import { FAILING_COVERAGE, scanFiles } from '../src'
import { scan, selects } from './helpers'

// Round 36, argument, filter and option evidence. One stability rule for all of it: a value is evidence when it is
// written inline or reached through an unannotated, unexported, same-file const that is read once. Anything else
// may differ from what is written when the request is built: the scanner warns (`escaped-builder`) and never
// reports a finding (planning is unchanged).

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)

const program = (...lines: string[]): string => lines.join('\n')

describe('F1: a match object, filter column or option that something else may change', () => {
  it('warns for a match object changed by Object.assign, with no finding (the witness)', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const filters = {}',
        "  Object.assign(filters, { 'channels.id': -1 })",
        "  const q = supabase.from('messages').select('id, channels(id)')",
        '  q.match(filters)',
        '  await q.throwOnError()',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5])
  })

  it('warns when the match is chained into the awaited expression', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const filters = {}',
        "  Object.assign(filters, { 'channels.id': -1 })",
        "  const q = supabase.from('messages').select('id, channels(id)')",
        '  await q.match(filters)',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5])
  })

  it('warns for a column read from a mutable object', () => {
    const r = scan(
      program(
        'async function f() {',
        "  const cfg = { col: 'id' }",
        "  cfg.col = 'channels.id'",
        "  const q = supabase.from('messages').select('id, channels(id)')",
        '  q.eq(cfg.col, 1)',
        '  await q.throwOnError()',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5])
  })

  it('warns for a computed match key that is not a constant', () => {
    const r = scan(
      program(
        'async function f(key: string) {',
        "  const q = supabase.from('messages').select('id, channels(id)')",
        '  q.match({ [key]: -1 })',
        '  await q.throwOnError()',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
  })

  it('warns for a referencedTable option held in a mutable object', () => {
    const r = scan(
      program(
        'async function f() {',
        "  const opts = { referencedTable: '' }",
        "  opts.referencedTable = 'channels'",
        "  const q = supabase.from('messages').select('id, channels(id)')",
        '  q.limit(0, opts)',
        '  await q.throwOnError()',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5])
  })

  it('warns for a referencedTable value that is not a constant', () => {
    const r = scan(
      program(
        'async function f(t: string) {',
        "  const q = supabase.from('messages').select('id, channels(id)')",
        '  q.limit(0, { referencedTable: t })',
        '  await q.throwOnError()',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
  })

  it('keeps the finding for a stable populated match that names an embed', () => {
    const r = scan(
      program(
        'async function f() {',
        "  const q = supabase.from('messages').select('id, channels(id)')",
        "  q.match({ 'channels.id': -1 })",
        '  q.limit(1)',
        '}'
      )
    )
    expect(failing(r)).toEqual([['discarded-widening', 3]])
    expect(escaped(r)).toEqual([])
  })

  it('stays silent for a stable empty match', () => {
    const r = scan(
      program(
        'async function f() {',
        "  const q = supabase.from('messages').select('id, channels(id)')",
        '  q.match({})',
        '  q.limit(1)',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })
})

describe('F2: an rpc argument object that is not stable always warns', () => {
  it('warns for an annotated const, whose keys are not read', () => {
    const r = scan(
      program(
        'const args: { p?: number } = { p: 1 }',
        "const q = supabase.rpc('f', args)",
        'q.limit(0)',
        'await q'
      )
    )
    // scope4 §3: the recoverable argument keys are retained alongside the unknown coverage
    expect(selects(r)).toEqual(['f|*|f(p):POST|*', 'f|*|f(?):POST|*'])
    expect(escaped(r)).toEqual([2])
  })

  it('warns for a spread, whose keys cannot be recovered', () => {
    const r = scan(
      program(
        'async function g(defaults: { q?: number }) {',
        "  const q = supabase.rpc('f', { ...defaults, p: 1 })",
        '  q.limit(0)',
        '  await q',
        '}'
      )
    )
    expect(escaped(r)).toEqual([2])
  })
})

describe('F3: an argument warning is registered where the argument is', () => {
  it('warns for an unstable object, before a limit that discards the chain', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const args: { p: number } = { p: 1 }',
        "  const q = supabase.rpc('f', args)",
        '  q.limit(1)',
        '  await q',
        '}'
      )
    )
    // the warning is at the argument (line 3); the warned request is not traced, so `q.limit(1)` is no finding
    expect(escaped(r)).toEqual([3])
    expect(failing(r)).toEqual([])
  })

  it('does not warn for a value read through a member: a maybe-key of a stable literal', () => {
    const r = scan(
      program('function f(user: { id: number }) {', "  supabase.rpc('f', { id: user.id })", '}')
    )
    expect(r.selects[0]?.target).toMatchObject({ kind: 'f', keys: ['id'], maybe: ['id'] })
    expect(escaped(r)).toEqual([])
  })
})

describe('F4: a match object that is read again', () => {
  it('is a warning, not a finding', () => {
    const r = scan(
      program(
        'async function f() {',
        "  const filters = { 'channels.id': -1 }",
        "  const q = supabase.from('messages').select('id, channels(id)')",
        '  q.match(filters)',
        '  console.log(filters)',
        '  await q.throwOnError()',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })
})

describe('F5: the keys a member of a literal reaches', () => {
  it('are sure keys, not maybe-keys, when nothing else reads the literal', () => {
    const r = scan(
      program(
        'const T = { a: 1 }',
        'function f(o: { z?: number }) {',
        "  supabase.rpc('f', { a: T.a, z: o.z })",
        '}'
      )
    )
    const target = r.selects[0]!.target
    if (target.kind !== 'f') throw new Error('expected a function target')
    // `a` is read from a literal that nothing else reads, so it is sent (r38v: it was a maybe-key listed last), `z` is
    // read from a parameter
    expect(target.maybe).toEqual(['z'])
  })
})

describe('F11: the method flags of an rpc options object', () => {
  it('plans both methods for a get flag read through a member of a const literal', () => {
    const r = scan(
      program('const flags = { get: true }', "supabase.rpc('f', { p: 1 }, { get: flags.get })")
    )
    expect(selects(r)).toEqual(['f|*|f(p):GET|*', 'f|*|f(p):POST|*'])
  })

  it('warns for a head flag held in a mutable options object', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const opts = { head: false }',
        '  opts.head = true',
        "  const q = supabase.rpc('f', { p: 1 }, opts)",
        '  await q',
        '}'
      )
    )
    expect(escaped(r)).toEqual([4])
  })

  it('warns for a count that is not a literal', () => {
    const r = scan(
      program(
        "async function f(c: 'exact' | 'planned') {",
        "  const q = supabase.rpc('f', { p: 1 }, { count: c })",
        '  await q',
        '}'
      )
    )
    expect(escaped(r)).toEqual([2])
  })
})

describe('F12: an imported builder reports nothing at a foreign offset', () => {
  it('warns about the argument in the file that wrote it, and about the use in the importer', () => {
    const r = scanFiles([
      {
        fileName: 'defs.ts',
        sourceText: program(
          'const args = { p: 1 }',
          "export const q = supabase.rpc('s106_pick', args)",
          'use(args)'
        ),
      },
      { fileName: 'app.ts', sourceText: program("import { q } from './defs'", 'await q') },
    ])
    const where = r.coverage.map((c) => `${c.kind}|${c.location.fileName}|${c.location.line}`)
    // the importer reports its own use of the builder, once, and nothing at an offset of the foreign module
    expect(
      r.coverage.filter((c) => c.location.fileName === 'app.ts').map((c) => c.location.start)
    ).toEqual(["import { q } from './defs'\nawait ".length])
    expect(where.filter((w) => w.includes('|defs.ts|'))).toEqual([
      'escaped-builder|defs.ts|2', // the exported builder
      'escaped-builder|defs.ts|2', // the argument object, at its own offset
    ])
  })
})

describe('a column that is not a constant, on a select without an embed', () => {
  it('is silent: a column outside an embed cannot reach an embedded relation', () => {
    const r = scan(
      program(
        "async function f(by: 'id' | 'slug', v: string) {",
        "  const q = supabase.from('channels').select('id')",
        '  await q.order(by).eq(by, v)',
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toEqual([])
  })

  it('is silent for a computed match key, and still warns on an embed select', () => {
    const quiet = scan(
      program(
        'async function f(key: string) {',
        "  const q = supabase.from('channels').select('id')",
        '  await q.match({ [key]: 1 })',
        '}'
      )
    )
    expect(escaped(quiet)).toEqual([])
    const warned = scan(
      program(
        'async function f(by: string) {',
        "  const q = supabase.from('messages').select('id, channels(id)')",
        '  await q.eq(by, 1)',
        '}'
      )
    )
    expect(escaped(warned)).toEqual([3])
  })

  it('keeps the finding of an rpc filter whose computed key is not a constant', () => {
    const r = scan(
      program(
        'async function f(key: string) {',
        "  const q = supabase.rpc('function_returning_row')",
        '  q.match({ [key]: 1 })',
        '  await q',
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toContainEqual(['discarded-widening', 3])
  })
})
