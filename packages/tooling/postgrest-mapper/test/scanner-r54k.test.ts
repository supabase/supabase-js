import { FAILING_COVERAGE, ModuleGraph, scanFiles } from '../src'
import { inRange, rangesOf, variantsOf } from '../src/generate/requests'
import { scan } from './helpers'

// Round 54, the planning treatments of the keys of an rpc call (`argumentKeys`, `variantsOf`) of the function with two
// overloads, `(n int)` and the unnamed `(jsonb)`. F5: what a resolver finds out about a value (the members a namespace
// or an import reaches, a `toJSON` a prototype inherits) warns, and never moves the key out of the treatment that plans a
// strict consumer's key set. F6: the held omissions charge the families no other treatment lists.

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
  'declare const h: number, i: number, j: number, k: number',
]

const FIELDS = program(
  'declare function read(): number | undefined',
  'const pair = { b: read(), g: read() }',
  'export const low = pair.b',
  'export const high = pair.g'
)

/** `app.ts` (the prelude, then `body`), scanned with `fields.ts` in the module graph, walked or not */
function plan(body: string[], walked = true) {
  const files = [
    { fileName: 'app.ts', sourceText: program(...PRELUDE, ...body) },
    { fileName: 'fields.ts', sourceText: FIELDS },
  ]
  const modules = new ModuleGraph()
  for (const f of files) modules.add(f.fileName, f.sourceText)
  const r = scanFiles(walked ? files : files.slice(0, 1), { modules })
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
const HOLDER = ['const holder = { a: c }', 'console.log(holder)']

describe('F5A: optional values a namespace or an import resolves, next to a held member', () => {
  it.each([
    [
      'a namespace member named by a constant key',
      ["import * as fields from './fields'", "const lo = 'low'", "const hi = 'high'"],
      'fields[lo]',
      'fields[hi]',
    ],
    [
      'a static namespace member',
      ["import * as fields from './fields'"],
      'fields.low',
      'fields.high',
    ],
    ['a named import', ["import { low, high } from './fields'"], 'low', 'high'],
  ])('plans the set that sends a and omits b and g for %s', (_what, imports, lo, hi) => {
    for (const walked of [true, false]) {
      const { r, covers } = plan(
        [...imports, ...HOLDER, call(`{ a: holder.a, b: ${lo}, c, d, e, f, g: ${hi}, h }`)],
        walked
      )
      expect(covers(['a', 'c', 'd', 'e', 'f', 'h'].join(','))).toBe(true)
      expect(failing(r)).toEqual([])
      // the holder is read again
      expect(escaped(r).length).toBeGreaterThan(0)
    }
  })
})

describe('F5B: a toJSON a prototype of a prototype holds', () => {
  it('plans the set that sends a while the held members b and g vary, and warns', () => {
    const { r, covers } = plan([
      'const pair = { b, g }',
      call(
        '{ a: { __proto__: { __proto__: { toJSON() { return 1 } } } }, b: pair.b, c, d, e, f, g: pair.g, h }'
      ),
    ])
    expect(covers(['a', 'c', 'd', 'e', 'f', 'h'].join(','))).toBe(true)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([7])
  })
})

describe('F6: the held omissions charge the families no other treatment lists', () => {
  it('plans the set that omits b and g next to an annotated held value', () => {
    const { r, covers } = plan([
      'const holder = { a: d, b, c, d }',
      'const hidden: { e: number } = { e }',
      'console.log(hidden)',
      call('{ a: holder.a, b: holder.b, c: holder.c, d: holder.d, e: hidden.e, f, g, h, i, j, k }'),
    ])
    expect(covers(['a', 'c', 'd', 'e', 'f', 'h', 'i', 'j', 'k'].join(','))).toBe(true)
    expect(failing(r)).toEqual([])
    expect(escaped(r).length).toBeGreaterThan(0)
  })
})
