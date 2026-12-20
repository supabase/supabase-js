import { FAILING_COVERAGE } from '../src'
import { operands, scan } from './helpers'

// Round 45. F10: a bare builder declared below the function that consumes it holds a name that took effect before the
// request was made, so the request made from it is a warned one wherever the consuming code stands in the file. F11: the
// colon-form `__proto__` names no own key, and is no reason to lose the keys the object does have.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)

const program = (...lines: string[]): string => lines.join('\n')

describe('F10: a held name of a builder declared below its consumer', () => {
  const HELD = ['const cfg = { table: "users" } as const', 'console.log(cfg)']

  it('warns at the defining name, and the request made from it is no failure (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'async function load(columns: string) {',
        '  return await base.select(columns)',
        '}',
        ...HELD,
        'const base = supabase.from(cfg.table)',
        "await load('username')"
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([7])
  })

  it('does the same for the request made through a function declared below', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        ...HELD,
        'const base = supabase.from(cfg.table)',
        "await load('username')",
        'async function load(columns: string) {',
        '  return await base.select(columns)',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it('keeps a failure for a select that is not the request of the held name (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'async function load(columns: string) {',
        "  return await supabase.from('channels').select(columns)",
        '}',
        ...HELD,
        'const base = supabase.from(cfg.table)',
        "await base.select('username')"
      )
    )
    expect(failing(r)).toEqual([['unresolved-select', 3]])
  })
})

describe('F11: the colon-form __proto__ among the keys of an object', () => {
  it('reads the operands of match from its own keys', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "await supabase.from('users').select('username').match({ __proto__: null, id: 1 })"
      )
    )
    expect(failing(r)).toEqual([])
    expect(operands(r)).toEqual(['r|*|users|username|id'])
  })
})
