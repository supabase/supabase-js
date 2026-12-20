import { FAILING_COVERAGE } from '../src'
import { operands, scan, selects } from './helpers'

// Round 39, one rule for the evidence that a value was held: it dominates. A value is `changed` when ANY binding it was
// reached through is held (an object read again, exported, or another file's): every member base on the way, and every
// alias of an object, whatever the value ends at (a primitive, an object, a parameter). The scanner reads every user
// value through `classify`, so a `changed` one warns wherever the consumer's assumptions rest on it (`escaped-builder`),
// never a finding; a value nothing contradicts (a parameter, a call, a member of an object nothing else reads) stays
// quiet.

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

describe('F1: an alias of an object that a member read reached', () => {
  it('warns at a match object that a shared alias of a member holds (the witness)', () => {
    const r = inFunction([
      'const config = { filters: {} }',
      'const filters = config.filters',
      "Object.assign(filters, { 'channels.id': -1 })",
      "const q = supabase.from('messages').select('id, channels(id)')",
      'q.match(filters)',
      'return await q.throwOnError()',
    ])
    expect(escaped(r)).toEqual([6])
    expect(failing(r)).toEqual([])
  })

  it('warns at select options that a shared alias of a member holds (the witness)', () => {
    const r = inFunction([
      "const config = { options: { count: 'exact' as const } }",
      'const options = config.options',
      'Object.assign(options, { head: true })',
      "return await supabase.from('messages').select('id', options).throwOnError()",
    ])
    expect(escaped(r)).toEqual([5])
    expect(failing(r)).toEqual([])
  })

  it('warns through an alias of an alias, and when the member base is read again too', () => {
    const r = inFunction([
      'const config = { filters: {} }',
      'const a = config.filters',
      'const b = a',
      "Object.assign(b, { 'channels.id': -1 })",
      "const q = supabase.from('messages').select('id, channels(id)')",
      'q.match(a)',
      'return await q.throwOnError()',
    ])
    expect(escaped(r)).toEqual([7])
  })

  it('stays quiet for the member object nothing else reads (control)', () => {
    const r = inFunction([
      'const config = { filters: {} }',
      'const filters = config.filters',
      "const q = supabase.from('messages').select('id, channels(id)')",
      'q.match(filters)',
      'return await q.throwOnError()',
    ])
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toEqual([])
  })

  it('stays quiet for a primitive that a shared alias holds (control)', () => {
    const r = inFunction([
      "const column = 'id'",
      "const q = supabase.from('messages').select('id, channels(id)')",
      'q.eq(column, 1)',
      'q.eq(column, 2)',
      'return await q.throwOnError()',
    ])
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toEqual([])
  })
})

describe('F2: a property lookup is proof only inside the plain grammar', () => {
  it('warns at a member whose name a computed key of a held object may replace (the witness)', () => {
    const r = scan(
      program(
        "const key = { name: 'other' }",
        "key.name = 'col'",
        "const config = { col: 'id', [key.name]: 'channels.id' }",
        'async function f() {',
        "  const q = supabase.from('messages').select('id, channels(id)')",
        '  q.eq(config.col, -1)',
        '  return await q',
        '}'
      )
    )
    expect(escaped(r)).toEqual([6])
    expect(failing(r)).toEqual([])
  })

  it('warns when the computed key is a template of a held member', () => {
    const r = scan(
      program(
        "const key = { name: 'other' }",
        "key.name = 'col'",
        "const config = { col: 'id', [`${key.name}`]: 'channels.id' }",
        'async function f() {',
        "  const q = supabase.from('messages').select('id, channels(id)')",
        '  q.eq(config.col, -1)',
        '  return await q',
        '}'
      )
    )
    expect(escaped(r)).toEqual([6])
    expect(failing(r)).toEqual([])
  })

  it('stays quiet for a computed key that is a string literal (control)', () => {
    const r = scan(
      program(
        "const config = { col: 'id', ['other']: 'channels.id' }",
        'async function f() {',
        "  const q = supabase.from('messages').select('id, channels(id)')",
        '  q.eq(config.col, -1)',
        '  return await q',
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toEqual([])
  })

  it('stays quiet when a plain write follows the computed key: the last write wins (control)', () => {
    const r = scan(
      program(
        "const key = { name: 'other' }",
        "key.name = 'col'",
        "const config = { [key.name]: 'channels.id', col: 'id' }",
        'async function f() {',
        "  const q = supabase.from('messages').select('id, channels(id)')",
        '  q.eq(config.col, -1)',
        '  return await q',
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toEqual([])
  })

  it('warns at an rpc key that a template of a held member names', () => {
    const r = scan(
      program(
        "const cfg = { name: 'p' }",
        "Object.assign(cfg, { name: 'q' })",
        'async function f() {',
        "  return await supabase.rpc('s106_pick', { [`${cfg.name}`]: 1 })",
        '}'
      )
    )
    expect(escaped(r)).toEqual([4])
  })
})

describe('F3: a parameter in a held object', () => {
  it('warns at a member whose initializer is a parameter (the witness)', () => {
    const r = scan(
      program(
        'async function load(p: number) {',
        '  const options = { p }',
        '  Object.assign(options, { p: undefined })',
        "  return await supabase.rpc('s106_pick', { p: options.p }).limit(0).throwOnError()",
        '}'
      )
    )
    expect(escaped(r)).toEqual([4])
    expect(failing(r)).toEqual([])
  })

  it('stays quiet for a parameter that nothing else holds (control)', () => {
    const r = scan(
      program(
        'async function load(user: { id: number }, p: number) {',
        "  const a = await supabase.rpc('s106_pick', { p: user.id }).limit(0).throwOnError()",
        '  const options = { p }',
        "  const b = await supabase.rpc('s106_pick', { p: options.p }).limit(0).throwOnError()",
        '  return [a, b]',
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toEqual([])
    // both calls plan the one key as a maybe-key: a parameter may hold `undefined`
    expect(r.selects.length).toBeGreaterThan(0)
    for (const s of r.selects) expect(s.target).toMatchObject({ keys: ['p'], maybe: ['p'] })
  })

  it('stays quiet for a call result that is read twice (control)', () => {
    const r = scan(
      program(
        'async function load() {',
        '  const user = await getUser()',
        '  console.log(user)',
        "  return await supabase.rpc('s106_pick', { p: user.id }).limit(0).throwOnError()",
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toEqual([])
  })

  it('plans an originally undefined property of a held object absent, with a warning', () => {
    const r = scan(
      program(
        'const cfg = { p: undefined }',
        'Object.assign(cfg, { p: 1 })',
        'async function f() {',
        "  return await supabase.rpc('s106_pick', { p: cfg.p }).throwOnError()",
        '}'
      )
    )
    expect(escaped(r)).toEqual([4])
    expect(targetOf(r).keys).toEqual([])
  })
})

describe('F4: a changed name or a narrowing operand is a warning, with no embed in the select', () => {
  it('warns at an rpc name a held object changed (the witness)', () => {
    const r = inFunction([
      "const config = { fn: 'function_returning_set_of_rows' as const }",
      "Object.assign(config, { fn: 'function_returning_row' })",
      'return await supabase.rpc(config.fn).limit(0).throwOnError()',
    ])
    expect(escaped(r)).toEqual([4])
    expect(failing(r)).toEqual([])
  })

  it('stays quiet for an rpc name nothing else holds (control)', () => {
    const r = inFunction(
      [
        "const config = { fn: 'function_returning_set_of_rows' as const }",
        'const a = await supabase.rpc(config.fn).limit(0).throwOnError()',
        'const b = await supabase.rpc(name).limit(0).throwOnError()',
        'return [a, b]',
      ],
      'name: string'
    )
    expect(escaped(r)).toEqual([])
  })

  it('warns at a root column the consumer narrows on, that a held object changed (the witness)', () => {
    const r = inFunction([
      "const config = { col: 'message' as const }",
      "Object.assign(config, { col: 'id' })",
      "return await supabase.from('messages').select('id, actual:message').not(config.col, 'is', null).throwOnError()",
    ])
    expect(escaped(r)).toEqual([4])
    expect(failing(r)).toEqual([])
  })

  it.each(['eq(config.col, 1)', 'is(config.col, null)', 'in(config.col, [1])'])(
    'warns at the column of %s',
    (call) => {
      const r = inFunction([
        "const config = { col: 'message' as const }",
        "Object.assign(config, { col: 'id' })",
        `return await supabase.from('messages').select('id, actual:message').${call}.throwOnError()`,
      ])
      expect(escaped(r)).toEqual([4])
    }
  )

  // round 64 (scope4 §3): the consumer looks up the column of a filter that narrows nothing too
  it('warns at the held column of a discarded ordinary root filter that narrows nothing', () => {
    const r = inFunction([
      "const config = { col: 'message' as const }",
      "Object.assign(config, { col: 'id' })",
      "const q = supabase.from('messages').select('id, actual:message')",
      "q.neq(config.col, 'x')",
      'return await q.throwOnError()',
    ])
    expect(escaped(r)).toEqual([5])
    expect(failing(r)).toEqual([])
    // the column as written is still planned for the strict lookup
    expect(operands(r)).toContain('r|*|messages|id, actual:message|message')
  })

  it('stays quiet for a parameter column and for a column nothing else holds (control)', () => {
    const r = inFunction(
      [
        "const config = { col: 'message' as const }",
        "const a = await supabase.from('messages').select('id, actual:message').not(config.col, 'is', null).throwOnError()",
        "const b = await supabase.from('messages').select('id, actual:message').not(by, 'is', null).throwOnError()",
        'return [a, b]',
      ],
      'by: string'
    )
    expect(escaped(r)).toEqual([])
  })
})

describe('F6: a whole argument that is a proven undefined', () => {
  it('selects the star for an alias of undefined (the witness)', () => {
    const r = inFunction([
      'const columns = undefined',
      "return await supabase.from('messages').select(columns)",
    ])
    expect(selects(r)).toEqual(['r|*|messages|*'])
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })

  it('does not warn at the arguments and options of an rpc call that are undefined aliases', () => {
    const r = inFunction([
      'const args = undefined',
      'const options = undefined',
      "return await supabase.rpc('s106_pick', args, options)",
    ])
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toEqual([])
    expect(targetOf(r)).toMatchObject({ keys: [], method: 'POST' })
  })

  it('does not warn at select options and a referencedTable that are undefined aliases', () => {
    const r = inFunction([
      'const options = undefined',
      "const q = supabase.from('messages').select('id, channels(id)', options)",
      'q.limit(1, options)',
      'return await q.throwOnError()',
    ])
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toEqual([])
  })

  it('does not prove an undefined that another file or a shadowing binding holds (control)', () => {
    const r = scan(
      program(
        'async function f(undefined: string) {',
        "  return await supabase.from('messages').select(undefined)",
        '}'
      )
    )
    expect(failing(r).map(([kind]) => kind)).toEqual(['unresolved-select'])
  })
})

describe('F7: a value behind an assertion is not proof', () => {
  it('warns at a column that `as string` hides, where the select has an embed (the witness)', () => {
    const r = inFunction([
      "return await supabase.from('messages').select('id, channels(id)').eq('id' as string, 1)",
    ])
    expect(escaped(r)).toEqual([2])
    expect(failing(r)).toEqual([])
  })

  it('warns at a header name that `as string` hides', () => {
    const r = inFunction([
      "const q = supabase.rpc('function_returning_row')",
      "await q.setHeader('x-trace' as string, '1')",
    ])
    expect(escaped(r)).toEqual([3])
  })

  it('stays quiet for a constant header name, and reads `as const` through (control)', () => {
    const r = inFunction([
      "const q = supabase.rpc('function_returning_row')",
      "await q.setHeader('x-trace' as const, '1')",
    ])
    expect(escaped(r)).toEqual([])
  })
})

describe('F11: presence is what is written, whatever the value proves', () => {
  const ARGS = [
    'b: number | undefined',
    'c: number',
    'd: number',
    'e: number',
    'f: number',
    'g: number | undefined',
    'h: number',
  ]

  it('sends a key written with an array for sure, the parameters vary (the witness)', () => {
    const r = scan(
      program(
        `function f(${ARGS.join(', ')}) {`,
        "  supabase.rpc('polymorphic_function_with_named_and_unnamed_jsonb', { a: [1], b, c, d, e, f, g, h })",
        '}'
      )
    )
    const target = targetOf(r)
    expect(target.keys).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])
    expect(target.maybe).toEqual(['b', 'c', 'd', 'e', 'f', 'g', 'h'])
  })

  // round 41 (F12): a function is dropped by the serialization, so it is no key that is sent for sure (scanner-r41v)
  it('sends an alias of an array, an object and a template for sure', () => {
    const r = scan(
      program(
        'const list = [1]',
        'function f(x: number) {',
        "  supabase.rpc('s106_pick', { a: list, b: { x }, d: `${x}`, e: x + 1, g: -x, h: new Date() })",
        '}'
      )
    )
    const target = targetOf(r)
    expect(target.keys).toEqual(['a', 'b', 'd', 'e', 'g', 'h'])
    expect(target.maybe).toBeUndefined()
  })

  it('leaves a key maybe when its initializer may be undefined (control)', () => {
    const r = scan(
      program(
        'async function f(p: number | undefined, q: { id?: number }) {',
        "  supabase.rpc('s106_pick', { a: p, b: q.id, c: await load(), d: p ?? undefined, e: p ? 1 : undefined, g: load(), h: p as number })",
        '}'
      )
    )
    const target = targetOf(r)
    expect(target.keys).toEqual(['a', 'b', 'c', 'd', 'e', 'g', 'h'])
    expect(target.maybe).toEqual(['a', 'b', 'c', 'd', 'e', 'g', 'h'])
  })
})
