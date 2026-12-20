import { FAILING_COVERAGE } from '../src'
import { scan } from './helpers'

// Round 45, scanner (response agent).
// - F5: a proven `get: true` is kept through the select that turns it into HEAD, so the POST alternative of widened
//   options is not graded, and a body-only change of the proven HEAD request is exempt whichever way HEAD came.
// - F8: the format of a consumed `explain` is read from what the options container writes, whether or not the container
//   proves its properties.
// - F12: after a spread among the operands of a narrowing filter, every written operand is inspected for held evidence.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result): [number, number][] =>
  r.coverage
    .filter((c) => c.kind === 'escaped-builder')
    .map((c) => [c.location.line, c.location.column])

const program = (...lines: string[]): string => lines.join('\n')

const methods = (r: Result): string[][] =>
  r.coverage
    .filter((c) => c.kind === 'discarded-widening')
    .map((c) => (c.rpc ?? []).map((t) => t.method))

describe('F5: a proven GET that a select turns into HEAD', () => {
  const call = (options: string, select: string, discard: string, setup: string[] = []) =>
    scan(
      program(
        'async function load(flag: boolean) {',
        ...setup,
        `  const q = supabase.rpc('function_returning_row', {}, ${options}).select(${select})`,
        `  ${discard}`,
        '  return await q',
        '}'
      )
    )
  const once = ['  const options = { get: true }']
  const head = "'*', { head: true }"

  it('grades every planned method of widened options as HEAD', () => {
    const r = call('options', head, 'q.limit(1)', once)
    expect(methods(r).flat().length).toBeGreaterThan(0)
    expect(new Set(methods(r).flat())).toEqual(new Set(['HEAD']))
  })

  it.each(['q.single()', 'q.maybeSingle()', 'q.csv()'])(
    'is no finding for a discarded %s of an inline literal GET turned into HEAD',
    (discard) => {
      expect(failing(call('{ get: true }', head, discard))).toEqual([])
      expect(failing(call('options', head, discard, once))).toEqual([])
    }
  )

  it('grades an embedded filter of the proven HEAD request as HEAD', () => {
    const r = call('options', head, "q.eq('embed.id', 1)", once)
    expect(methods(r)).toEqual([['HEAD', 'HEAD']])
  })

  it('keeps the finding of a discarded explain and of a reselection', () => {
    expect(failing(call('{ get: true }', head, 'q.explain()'))).toEqual([['discarded-widening', 3]])
    expect(failing(call('{ get: true }', head, "q.select('id', { count: 'exact' })"))).toEqual([
      ['discarded-widening', 3],
    ])
  })

  it('keeps POST for a get that is not proven', () => {
    const r = call('{ get: flag }', head, 'q.limit(1)')
    expect(new Set(methods(r).flat())).toEqual(new Set(['HEAD', 'POST']))
  })

  it('keeps the planned methods when the select sends no HEAD', () => {
    const r = call('options', "'*', { head: false }", 'q.limit(1)', once)
    expect(new Set(methods(r).flat())).toEqual(new Set(['GET', 'POST']))
    expect(failing(call('{ get: true }', "'*'", 'q.single()'))).toEqual([['discarded-widening', 3]])
  })

  it('keeps POST as POST: a select turns only a GET into HEAD', () => {
    const r = call('{}', head, 'q.limit(1)')
    expect(new Set(methods(r).flat())).toEqual(new Set(['POST']))
  })
})

describe('F8: the format of a consumed explain behind an opaque container', () => {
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

  it('warns for a format a held object supplies to an options bag that a member reaches', () => {
    const r = explain('config.options', [
      ...held,
      '  const config = { options: { format: cfg.format } } as const',
    ])
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toHaveLength(1)
    expect(r.coverage.find((c) => c.kind === 'escaped-builder')?.reason).toContain('explain')
  })

  it('warns for a format key that a primitive alias names', () => {
    const r = explain('{ [key]: cfg.format }', [...held, '  const key = "format"'])
    expect(escaped(r)).toHaveLength(1)
  })

  // round 58 F8: a format that a computed key names warns as the absence of one does (`plainContainer`: only written keys
  // are evidence), which a key alias of a literal was exempt from
  it('warns for a format key that an alias of a literal names', () => {
    expect(escaped(explain('{ [key]: "json" }', ['  const key = "format"']))).toHaveLength(1)
  })

  it.each([
    [
      'a member bag of literals',
      'config.options',
      ['  const config = { options: { format: "json" } } as const'],
    ],
    ['a member of a parameter', '{ format: opts.format }', []],
  ])('stays quiet for %s', (_, options, setup) => {
    expect(escaped(explain(options, setup))).toEqual([])
  })

  // round 50 F1: a parameter bag is a container the scanner does not see, whatever its declared type names
  it('warns at a parameter bag', () => {
    expect(escaped(explain('opts', []))).toHaveLength(1)
  })
})

describe('F12: operands after a spread of a narrowing filter', () => {
  const held = (call: string) =>
    scan(
      program(
        'async function f() {',
        '  const empty = [] as const',
        '  const cfg = { value: null } as const',
        "  Object.assign(cfg, { value: 'not_null' })",
        `  await supabase.from('messages').select('id, actual:message')${call}.throwOnError()`,
        '}'
      )
    )
  const prefix = "  await supabase.from('messages').select('id, actual:message')".length

  it('warns at a held value written after an empty spread', () => {
    const r = held(".not('message', ...empty, 'is', cfg.value)")
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([[5, prefix + ".not('message', ...empty, 'is', ".length + 1]])
  })

  it('warns at a held value written after a spread of the other filters', () => {
    expect(escaped(held(".eq('message', ...empty, cfg.value)"))).toHaveLength(1)
    expect(escaped(held(".is('message', ...empty, cfg.value)"))).toHaveLength(1)
  })

  it('stays quiet when nothing after the spread is held', () => {
    expect(escaped(held(".not('message', ...empty, 'is', null)"))).toEqual([])
  })

  it('does not read the extra operands of a call without a spread', () => {
    expect(escaped(held(".not('message', 'is', null, cfg.value)"))).toEqual([])
  })
})
