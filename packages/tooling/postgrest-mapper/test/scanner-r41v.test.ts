import { FAILING_COVERAGE, scanFiles } from '../src'
import { scan, selects } from './helpers'

// Round 41, one provenance closure. A value is `changed` when ANY binding the scanner can read it through is held (an
// object or array that something else reads, exports or another file holds): every node of the expression is walked,
// whatever the shape that hides the source (a conditional, a spread, an alias, a computed member). What a key sends is
// read from the written shape only; evidence that a source is held adds a warning and never removes a candidate.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)

const program = (...lines: string[]): string => lines.join('\n')

/** `body` in an async function whose body starts on line 2 */
const inFunction = (body: string[], params = ''): Result =>
  scan(program(`async function f(${params}) {`, ...body.map((l) => `  ${l}`), '}'))

const targetOf = (r: Result, index = 0) => {
  const target = r.selects[index]?.target
  if (target?.kind !== 'f') throw new Error('expected a function target')
  return target
}

describe('F1: a conditional or a logical expression with a held part', () => {
  const held = ['const opts = { p: 1 }', 'Object.assign(opts, { p: undefined })']
  const call = (arg: string): Result =>
    scan(
      program(
        ...held,
        'async function f(enabled: boolean, late: number | undefined) {',
        `  return await supabase.rpc('s106_pick', { p: ${arg} }).limit(0).throwOnError()`,
        '}'
      )
    )

  it('warns at a conditional of a held member, and plans the key both ways (the witness)', () => {
    const r = call('enabled ? opts.p : 1')
    expect(escaped(r)).toEqual([4])
    expect(targetOf(r)).toMatchObject({ keys: ['p'], maybe: ['p'] })
  })

  it('keeps the absent-key candidate of a conditional that may be undefined (the witness)', () => {
    const r = call('enabled ? opts.p : undefined')
    expect(escaped(r)).toEqual([4])
    expect(targetOf(r)).toMatchObject({ keys: ['p'], maybe: ['p'] })
  })

  it('warns at a logical expression of a held member', () => {
    const r = call('late ?? opts.p')
    expect(escaped(r)).toEqual([4])
    expect(targetOf(r)).toMatchObject({ keys: ['p'], maybe: ['p'] })
  })

  // round 48 (F12): a held object-valued argument warns, a serialization hook may drop it; it is a key of the target still
  it('warns for an object-valued argument whose contents alone may change, a hook may drop it', () => {
    const r = scan(
      program(
        'const shared = { a: 1 }',
        'Object.assign(shared, { a: 2 })',
        "supabase.rpc('s106_pick', { config: shared })"
      )
    )
    expect(escaped(r)).toEqual([3])
    expect(targetOf(r)).toMatchObject({ keys: ['config'] })
    expect(targetOf(r).maybe).toBeUndefined()
  })
})

describe('F3: a held member plans the absent key, with the warning', () => {
  it('plans a member whose initializer may be undefined both ways (the witness)', () => {
    const r = scan(
      program(
        'async function load(p: number | undefined) {',
        '  const options = { p }',
        '  console.log(options)',
        "  return await supabase.rpc('s106_pick', { p: options.p })",
        '}'
      )
    )
    expect(escaped(r)).toEqual([4])
    expect(targetOf(r)).toMatchObject({ keys: ['p'], maybe: ['p'] })
  })
})

describe('F4: a held source reached without a member path of its own', () => {
  it('warns at an rpc name that a spread of a held object supplies (the witness)', () => {
    const r = scan(
      program(
        "const defaults = { fn: 'function_returning_set_of_rows' } as const",
        "Object.assign(defaults, { fn: 'function_returning_row' })",
        'const config = { ...defaults }',
        'async function f() {',
        '  return await supabase.rpc(config.fn).limit(0).throwOnError()',
        '}'
      )
    )
    expect(escaped(r)).toEqual([5])
    expect(failing(r)).toEqual([])
  })

  it('warns at a column that an alias of a member holds, where a computed key may replace it (the witness)', () => {
    const r = scan(
      program(
        "const key = { name: 'other' }",
        "key.name = 'col'",
        "const config = { col: 'message', [key.name]: 'id' }",
        'const col = config.col',
        'async function f() {',
        "  return await supabase.from('messages').select('id, actual:message').not(col, 'is', null).throwOnError()",
        '}'
      )
    )
    expect(escaped(r)).toEqual([6])
  })

  it('warns at a member that a constant key reads out of a held object (the witness)', () => {
    const r = scan(
      program(
        'const opts = { p: 1 }',
        'Object.assign(opts, { p: undefined })',
        "const k = 'p'",
        'async function f() {',
        "  return await supabase.rpc('s106_pick', { p: opts[k] }).limit(0).throwOnError()",
        '}'
      )
    )
    expect(escaped(r)).toEqual([5])
  })
})

describe('F5: a held column list', () => {
  it('warns at an array that something else reads (the witness)', () => {
    const r = inFunction([
      "const columns = ['id'] as const",
      "Object.assign(columns, { 0: 'message' })",
      "return await supabase.from('messages').select(columns)",
    ])
    expect(escaped(r)).toEqual([4])
    expect(selects(r)).toEqual(['r|*|messages|*'])
  })

  it('warns at an element that a held object supplies', () => {
    const r = inFunction([
      "const cfg = { col: 'id' }",
      "Object.assign(cfg, { col: 'message' })",
      "return await supabase.from('messages').select([cfg.col])",
    ])
    expect(escaped(r)).toEqual([4])
  })

  it('stays quiet for an inline array and for an array nothing else reads (control)', () => {
    const r = inFunction([
      "const columns = ['id'] as const",
      "const a = await supabase.from('messages').select(['id'])",
      "const b = await supabase.from('messages').select(columns)",
      'return [a, b]',
    ])
    expect(escaped(r)).toEqual([])
  })
})

describe('F9: a computed key the scanner cannot name still says whether anything is sent', () => {
  const rpc = (match: string, params = '') =>
    scan(
      program(
        `async function load(${params}) {`,
        "  const q = supabase.rpc('function_returning_row')",
        `  q.match(${match})`,
        '  return await q',
        '}'
      )
    )

  // the unresolved-operand diagnostic of the unnamed key is a policy of its own: only the widening is graded here
  // `false` for a definite finding, `true` for a partial one (the generator grades it by the key sets)
  const widening = (r: Result): boolean[] =>
    r.coverage.filter((c) => c.kind === 'discarded-widening').map((c) => c.partial === true)

  it('is no change when the value is undefined (the witness)', () => {
    expect(widening(rpc('{ [other()]: undefined }'))).toEqual([])
  })

  it('is a partial finding when the value may be undefined (the witness)', () => {
    expect(widening(rpc('{ [other()]: maybe }', 'maybe: string | undefined'))).toEqual([true])
  })

  it('is a definite finding when a value is sent (control)', () => {
    expect(widening(rpc('{ [other()]: 1 }'))).toEqual([false])
  })

  it('does not take a key that an unnamed key may replace for sent', () => {
    expect(widening(rpc('{ a: 1, [other()]: undefined }'))).toEqual([true])
  })
})

describe('F10: a flag that is written `true as const`', () => {
  it('discovers HEAD alone in a const object that is not as const (the witness)', () => {
    const r = scan(
      program(
        'const options = { head: true as const }',
        "supabase.rpc('function_returning_row', {}, options)"
      )
    )
    expect(selects(r)).toEqual(['f|*|function_returning_row():HEAD|*'])
  })

  it('still discovers both methods for a plain flag of a const object (control)', () => {
    const r = scan(
      program(
        'const options = { head: true }',
        "supabase.rpc('function_returning_row', {}, options)"
      )
    )
    expect(selects(r)).toEqual([
      'f|*|function_returning_row():HEAD|*',
      'f|*|function_returning_row():POST|*',
    ])
  })
})

describe('F12: a callable value is not sent', () => {
  it('plans an arrow function as a maybe-key, with a warning (the witness)', () => {
    const r = scan(
      program(
        "supabase.rpc('polymorphic_function_with_named_and_unnamed_jsonb', { n: 1, extra: () => 2 })"
      )
    )
    expect(targetOf(r)).toMatchObject({ keys: ['extra', 'n'], maybe: ['extra'] })
    expect(escaped(r)).toEqual([1])
  })

  it('plans a method as a maybe-key, with a warning', () => {
    const r = scan(
      program(
        "supabase.rpc('polymorphic_function_with_named_and_unnamed_jsonb', { n: 1, extra() { return 2 } })"
      )
    )
    // round 48 (scope2 D): an object with a method is no plain data, so no key of it is proven present (`isPlain`)
    expect(targetOf(r)).toMatchObject({ keys: ['extra', 'n'], maybe: ['extra', 'n'] })
    expect(escaped(r)).toEqual([1])
  })

  it('sends an alias of an array, an object and a template for sure (control)', () => {
    const r = scan(
      program(
        'const list = [1]',
        'function f(x: number) {',
        "  supabase.rpc('s106_pick', { a: list, b: { x }, d: `${x}` })",
        '}'
      )
    )
    expect(targetOf(r).keys).toEqual(['a', 'b', 'd'])
    expect(targetOf(r).maybe).toBeUndefined()
    expect(escaped(r)).toEqual([])
  })
})

describe('F13: the name of an option is proven only when it is written inline', () => {
  it('discovers every method for a key that a member names (the witness)', () => {
    const r = scan(
      program(
        "const field = { name: 'get' }",
        "const options = { [field.name]: true, count: 'exact' } as const",
        "supabase.rpc('function_returning_row', {}, options)"
      )
    )
    expect(selects(r)).toEqual([
      'f|*|function_returning_row():GET|*',
      'f|*|function_returning_row():HEAD|*',
      'f|*|function_returning_row():POST|*',
    ])
  })

  it('still proves a key written as a string literal (control)', () => {
    const r = scan(
      program(
        "const options = { ['get']: true, count: 'exact' } as const",
        "supabase.rpc('function_returning_row', {}, options)"
      )
    )
    expect(selects(r)).toEqual(['f|*|function_returning_row():GET|*'])
  })
})

describe('a computed key that reads its own object has no end', () => {
  it('names no key, and does not overflow the stack (the witness)', () => {
    for (const [declaration, call] of [
      ['const a = { [a.k]: 1, k: "x" }', "supabase.rpc('s106_pick', a)"],
      ['const a = { [a.k]: 1, k: "x" }', "supabase.rpc('s106_pick', { [a.k]: 1 })"],
      [
        'const o = { [o.head]: true, head: "head" }',
        "supabase.rpc('function_returning_row', {}, o)",
      ],
    ] as const) {
      expect(() => scan(program(declaration, call))).not.toThrow()
    }
  })
})

describe('quiet controls: nothing contradicts what is written', () => {
  it('stays quiet for a member of a parameter', () => {
    const r = scan(
      program(
        'async function load(user: { id: number }) {',
        "  return await supabase.rpc('s106_pick', { p: user.id })",
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
    expect(targetOf(r)).toMatchObject({ keys: ['p'], maybe: ['p'] })
  })

  it('stays quiet for a member of an object nothing else reads, and proves it sent', () => {
    const r = scan(program('const opts = { p: 1 }', "supabase.rpc('s106_pick', { p: opts.p })"))
    expect(escaped(r)).toEqual([])
    expect(targetOf(r)).toMatchObject({ keys: ['p'] })
    expect(targetOf(r).maybe).toBeUndefined()
  })

  it('stays quiet for a primitive another file exports', () => {
    const r = scanFiles([
      {
        fileName: 'app.ts',
        sourceText: program("import { P } from './inputs'", "supabase.rpc('f', { p: P })"),
      },
      { fileName: 'inputs.ts', sourceText: 'export const P = 1' },
    ])
    expect(escaped(r)).toEqual([])
    expect(selects(r)).toEqual(['f|*|f(p):POST|*'])
  })

  it('stays quiet for a primitive the file exports', () => {
    const r = scan(program('export const P = 1', "supabase.rpc('f', { p: P })"))
    expect(escaped(r)).toEqual([])
    expect(selects(r)).toEqual(['f|*|f(p):POST|*'])
  })

  it('stays quiet for a literal match', () => {
    const r = inFunction([
      "const q = supabase.from('messages').select('id, channels(id)')",
      'q.match({ id: 1 })',
      'return await q',
    ])
    expect(escaped(r)).toEqual([])
  })
})
