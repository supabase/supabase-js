import { FAILING_COVERAGE } from '../src'
import { scan } from './helpers'

// Round 43, scanner (response agent).
// - F2: a discarded `explain()` replaces `Accept`, so the response has no `Content-Range` and a count becomes `null`:
//   the HEAD exemption never covers it.
// - F4: a quiet spread among the operands of `not` does not end the check of the later operands.
// - F5: a `head: true` written as a literal proves the request is sent HEAD, whatever TypeScript widens the options to.
// - F7: a held select expression warns whether or not its candidate resolves.
// - F9: a held `explain` options bag, or a held `format`, warns.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result): [number, number][] =>
  r.coverage
    .filter((c) => c.kind === 'escaped-builder')
    .map((c) => [c.location.line, c.location.column])

const program = (...lines: string[]): string => lines.join('\n')

describe('F2: a discarded explain on a HEAD read', () => {
  const read = (discard: string, select = "'username', { head: true, count: 'exact' }") =>
    scan(
      program(
        'async function load() {',
        `  const q = supabase.from('messages').select(${select})`,
        `  ${discard}`,
        '  return await q.throwOnError()',
        '}'
      )
    )

  it('is a finding: the plan response has no Content-Range', () => {
    expect(failing(read('q.explain()'))).toEqual([['discarded-widening', 3]])
  })

  it('is a finding for the json format too', () => {
    expect(failing(read("q.explain({ format: 'json' })"))).toEqual([['discarded-widening', 3]])
  })

  it.each(['q.single()', 'q.maybeSingle()', 'q.csv()', 'q.limit(1)', 'q.order("id")'])(
    'still exempts %s: the body changes only',
    (discard) => {
      expect(failing(read(discard))).toEqual([])
    }
  )

  it('is a finding without a count too (the simplest rule: explain is never exempt)', () => {
    expect(failing(read('q.explain()', "'username', { head: true }"))).toEqual([
      ['discarded-widening', 3],
    ])
  })
})

describe('F4: a quiet spread among the operands of not', () => {
  const held = (call: string) =>
    scan(
      program(
        'async function f() {',
        "  const op = ['is'] as const",
        '  const cfg = { value: null, other: 1 } as const',
        "  Object.assign(cfg, { value: 'not_null' })",
        `  await supabase.from('messages').select('id, actual:message')${call}.throwOnError()`,
        '}'
      )
    )
  const prefix = "  await supabase.from('messages').select('id, actual:message')".length

  it('warns at a held value after a quiet operator spread', () => {
    const r = held(".not('message', ...op, cfg.value)")
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([[5, prefix + ".not('message', ...op, ".length + 1]])
    expect(r.coverage.find((c) => c.kind === 'escaped-builder')?.reason).toContain(
      'the value of `not`'
    )
  })

  it('warns once when both are held', () => {
    expect(escaped(held(".not('message', ...cfg.other, cfg.value)"))).toHaveLength(1)
  })

  it('stays quiet when nothing after the spread is held', () => {
    expect(escaped(held(".not('message', ...op, null)"))).toEqual([])
  })
})

describe('F5: a written head: true proves the request is sent HEAD', () => {
  const relation = (options: string, discard: string) =>
    scan(
      program(
        'async function load(flag: boolean) {',
        `  const options = ${options}`,
        "  const q = supabase.from('messages').select('id', options)",
        `  ${discard}`,
        '  return await q',
        '}'
      )
    )

  it.each(['q.single()', 'q.maybeSingle()', 'q.csv()', 'q.limit(1)'])(
    'exempts %s on a relation read whose widened options hold head: true',
    (discard) => {
      expect(failing(relation('{ head: true }', discard))).toEqual([])
    }
  )

  it('exempts it for an options object that is as const too', () => {
    expect(failing(relation('{ head: true } as const', 'q.single()'))).toEqual([])
  })

  it.each([
    ['no head', '{ count: "exact" }'],
    ['a head that is false', '{ head: false }'],
  ])('keeps the finding for %s', (_, options) => {
    expect(failing(relation(options, 'q.single()'))).toEqual([['discarded-widening', 4]])
  })

  it('keeps the finding of a discarded explain on the proven HEAD', () => {
    expect(failing(relation('{ head: true }', 'q.explain()'))).toEqual([['discarded-widening', 4]])
  })

  it('does not prove a head that is not written as a literal', () => {
    expect(failing(relation('{ head: flag }', 'q.single()'))).toEqual([])
    expect(escaped(relation('{ head: flag }', 'q.single()'))).toHaveLength(1)
  })

  const rpc = (options: string, discard: string, args = '{}') =>
    scan(
      program(
        'async function load(flag: boolean) {',
        `  const options = ${options}`,
        `  const q = supabase.rpc('function_returning_row', ${args}, options)`,
        `  ${discard}`,
        '  return await q',
        '}'
      )
    )
  const methods = (r: Result): string[][] =>
    r.coverage
      .filter((c) => c.kind === 'discarded-widening')
      .map((c) => (c.rpc ?? []).map((t) => t.method))

  it('grades every method the widened options plan as HEAD', () => {
    const r = rpc('{ head: true }', 'q.limit(1)')
    expect(methods(r).flat().length).toBeGreaterThan(0)
    expect(new Set(methods(r).flat())).toEqual(new Set(['HEAD']))
  })

  it.each(['q.single()', 'q.maybeSingle()', 'q.csv()', 'q.geojson()'])(
    'is no finding for a discarded %s of a literal HEAD rpc call',
    (discard) => {
      expect(failing(rpc('{ head: true }', discard))).toEqual([])
      expect(failing(rpc('{ head: true } as const', discard))).toEqual([])
    }
  )

  it('is no finding for a discarded single of an inline literal head either', () => {
    const r = scan(
      program(
        'async function f() {',
        "  const q = supabase.rpc('function_returning_row', {}, { head: true })",
        '  q.single()',
        '  return await q',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
  })

  it('keeps the finding of a discarded explain on a literal HEAD rpc call', () => {
    expect(failing(rpc('{ head: true }', 'q.explain()'))).toEqual([['discarded-widening', 4]])
  })

  it.each([
    ['no head', '{ get: true }'],
    ['a head that is false', '{ head: false }'],
  ])('keeps the finding of a discarded single for %s', (_, options) => {
    expect(failing(rpc(options, 'q.single()'))).toEqual([['discarded-widening', 4]])
  })
})

describe('F9: the options of a consumed explain', () => {
  const explain = (options: string, setup: string[] = []) =>
    scan(
      program(
        'async function f(opts: { format?: "json" | "text" }) {',
        ...setup,
        `  return await supabase.from('messages').select('id').explain(${options}).throwOnError()`,
        '}'
      )
    )
  const held = [
    '  const cfg = { format: "json" } as const',
    '  Object.assign(cfg, { format: "text" })',
  ]

  it('warns at a held options bag', () => {
    const r = explain('cfg', held)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toHaveLength(1)
    expect(r.coverage.find((c) => c.kind === 'escaped-builder')?.reason).toContain('explain')
  })

  it('warns at options whose format a held object supplies', () => {
    expect(escaped(explain('{ format: cfg.format }', held))).toHaveLength(1)
  })

  it('leaves flags that change only the contents of the plan alone', () => {
    const setup = ['  const cfg = { analyze: false }', '  Object.assign(cfg, { analyze: true })']
    expect(escaped(explain('{ format: "json", analyze: cfg.analyze }', setup))).toEqual([])
  })

  it.each(['', "{ format: 'json' }", "{ format: 'json' } as const"])(
    'stays quiet for %j',
    (options) => {
      expect(escaped(explain(options))).toEqual([])
    }
  )

  // round 50 F1: a container the scanner does not see may carry a `format` the type does not name (the scanner reads no
  // declared type), so it is no positive evidence that the format is the written one
  it.each(['opts', 'opts.format'])('warns at the opaque container %j', (options) => {
    expect(escaped(explain(options))).toHaveLength(1)
  })

  it('warns for a held bag that a discarded explain uses too', () => {
    const r = scan(
      program(
        'async function f() {',
        ...held,
        "  const q = supabase.from('messages').select('id')",
        '  q.explain(cfg)',
        '  return await q',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r).length).toBeGreaterThan(0)
  })
})

describe('F7: a held select expression that does not resolve', () => {
  const select = (expression: string, setup: string[]) =>
    scan(
      program(
        'async function f() {',
        ...setup,
        `  await supabase.from('messages').select(${expression})`,
        '}'
      )
    )

  it('warns instead of failing for an element of a held array', () => {
    const r = select('columns[0]', [
      "  const columns = ['id'] as const",
      "  Object.assign(columns, { 0: 'message' })",
    ])
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toHaveLength(1)
  })

  it('resolves the element when nothing is held', () => {
    const r = select('columns[0]', ["  const columns = ['id'] as const"])
    // round 60: the element of a const tuple is read by discovery, complete (scanner-r60p F6)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })

  it('keeps the failure for an unresolved select a parameter supplies', () => {
    const r = scan(
      program(
        'async function f(columns: string) {',
        "  await supabase.from('messages').select(columns)",
        '}'
      )
    )
    expect(failing(r)).toEqual([['unresolved-select', 2]])
  })
})
