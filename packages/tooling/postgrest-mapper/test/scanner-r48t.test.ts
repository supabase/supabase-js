import { FAILING_COVERAGE, scanFiles } from '../src'
import { scan } from './helpers'

// Round 48, trust boundary (scope consultation 2). The consumer is as sound as TypeScript's view of the request: a write
// TypeScript does not check is out of scope. A narrower proof needs positive evidence, so:
// - D (F9 narrowed): an object literal with a getter, a setter, a method or a colon-form `__proto__` proves nothing, as
//   one read of its name is no longer one read of its value;
// - F11: a switch discriminant is read in the enclosing scope, not in the scope of the declarations of its cases;
// - F12 (first half): an anonymous default-exported function or class is a callable the request drops.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)

const program = (...lines: string[]): string => lines.join('\n')

const targetOf = (r: Result, index = 0) => {
  const target = r.selects[index]?.target
  if (target?.kind !== 'f') throw new Error('expected a function target')
  return target
}

describe('D: an object with an accessor, a method or a prototype setter is no proof', () => {
  /** A once-read `options` whose `head: true` the scanner proves when the object is plain; the discarded `csv()` is exempt then */
  const witness = (options: string): Result =>
    scan(
      program(
        'async function load() {',
        `  const options = ${options}`,
        "  const q = supabase.rpc('s106_pick', { p: 1 }, options)",
        '  q.csv()',
        '  return await q',
        '}'
      )
    )

  it('warns at the getter that changes `head` between two reads (the witness)', () => {
    const r = witness('{ head: true, get get() { this.head = false; return true } }')
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
  })

  it.each([
    ['a setter', '{ head: true, set other(v: number) {} }'],
    ['a method', '{ head: true, toString() { return "" } }'],
    ['a colon-form __proto__', '{ __proto__: { x: 1 }, head: true }'],
    ['a getter of another key', '{ head: true, get other() { return 1 } }'],
  ])('warns where the object has %s', (_name, options) => {
    const r = witness(options)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
  })

  it('keeps a plain object exempt (control)', () => {
    const r = witness('{ head: true }')
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })

  it('does not prove a direct member of an object with an accessor', () => {
    const r = scan(
      program(
        'async function load() {',
        '  const cfg = { head: true, get other() { return 1 } }',
        "  const q = supabase.rpc('s106_pick', { p: 1 }, { head: cfg.head })",
        '  q.csv()',
        '  return await q',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
  })
})

describe('F11: a switch discriminant is read in the enclosing scope', () => {
  it('counts the write of the discriminant against the outer declaration (the witness)', () => {
    const r = scan(
      program(
        'async function load() {',
        '  const opts = { head: true }',
        '  switch (opts.head = false) {',
        '    default:',
        '      const opts = { head: true }',
        '      console.log(opts)',
        '  }',
        "  const q = supabase.rpc('s106_pick', { p: 1 }, opts)",
        '  q.csv()',
        '  return await q',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([8])
  })

  it('keeps a declaration of a case in the scope of the cases (control)', () => {
    const r = scan(
      program(
        'async function load(n: number) {',
        '  switch (n) {',
        '    default: {',
        '      const options = { head: true }',
        "      const q = supabase.rpc('s106_pick', { p: 1 }, options)",
        '      q.csv()',
        '      return await q',
        '    }',
        '  }',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })
})

describe('F12: an anonymous default export is a callable', () => {
  const rpc =
    "  return await supabase.rpc('polymorphic_function_with_named_and_unnamed_jsonb', { n: 1, extra })"

  it.each([
    ['a function', 'export default function () { return 1 }'],
    ['a class', 'export default class {}'],
  ])('warns at an imported anonymous default %s', (_name, helper) => {
    const r = scanFiles([
      {
        fileName: 'app.ts',
        sourceText: program("import extra from './helper'", 'async function f() {', rpc, '}'),
      },
      { fileName: 'helper.ts', sourceText: helper },
    ])
    expect(escaped(r).filter((l) => l === 3)).toEqual([3])
    expect(targetOf(r)).toMatchObject({ keys: ['extra', 'n'], maybe: ['extra'] })
  })

  it('keeps an imported default value quiet (control)', () => {
    const r = scanFiles([
      {
        fileName: 'app.ts',
        sourceText: program("import extra from './helper'", 'async function f() {', rpc, '}'),
      },
      { fileName: 'helper.ts', sourceText: 'export default 2' },
    ])
    expect(targetOf(r)).toMatchObject({ keys: ['extra', 'n'] })
  })
})
