import { FAILING_COVERAGE, MAX_CALL_REQUESTS } from '../src'
import { scan } from './helpers'

// Round 41, scanner. A select whose `head` option is a proven literal `true` is a proven transition of its request:
// an rpc call that sends GET sends HEAD, and a read has no body. A relation select that creates its request is
// recorded and graded on that request, so what the request warned about earlier (a held name) is its own warning.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)

const program = (...lines: string[]): string => lines.join('\n')

describe('F10: a select with a proven head turns an rpc GET into HEAD', () => {
  const rpc = (options: string, select: string, params = '') =>
    scan(
      program(
        `async function load(${params}) {`,
        `  const q = supabase.rpc('function_returning_row', {}, ${options}).select(${select})`,
        '  q.limit(1)',
        '  return await q',
        '}'
      )
    )

  /** the methods the discarded `limit` names its rpc calls with */
  const methods = (r: Result): string[][] =>
    r.coverage
      .filter((c) => c.kind === 'discarded-widening')
      .map((c) => (c.rpc ?? []).map((t) => t.method))

  it('grades the discarded limit as HEAD for a literal head', () => {
    expect(methods(rpc('{ get: true }', "'*', { head: true }"))).toEqual([['HEAD']])
  })

  it('keeps the select request planned as the rpc call sends it', () => {
    const r = rpc('{ get: true }', "'*', { head: true }")
    expect(r.selects.map((s) => (s.target.kind === 'f' ? s.target.method : s.target.kind))).toEqual(
      ['GET']
    )
  })

  it.each([
    ['GET without head', '{ get: true }', "'*'", ''],
    ['a head that is false', '{ get: true }', "'*', { head: false }", ''],
    ['a count only', '{ get: true }', "'*', { count: 'exact' }", ''],
  ])('keeps GET for %s', (_, options, select, params) => {
    expect(methods(rpc(options, select, params))).toEqual([['GET']])
  })

  it("keeps today's grading for a non-literal head: a warning of the request, no finding", () => {
    const r = rpc('{ get: true }', "'*', { head: flag }", 'flag: boolean')
    expect(methods(r)).toEqual([])
    expect(escaped(r)).toEqual([2])
  })

  it('keeps POST: the SDK switches only a GET', () => {
    expect(methods(rpc('{}', "'*', { head: true }"))).toEqual([['POST']])
  })

  it('keeps both methods of a get that may be false', () => {
    expect(
      methods(rpc('{ get: flag }', "'*', { head: true }", 'flag: boolean')).map((m) => m.sort())
    ).toEqual([['HEAD', 'POST']])
  })
})

describe('F10: a relation read with a proven head has no body', () => {
  const read = (select: string, discard: string, params = '') =>
    scan(
      program(
        `async function load(${params}) {`,
        `  const q = supabase.from('messages').select(${select})`,
        `  ${discard}`,
        '  return await q',
        '}'
      )
    )

  it.each(['q.single()', 'q.maybeSingle()', 'q.csv()', 'q.limit(1)', 'q.order("id")'])(
    'reports no discarded %s',
    (discard) => {
      expect(failing(read("'*', { head: true }", discard))).toEqual([])
    }
  )

  it.each([
    ['no head', "'*'"],
    ['a head that is false', "'*', { head: false }"],
  ])('still reports a discarded single with %s', (_, select) => {
    expect(failing(read(select, 'q.single()'))).toEqual([['discarded-widening', 3]])
  })

  it("keeps today's grading for a non-literal head: a warning of the request, no finding", () => {
    const r = read("'*', { head: flag }", 'q.single()', 'flag: boolean')
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([2])
  })

  it('still reports a re-select: its count is not the one the type reads', () => {
    expect(failing(read("'*', { head: true }", "q.select('id', { count: 'exact' })"))).toEqual([
      ['discarded-widening', 3],
    ])
  })

  it('does not keep the exemption on a mutation: head is ignored there', () => {
    const r = scan(
      program(
        'async function load() {',
        "  const q = supabase.from('messages').insert({}).select('*', { head: true })",
        '  q.single()',
        '  return await q',
        '}'
      )
    )
    expect(failing(r)).toEqual([['discarded-widening', 3]])
  })
})

describe('F11: the initial relation select is its own request', () => {
  const held = (select: string, params = 'columns: string') =>
    scan(
      program(
        `async function load(${params}) {`,
        "  const tables = { messages: 'messages' } as const",
        '  console.log(tables)',
        `  return await supabase.from(tables.messages).select(${select})`,
        '}'
      )
    )

  it('warns for the held name and fails no unresolved select', () => {
    const r = held('columns')
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it('fails no expansion budget of the select', () => {
    const many = Array.from({ length: MAX_CALL_REQUESTS + 1 }, (_, i) => `'c${i}'`).join(' | ')
    const r = held('columns', `columns: ${many}`)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it('fails no unresolved select where the argument warning is the spread of a tuple', () => {
    const r = scan(
      program(
        'async function load() {',
        "  const args = ['id'] as const",
        "  return await supabase.from('messages').select(...args)",
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
  })

  it('still fails an unresolved select that nothing warned about', () => {
    const r = scan(
      program(
        'async function load(columns: string) {',
        "  return await supabase.from('messages').select(columns)",
        '}'
      )
    )
    expect(failing(r)).toEqual([['unresolved-select', 2]])
  })

  it('still fails an unresolved select the warning follows', () => {
    const r = scan(
      program(
        'async function load(columns: string) {',
        "  const q = supabase.from('messages').select(columns)",
        '  register(q)',
        '  return await q',
        '}'
      )
    )
    expect(failing(r)).toEqual([['unresolved-select', 2]])
  })
})
