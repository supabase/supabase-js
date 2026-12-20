import { FAILING_COVERAGE } from '../src'
import { inRange, rangesOf, variantsOf } from '../src/generate/requests'
import { scan } from './helpers'

// Round 50, the key sets of an rpc call (`argumentKeys`, `variantsOf`) of the function with two overloads, `(n int)` and
// the unnamed `(jsonb)`. F2: a key set a strict consumer reads that an earlier treatment planned stays planned, whatever the
// object proof withholds (a getter, a prototype setter) and wherever the held keys come from. F7: the treatments added for
// it are bounded. F6: a numeric own key is a key of the request the consumer's types do not name, both are planned and the
// use warns. F9: a visible serialization hook or function behind a prototype setter or a conditional is a warning.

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
  'declare const h: number',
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
  return { r, target, covers, count: variants.length }
}

const call = (args: string): string => `await supabase.rpc('${FUNCTION}', ${args})`

describe('F2: the sets a strict consumer reads that an earlier treatment planned', () => {
  // the consumer's key set when `b` and `g` are absent
  const STRICT = ['a', 'c', 'd', 'e', 'f', 'h']
  const ALL = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']

  it('plans the set that sends one of three held keys (annotated holder, base fbd5acfa)', () => {
    const { covers } = plan(
      'const holder = { a: c }',
      'console.log(holder)',
      'const hidden: { b: number | undefined; g: number | undefined } = { b, g }',
      call('{ a: holder.a, b: hidden.b, c, d, e, f, g: hidden.g, h }')
    )
    expect(covers(STRICT.join(','))).toBe(true)
  })

  it('plans it for an object with a getter, whose fixed data property stays fixed', () => {
    const { covers, target } = plan(call('{ a: 1, b, c, d, e, f, g, get h() { return 1 } }'))
    expect(covers(STRICT.join(','))).toBe(true)
    // the object proves nothing, so it grades every key as maybe-sent, and every set of them is in the call's interval
    expect(target.maybe).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])
    expect(covers(ALL.join(','))).toBe(true)
  })

  it('plans it for an object with a prototype setter, and keeps the prototype key', () => {
    const { covers, target } = plan(call('{ __proto__: null, a: 1, b, c, d, e: 1, f, g, h }'))
    expect(covers(['__proto__', ...STRICT].join(','))).toBe(true)
    expect(target.maybe).toEqual(['__proto__', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])
    expect(covers(['__proto__', ...ALL].join(','))).toBe(true)
  })

  it('plans an object with a method like one with a getter (control)', () => {
    const { covers } = plan(call('{ a: 1, b, c, d, e, f, g, h() { return 1 } }'))
    // the types name the method, the request never sends it: the keys of a strict consumer with `h` are planned
    expect(covers(STRICT.join(','))).toBe(true)
  })

  // the witnesses of round 48 (F4, F5): they stay planned
  it.each([
    [
      'an annotated holder',
      'const holder: { a: number } = { a: c }\nconsole.log(holder)',
      'holder.a',
    ],
    ['an unannotated holder', 'const holder = { a: c }\nconsole.log(holder)', 'holder.a'],
  ])('keeps the set of the held key of %s', (_what, before, a) => {
    const { covers } = plan(before, call(`{ a: ${a}, b, c, d, e, f, g, h }`))
    expect(covers(STRICT.join(','))).toBe(true)
  })

  it('keeps the set that sends one of two held keys that are read through an alias', () => {
    const { covers } = plan(
      'const holder: { a: number } = { a: c }',
      'console.log(holder)',
      'const hidden: { b: number | undefined } = { b }',
      'console.log(hidden)',
      'const value = hidden.b',
      call('{ a: holder.a, b: value, c, d, e, f, g, h }')
    )
    expect(covers(STRICT.join(','))).toBe(true)
  })

  it('keeps the prototype key fixed at the bound', () => {
    const { covers } = plan(call('{ __proto__: null, b, c, d, e, f, g, h }'))
    expect(covers(['__proto__', 'c', 'd', 'e', 'f', 'h'].join(','))).toBe(true)
  })
})

describe('F7: the treatments are bounded', () => {
  // six ordinary parameters and fifteen fields read out of one reused object, all number-valued
  const FIELDS = 'ghijklmnopqrstu'.split('')
  const ALL = ['a', 'b', 'c', 'd', 'e', 'f', ...FIELDS]
  const witness = () =>
    plan(
      'declare const a: number',
      `function use(${FIELDS.map((k) => `${k}: number`).join(', ')}) {`,
      `  const holder = { ${FIELDS.join(', ')} }`,
      '  console.log(holder)',
      `  ${call(`{ a, b, c, d, e, f, ${FIELDS.map((k) => `${k}: holder.${k}`).join(', ')} }`)}`,
      '}'
    )

  it('plans the set of all twenty-one keys with a bounded number of sets', () => {
    const { covers, count, target } = witness()
    expect(target.maybe).toHaveLength(21)
    expect(covers(ALL.join(','))).toBe(true)
    // round 56: past the bound the body fallback's interval is one range, so only the set as written and `{n}` (the
    // one key set of `(n)`, a field) are planned on their own
    expect(count).toBe(2)
  })
})

describe('F6: a numeric own key', () => {
  it('plans the key sets with and without it, and warns where the types do not name it', () => {
    const r = scan(
      program('declare const supabase: any', 'const args = { n: 1, 0: 2 }', call('args'))
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([2])
    expect(r.selects.map((s) => s.target).find((t) => t.kind === 'f')).toMatchObject({
      keys: ['0', 'n'],
      maybe: ['0'],
    })
  })

  it('is quiet for a key written as a string, which the types name (control)', () => {
    const r = scan(
      program('declare const supabase: any', "const args = { n: 1, '0': 2 }", call('args'))
    )
    expect(escaped(r)).toEqual([])
    const target = r.selects.map((s) => s.target).find((t) => t.kind === 'f')
    expect(target).toMatchObject({ keys: ['0', 'n'] })
    expect(target?.kind === 'f' ? (target.maybe ?? []) : null).toEqual([])
  })
})

describe('F9: a serialization hook or a function that a value may hold', () => {
  const rpc = (value: string): Result =>
    scan(
      program(
        'declare const supabase: any',
        'declare const enabled: boolean',
        call(`{ n: 1, extra: ${value} }`)
      )
    )

  it.each([
    ['a prototype setter that holds a toJSON', '{ __proto__: { toJSON() { return undefined } } }'],
    ['a function among the alternatives of a conditional', 'enabled ? () => 1 : 2'],
    ['a function behind a logical operator', 'enabled && (() => 1)'],
    ['a nested alternative', '{ nested: 1, ...(enabled ? { toJSON: () => 1 } : {}) }'],
  ])('warns for %s', (_what, value) => {
    const r = rpc(value)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
  })

  it.each([
    ['a prototype without a hook', '{ __proto__: { value: 1 } }'],
    ['a conditional of two values', 'enabled ? 1 : 2'],
    ['a prototype setter that a spread does not copy', '{ ...{ __proto__: { toJSON() {} } } }'],
  ])('stays quiet for %s (control)', (_what, value) => {
    expect(escaped(rpc(value))).toEqual([])
  })
})
