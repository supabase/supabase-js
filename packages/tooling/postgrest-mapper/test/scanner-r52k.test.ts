import { FAILING_COVERAGE } from '../src'
import { inRange, rangesOf, variantsOf } from '../src/generate/requests'
import { scan } from './helpers'

// Round 52, the planning treatments of the keys of an rpc call (`argumentKeys`, `variantsOf`) of the function with two
// overloads, `(n int)` and the unnamed `(jsonb)`. Each treatment carries its own decision per key: sent, absent or
// varying. F4: a numeric key written `undefined`, a primitive copied out of an object that is no plain data and a key
// written `undefined` in such an object are each planned as written. F5: each held key is planned absent next to the
// keys that vary, within the budget. F2: an accessor of the argument object may add a key: a warning.

const FUNCTION = 'polymorphic_function_with_named_and_unnamed_jsonb'
const sig = (required: string[], optional: string[], body = false) => ({
  id: JSON.stringify([required, optional, body]),
  required,
  optional,
  body,
})
const OVERLOADS = [sig(['n'], []), sig([''], [], true)]

type Result = ReturnType<typeof scan>

const program = (...lines: string[]): string => lines.join('\n')

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)

// `b` and `g` are typed `number | undefined` where a strict consumer reads them, the others `number`
const PRELUDE = [
  'declare const supabase: any',
  'declare const b: number | undefined',
  'declare const c: number, d: number, e: number, f: number',
  'declare const g: number | undefined',
  'declare const h: number, i: number',
]

function plan(...body: string[]) {
  const r = scan(program(...PRELUDE, ...body))
  const target = r.selects.map((s) => s.target).find((t) => t.kind === 'f')
  if (target?.kind !== 'f') throw new Error('no rpc call was planned')
  const variants = variantsOf(target.keys, OVERLOADS, target.maybe)
  const sets = variants.map((v) => v.keys.join(','))
  const ranges = rangesOf(target.keys, OVERLOADS, target.maybe ?? [], target.method)
  // round 56: a key set is planned on its own or lies in a range of its overload (`rangesOf`)
  const covers = (keys: string): boolean =>
    sets.includes(keys) || ranges.some((range) => inRange(keys.split(','), range))
  return { r, target, covers }
}

const call = (args: string): string => `await supabase.rpc('${FUNCTION}', ${args})`

describe('F4: each planning treatment keeps its fixed and absent keys', () => {
  it('plans a numeric key written undefined as absent, and still warns for it', () => {
    const { r, covers, target } = plan(call('{ 0: undefined, b, c, d, e, f, g, h }'))
    expect(covers(['b', 'c', 'd', 'e', 'f', 'h'].join(','))).toBe(true)
    expect(target.maybe).toContain('0')
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([6])
  })

  it('plans a primitive copied out of an object with a method as sent, though it grades it as maybe-sent', () => {
    const { r, covers, target } = plan(
      "const config = { a: 1, describe() { return 'configuration' } }",
      call('{ a: config.a, b, c, d, e, f, g, h }')
    )
    expect(covers(['a', 'c', 'd', 'e', 'f', 'h'].join(','))).toBe(true)
    expect(target.maybe).toContain('a')
    expect(failing(r)).toEqual([])
  })

  it('plans a key written undefined in an object with a getter as absent', () => {
    const { r, covers, target } = plan(
      call('{ a: undefined, b, c, d, e, f, g, get h() { return 1 } }')
    )
    expect(covers(['c', 'd', 'e', 'f', 'h'].join(','))).toBe(true)
    expect(target.maybe).toContain('a')
    expect(failing(r)).toEqual([])
  })
})

describe('F5: each held key absent next to the keys that vary', () => {
  it('plans the set of the nine-field holder read three times', () => {
    const { covers } = plan(
      'const holder = { a: d, b, c }',
      call('{ a: holder.a, b: holder.b, c: holder.c, d, e, f, g, h, i }')
    )
    expect(covers(['a', 'c', 'd', 'e', 'f', 'h', 'i'].join(','))).toBe(true)
  })
})

describe('F2: an argument object with an accessor', () => {
  it('warns where the accessor may add a key, and keeps the planned sets', () => {
    const { r, covers } = plan(call('{ a: 1, b, c, d, e, f, g, get h() { return 1 } }'))
    expect(covers(['a', 'c', 'd', 'e', 'f', 'h'].join(','))).toBe(true)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([6])
  })

  it('warns for a getter that adds an optional key through a checked helper', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'function addExtra(o: { readonly n: number; extra?: number }) {',
        '  o.extra = 1',
        '}',
        'const args = {',
        '  get n(): number {',
        '    addExtra(this)',
        '    return 1',
        '  },',
        '}',
        'export async function load() {',
        `  return await supabase.rpc('${FUNCTION}', args)`,
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toContain(6)
  })

  it('stays quiet for an object of plain data (control)', () => {
    const r = scan(program('declare const supabase: any', call('{ n: 1 }')))
    expect(escaped(r)).toEqual([])
  })
})
