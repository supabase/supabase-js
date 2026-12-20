import { FAILING_COVERAGE } from '../src'
import { scan } from './helpers'

// Round 42, scanner. A spread in the value slot of a narrowing filter (`eq`, `in`, `is`, `not`) that reads out of an
// object something else holds warns at the spread, as the same value written without it does: the consumer narrows on
// what the spread stands for. A spread of an ordinary value stays quiet, and so does one whose source nothing holds.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result): [number, number][] =>
  r.coverage
    .filter((c) => c.kind === 'escaped-builder')
    .map((c) => [c.location.line, c.location.column])

const program = (...lines: string[]): string => lines.join('\n')

/** `cfg` is held (mutated by `Object.assign`); the filter under test is line 4 */
const held = (call: string) =>
  scan(
    program(
      'async function f() {',
      "  const cfg = { ids: [1, 2], pair: ['id', 1], op: ['eq', 1] }",
      '  Object.assign(cfg, {})',
      `  await supabase.from('messages').select('id')${call}`,
      '}'
    )
  )

describe('a held spread in the value slot of a narrowing filter', () => {
  it.each([
    ['in', ".in('id', ...cfg.ids)", 'the value of `in`'],
    ['eq', ".eq('id', ...cfg.pair)", 'the value of `eq`'],
    ['is', ".is('id', ...cfg.pair)", 'the value of `is`'],
    ['not (the operator)', ".not('id', ...cfg.op)", 'the operator of `not`'],
    ['not (the value)', ".not('id', 'eq', ...cfg.pair)", 'the value of `not`'],
  ])('warns at the spread of %s', (_, call, what) => {
    const r = held(call)
    const column = `  await supabase.from('messages').select('id')`.length + call.indexOf('...') + 1
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([[4, column]])
    expect(r.coverage.find((c) => c.kind === 'escaped-builder')?.reason).toContain(what)
  })

  it('warns at the list for a held spread inside it', () => {
    const r = held(".in('id', [...cfg.ids])")
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([[4, 57]])
  })

  it('warns for a spread element of an array a const holds', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const cfg = { ids: [1, 2] }',
        '  Object.assign(cfg, {})',
        '  const list = [0, ...cfg.ids]',
        "  await supabase.from('messages').select('id').in('id', list)",
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r).map(([line]) => line)).toEqual([5])
  })

  it('warns once, at the first held spread, and reads no further operand', () => {
    const r = held(".not('id', ...cfg.op, ...cfg.pair)")
    expect(escaped(r)).toHaveLength(1)
  })
})

describe('a spread of a value nothing holds in the value slot', () => {
  const plain = (call: string) =>
    scan(
      program(
        'async function f() {',
        '  const ids = [1, 2]',
        "  await supabase.from('messages').select('id')" + call,
        '}'
      )
    )

  it.each([
    ['a plain local array', ".in('id', ...ids)"],
    ['a plain local array inside a list', ".in('id', [...ids])"],
    ['an array literal', ".in('id', ...[[1, 2]])"],
    ['the operator of not', ".not('id', ...['eq', 1])"],
  ])('stays quiet for %s', (_, call) => {
    const r = plain(call)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })
})
