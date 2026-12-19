import { FAILING_COVERAGE, MAX_CALL_REQUESTS } from '../src'
import { scan } from './helpers'

// Round 39, grading. What a `match` can send is separate from whether the name of what it sends is proven; a spread in
// the column position of a filter warns on its own; every unresolved coverage of a request is graded against the
// warnings of the request by effect position, the expansion budget included; an earlier change in a pending window is
// reported even where the enclosing call warns later.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)

const program = (...lines: string[]): string => lines.join('\n')

/** `'p0' | 'p1' | ...`: a union of `n` string literal types */
const union = (n: number, prefix: string): string =>
  Array.from({ length: n }, (_, i) => `'${prefix}${i}'`).join(' | ')

describe('F5: a match key that is not a constant still decides whether anything is sent', () => {
  // an exported constant is outside the proof grammar: the name it gives is a candidate, not proven
  const rpc = (match: string, params = '') =>
    scan(
      program(
        "export const key = 'username'",
        `async function load(${params}) {`,
        "  const q = supabase.rpc('function_returning_row')",
        `  q.match(${match})`,
        '  return await q',
        '}'
      )
    )

  it('is no change when every value is undefined', () => {
    expect(failing(rpc('{ [key]: undefined }'))).toEqual([])
  })

  it('is a partial finding when every value may be undefined, which the generator grades', () => {
    const r = rpc('{ [key]: maybe }', 'maybe: string | undefined')
    expect(r.coverage.map((c) => [c.kind, c.partial])).toEqual([['discarded-widening', true]])
  })

  it('is still a definite finding when a value is sent, whatever the name', () => {
    const r = rpc('{ [key]: 1 }')
    expect(r.coverage.map((c) => [c.kind, c.partial])).toEqual([['discarded-widening', undefined]])
  })

  it('keeps the empty literal match a no-op', () => {
    const r = scan(
      program(
        'async function load() {',
        "  const q = supabase.rpc('function_returning_row')",
        '  q.match({})',
        '  q.match({ a: undefined })',
        '  return await q',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
  })

  // round 41 (F9): a key that cannot be read is still sent when its value is, and sends nothing when it is `undefined`
  it('keeps a key that cannot be read a definite finding', () => {
    const r = rpc('{ [other()]: 1 }')
    expect(failing(r).filter(([kind]) => kind === 'discarded-widening')).toEqual([
      ['discarded-widening', 4],
    ])
  })
})

describe('F8: a spread in the column position of a filter', () => {
  const spread = (call: string) =>
    scan(
      program(
        'async function f() {',
        "  const args = ['id', 1] as const",
        "  const q = supabase.from('messages').select('id')",
        `  ${call}`,
        '  await q',
        '}'
      )
    )

  it.each([
    ['eq', 'q.eq(...args)'],
    ['not', "q.not(...['id', 'is', null])"],
    ['is', "q.is(...['id', null])"],
    ['in', "q.in(...['id', [1]])"],
    ['a column before other arguments', "q.eq(...['id'], 1)"],
  ])('warns at the spread of %s, with no embedding select, and fails nothing', (_, call) => {
    const r = spread(call)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it('still fails an unresolved column that nothing warned about', () => {
    const r = scan(
      program(
        'async function f(col: string) {',
        "  const q = supabase.from('messages').select('id')",
        '  q.eq(col, 1)',
        '  await q',
        '}'
      )
    )
    expect(failing(r)).toEqual([['unresolved-operand', 3]])
  })
})

describe('F10: unresolved coverage of a request is graded against its warnings', () => {
  it('is no unresolved select after a warning of the request', () => {
    const r = scan(
      program(
        'async function f(columns: string) {',
        "  const q = supabase.rpc('s106_pick')",
        '  register(q)',
        '  return await q.select(columns)',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
  })

  it('is still an unresolved select before the warning of the request', () => {
    const r = scan(
      program(
        'async function f(columns: string) {',
        "  const q = supabase.rpc('s106_pick')",
        '  const a = q.select(columns)',
        '  register(q)',
        '  return await a',
        '}'
      )
    )
    expect(failing(r)).toEqual([['unresolved-select', 3]])
  })

  it('is still an unresolved select for a request that never warned', () => {
    const r = scan(
      program(
        'async function f(columns: string) {',
        "  return await supabase.from('messages').select(columns)",
        '}'
      )
    )
    expect(failing(r)).toEqual([['unresolved-select', 2]])
  })

  const budget = (extra: string[]) => {
    const side = Math.sqrt(MAX_CALL_REQUESTS)
    return scan(
      program(
        `function f(t: ${union(side, 't')}, s: ${union(side, 's')}, c: ${union(2, 'c')}) {`,
        '  const q = supabase.from(t).select(s)',
        ...extra,
        '  q.eq(c, 1)',
        '}'
      )
    )
  }

  it('is no expansion failure after a warning of the request', () => {
    const r = budget(['  register(q)'])
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
  })

  it('is still an expansion failure for a request that never warned', () => {
    expect(failing(budget([]))).toEqual([['unresolved-operand', 3]])
  })

  it('is still an expansion failure before the warning of the request', () => {
    const r = budget(['  q.eq(c, 1)', '  register(q)'])
    expect(failing(r)).toEqual([['unresolved-operand', 3]])
  })
})

describe('F12: each change of a pending window is compared with the warnings at its own position', () => {
  const header = (accept: string) =>
    scan(
      program(
        'async function f() {',
        "  const q = supabase.rpc('function_returning_row')",
        `  await q.setHeader('Accept', ${accept})`,
        '}'
      )
    )

  it('reports the limit evaluated before the header warns', () => {
    const r = header("(await q.limit(0)).error ? 'text/csv' : 'application/json'")
    expect(failing(r)).toEqual([['discarded-widening', 3]])
    expect(escaped(r)).toEqual([3])
  })

  it('reports nothing for a header with nothing evaluated meanwhile', () => {
    const r = header("'text/csv'")
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
  })

  it('reports no change that is evaluated after the warning', () => {
    const r = scan(
      program(
        'async function f() {',
        "  const q = supabase.rpc('function_returning_row')",
        "  await q.setHeader('Accept', 'text/csv').throwOnError().retry((await q.limit(0)).error)",
        '}'
      )
    )
    expect(failing(r)).toEqual([])
  })
})
