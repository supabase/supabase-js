import { FAILING_COVERAGE } from '../src'
import { scan } from './helpers'

// Round 38, ordering. Findings are collected during the walk and graded after it, by effect position: where in the
// evaluation order a call changes a request (the end of the call: its arguments are evaluated before it applies), or
// an argument warns (the start of the argument). A request that warned at or before a finding's position gets no
// finding; an unresolved operand is a finding like any other.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)

const widening = (...lines: number[]): [string, number][] =>
  lines.map((l) => ['discarded-widening', l])

const program = (...lines: string[]): string => lines.join('\n')

// the column of the filter is one of the mutable values the scanner cannot read
const mutable = ['  const cfg = { col: "id", t: "channels" }', '  cfg.col = "channels.id"']

describe('F1: evidence that may differ, on a request whose later select embeds', () => {
  it('warns for a column that is not a constant, before a select that embeds (the witness)', () => {
    const r = scan(
      program(
        'async function f() {',
        ...mutable,
        "  const q = supabase.from('messages').select('id')",
        '  q.eq(cfg.col, -1)',
        "  const { data } = await q.select('id, channels(id)').throwOnError()",
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5])
  })

  it('warns for a computed match key that is not a constant, before a select that embeds', () => {
    const r = scan(
      program(
        'async function f() {',
        ...mutable,
        "  const q = supabase.from('messages').select('id')",
        '  q.match({ [cfg.col]: -1 })',
        "  await q.select('id, channels(id)')",
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5])
  })

  it('warns for a column in the chain of a select that embeds', () => {
    const r = scan(
      program(
        'async function f() {',
        ...mutable,
        "  const q = supabase.from('messages').select('id')",
        "  await q.eq(cfg.col, -1).select('id, channels(id)')",
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5])
  })

  it('warns for a column on a mutation whose select embeds, which `*` does not say', () => {
    const r = scan(
      program(
        'async function f() {',
        ...mutable,
        "  const q = supabase.from('messages').update({ id: 1 })",
        '  q.eq(cfg.col, -1)',
        "  await q.select('id, channels(id)')",
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5])
  })

  it('warns, with no finding, for a column on an rpc call whose select embeds', () => {
    const r = scan(
      program(
        'async function f() {',
        ...mutable,
        "  const q = supabase.rpc('function_returning_row')",
        '  q.eq(cfg.col, -1)',
        "  await q.select('id, channels(id)')",
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5])
  })

  it('still warns for a referencedTable option that may differ (it never waited for a select)', () => {
    const r = scan(
      program(
        'async function f() {',
        ...mutable,
        "  const q = supabase.from('messages').select('id')",
        '  q.limit(0, { referencedTable: cfg.t })',
        "  await q.select('id, channels(id)')",
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5])
  })

  // round 39 (F4): `eq` narrows the consumer's type on its column, so a held column warns wherever the select goes; these
  // test the evidence that waits for an embed, which a filter that does not narrow (`neq`) still is
  it.each([
    ['a later select without an embed', "await q.select('id, name')"],
    ['no later select', 'await q.throwOnError()'],
  ])('stays silent where no select of the request embeds: %s', (_, use) => {
    const r = scan(
      program(
        'async function f() {',
        ...mutable,
        "  const q = supabase.from('messages').select('id')",
        '  q.neq(cfg.col, -1)',
        `  ${use}`,
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })

  it('stays silent for a request whose embedding select belongs to another request', () => {
    const r = scan(
      program(
        'async function f() {',
        ...mutable,
        "  const rel = supabase.from('messages')",
        "  const q = rel.select('id')",
        '  q.neq(cfg.col, -1)',
        "  await rel.select('id, channels(id)')",
        '  await q',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })
})

describe('F8: effect positions inside a chain', () => {
  const rpc = (...lines: string[]) =>
    scan(
      program(
        'async function f() {',
        '  const filters = {}',
        '  console.log(filters)',
        "  const q = supabase.rpc('function_returning_row')",
        ...lines,
        '}'
      )
    )

  it('a limit after the argument of a match that warned is no finding (the witness)', () => {
    const r = rpc('  q.match(filters).limit(1)', '  await q')
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5])
  })

  it('a limit before the header that warned in the same chain stays a finding', () => {
    const r = scan(
      program(
        'async function f() {',
        "  const q = supabase.rpc('function_returning_row')",
        "  q.limit(0).setHeader('Accept', 'text/csv')",
        '  await q',
        '}'
      )
    )
    expect(failing(r)).toEqual(widening(3))
    expect(escaped(r)).toEqual([3])
  })

  it('a limit after an argument that warned is no finding, whatever follows it', () => {
    const r = scan(
      program(
        'declare function register(q: unknown): void',
        'async function f() {',
        "  const q = supabase.rpc('function_returning_row')",
        '  q.eq(register(q), 1).limit(0)',
        '  await q',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it('a pending input is no finding after the argument of an earlier call of its chain warned', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const filters = {}',
        '  console.log(filters)',
        "  const q = supabase.rpc('function_returning_row')",
        '  await Promise.all([q.throwOnError(), q.match(filters).limit(1)])',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r).length).toBeGreaterThan(0)
  })

  it('a pending input stays a finding when nothing warned (positive control)', () => {
    const r = scan(
      program(
        'async function f() {',
        "  const q = supabase.rpc('function_returning_row')",
        '  await Promise.all([q.throwOnError(), q.limit(1)])',
        '}'
      )
    )
    expect(failing(r)).toEqual(widening(3))
  })
})

describe('F9: an unresolved operand of a request that warned at or before it', () => {
  it.each([
    [
      'a match object that is a parameter',
      ['async function load(filters: { id: number }) {', 'q.match(filters)'],
    ],
    [
      'an options parameter',
      ['async function load(options: { referencedTable: string }) {', 'q.limit(1, options)'],
    ],
    [
      'a computed match key that does not resolve',
      ['async function load(key: string) {', 'q.match({ [key]: 1 })'],
    ],
  ])('is a warning only: %s', (_, [head, call]) => {
    const r = scan(
      program(
        head!,
        "  const q = supabase.from('messages').select('id, channels(id)')",
        `  return await ${call}`,
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
  })

  it('is a warning only after the request escaped earlier', () => {
    const r = scan(
      program(
        'declare function register(q: unknown): void',
        'async function load(col: string) {',
        "  const q = supabase.from('messages').select('id')",
        '  register(q)',
        '  return await q.eq(col, 1)',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it('stays a finding for a request that never warned', () => {
    const r = scan(
      program(
        'async function load(col: string) {',
        "  const q = supabase.from('messages').select('id')",
        '  return await q.eq(col, 1)',
        '}'
      )
    )
    expect(failing(r)).toEqual([['unresolved-operand', 3]])
    expect(escaped(r)).toEqual([])
  })

  it('stays a finding where the request warned only after the operand', () => {
    const r = scan(
      program(
        'declare function register(q: unknown): void',
        'async function load(col: string) {',
        "  const q = supabase.from('messages').select('id')",
        '  q.eq(col, 1)',
        '  register(q)',
        '}'
      )
    )
    expect(failing(r)).toEqual([['unresolved-operand', 4]])
    expect(escaped(r)).toEqual([5])
  })

  it('stays a finding where the chain is returned, which is where the request leaves', () => {
    const r = scan(
      program(
        'function load(col: string) {',
        "  return supabase.from('messages').select('id').eq(col, 1)",
        '}'
      )
    )
    expect(failing(r)).toEqual([['unresolved-operand', 2]])
    expect(escaped(r)).toEqual([2])
  })
})

describe('F13: a destructuring default is evaluated after the initializer', () => {
  const code = (pattern: string, init: string) =>
    scan(
      program(
        'declare const other: unknown',
        'async function f() {',
        "  const q = supabase.from('messages').select('id').limit(0)",
        `  const ${pattern} = ${init}`,
        '}'
      )
    )

  it('warns for a default that reads the request the initializer touches (the witness)', () => {
    const r = code(
      '[retry = await q.throwOnError()]',
      '[(await q.maybeSingle()).data ?? undefined]'
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it('warns for an object pattern as well', () => {
    const r = code(
      '{ retry = await q.throwOnError() }',
      '{ retry: (await q.maybeSingle()).data ?? undefined }'
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it('is silent where the initializer does not touch the request', () => {
    const r = code('[retry = await q.throwOnError()]', '[other]')
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })

  it('is silent where no default reads the request', () => {
    const r = code('[retry = other]', '[(await q.maybeSingle()).data ?? undefined]')
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })
})

describe('F5: a spread hides the position of an option or a column', () => {
  const spread = (call: string) =>
    scan(
      program(
        'declare const args: readonly [number, { referencedTable: string }]',
        'declare const cols: readonly [string, number]',
        'async function f() {',
        "  const q = supabase.from('messages').select('id, channels(id)')",
        `  ${call}`,
        '  await q',
        '}'
      )
    )

  it.each([
    ['limit', 'q.limit(...args)'],
    ['range', 'q.range(...args)'],
    ['order', 'q.order(...args)'],
    ['or', 'q.or(...args)'],
    ['filter', 'q.filter(...args)'],
    ['an argument before the options', 'q.limit(...args, { referencedTable: "channels" })'],
  ])('warns at the spread of %s', (_, call) => {
    const r = spread(call)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5])
  })

  it.each([
    ['a column', 'q.eq(...cols)'],
    ['the object of match', 'q.match(...[{ id: 1 }])'],
  ])('warns at the spread of %s', (_, call) => {
    const r = spread(call)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5])
  })

  it('warns for a discarded chain, which names no embed it could change', () => {
    const r = spread('q.limit(...args).eq("id", 1)')
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5])
  })

  it('reads the options after a spread as no proof of absence, whatever the select', () => {
    const r = scan(
      program(
        'declare const args: readonly [number, { referencedTable: string }]',
        'async function f() {',
        "  const q = supabase.from('messages').select('id')",
        '  q.limit(...args)',
        '  await q',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it('does not warn for a spread of the value of a filter, which is not read', () => {
    const r = spread('q.in("id", ...[[1, 2]])')
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })
})
