import { FAILING_COVERAGE } from '../src'
import { scan, selects } from './helpers'

// Round 38, one provenance rule for every value the scanner reads. A value is `literal` when it is written inline or
// reached through unannotated, unexported, same-file consts the program reads once (members of object literals
// included): then it is proof. It is `opaque` when the scanner cannot see it (a parameter, a call, a `let`): nothing
// contradicts the static type and it is quiet. It is `changed` when it is reached through an object that something
// else may have changed since it was written: the scanner plans the candidate the static type gives and warns
// (`escaped-builder`), never a finding.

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

describe('F2: a value read through a member of an object that may have changed', () => {
  it('warns at the value of a fully chained request (the witness)', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const opts = { p: 1 }',
        '  Object.assign(opts, { p: undefined })',
        "  const { data } = await supabase.rpc('s106_pick', { p: opts.p }).limit(0).throwOnError()",
        '  return data',
        '}'
      )
    )
    expect(escaped(r)).toEqual([4])
    expect(failing(r)).toEqual([])
    // the static type of `opts.p` is a number: the consumer takes `p` for a key that is sent
    expect(targetOf(r)).toMatchObject({ keys: ['p'] })
    expect(targetOf(r).maybe).toBeUndefined()
  })

  it('warns at the value of a request that is awaited later', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const opts = { p: 1 }',
        '  Object.assign(opts, { p: undefined })',
        "  const q = supabase.rpc('s106_pick', { p: opts.p })",
        '  q.limit(0)',
        '  await q',
        '}'
      )
    )
    expect(escaped(r)).toEqual([4])
    expect(failing(r)).toEqual([])
  })
})

describe('F3: a member of an object nothing else reads is proof', () => {
  it('is a sure key: the round-35 witness leaves no maybe-key for the discarded limit to grade', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const opts = { p: 1 }',
        "  const q = supabase.rpc('s106_pick', { p: opts.p })",
        '  q.limit(1)',
        '  await q',
        '}'
      )
    )
    expect(targetOf(r)).toMatchObject({ keys: ['p'] })
    expect(targetOf(r).maybe).toBeUndefined()
    expect(escaped(r)).toEqual([])
    const entries = r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind))
    expect(entries.map((c) => c.location.line)).toEqual([4])
    for (const entry of entries) {
      expect(entry.rpc).toBeDefined()
      expect(entry.rpc!.every((t) => t.maybe === undefined && t.keys?.join() === 'p')).toBe(true)
    }
  })

  it('is a sure key for the stale use of the limit result as well', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const opts = { p: 1 }',
        "  const q = supabase.rpc('s106_pick', { p: opts.p })",
        '  const limited = q.limit(1)',
        '  await q',
        '  return limited',
        '}'
      )
    )
    expect(targetOf(r).maybe).toBeUndefined()
    const entries = r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind))
    expect(entries.length).toBeGreaterThan(0)
    for (const entry of entries) {
      expect(entry.rpc!.every((t) => t.maybe === undefined && t.keys?.join() === 'p')).toBe(true)
    }
  })

  it('is an absent key when the member is undefined: the match sends nothing', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const source = { username: undefined }',
        "  const q = supabase.rpc('function_returning_row')",
        '  q.match({ username: source.username })',
        '  await q',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })

  it('is no filter of an embed when the member is undefined', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const source = { id: undefined }',
        "  const q = supabase.from('messages').select('id, channels(id)')",
        "  q.match({ 'channels.id': source.id })",
        '  await q',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })

  it('stays a maybe-key, quiet, for a value a parameter holds', () => {
    const r = scan(
      program(
        'async function f(user: { id: number }) {',
        "  const q = supabase.rpc('s106_pick', { p: user.id })",
        '  q.limit(1)',
        '  await q',
        '}'
      )
    )
    expect(targetOf(r)).toMatchObject({ keys: ['p'], maybe: ['p'] })
    expect(escaped(r)).toEqual([])
    // the scanner grades what it knows: the generator decides the finding is a warning (round 38, B)
    expect(failing(r)).toEqual([['discarded-widening', 3]])
  })

  it('does not take a primitive for an object that may have changed, nor a container for an unstable argument', () => {
    const r = scan(
      program(
        'const one = 1',
        'const payload = { x: 1 }',
        'use(one, payload)',
        "supabase.rpc('s106_pick', { p: one, data: payload })"
      )
    )
    expect(targetOf(r)).toMatchObject({ keys: ['data', 'p'] })
    expect(targetOf(r).maybe).toBeUndefined()
    // round 48 (F12): the held object (`data: payload`) warns, a serialization hook may drop it; the primitive does not
    expect(escaped(r)).toEqual([4])
  })
})

describe('F4: computed keys and followed undefined follow the same rule', () => {
  it('warns at a computed argument key that an object which may have changed names', () => {
    const r = scan(
      program(
        'async function f() {',
        "  const key = { name: 'p' }",
        "  Object.assign(key, { name: 'q' })",
        "  await supabase.rpc('f', { [key.name]: 1 })",
        '}'
      )
    )
    expect(escaped(r)).toEqual([4])
    expect(targetOf(r)).toMatchObject({ keys: ['p'] })
  })

  it('reads a computed argument key that nothing else reads', () => {
    const r = scan(
      program(
        'async function f() {',
        "  const key = { name: 'p' }",
        "  await supabase.rpc('f', { [key.name]: 1 })",
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
    expect(targetOf(r)).toMatchObject({ keys: ['p'] })
  })

  it('warns at a computed option name that an object which may have changed names (the witness)', () => {
    const r = scan(
      program(
        'async function f() {',
        "  const key = { name: 'get' as const }",
        "  Object.assign(key, { name: 'head' })",
        "  await supabase.rpc('f', {}, { [key.name]: true }).throwOnError()",
        '}'
      )
    )
    expect(escaped(r)).toEqual([4])
    // round 39 (F2): a computed key that a held object names may replace `get` or `head`, so no method is proven
    expect(selects(r)).toEqual(['f|*|f():GET|*', 'f|*|f():HEAD|*', 'f|*|f():POST|*'])
  })

  // round 41 (F13): an option name is proven only when it is written inline, so a name that a member supplies is not
  it('does not prove a computed option name that a member supplies', () => {
    const r = scan(
      program(
        'async function f() {',
        "  const key = { name: 'get' as const }",
        "  await supabase.rpc('f', {}, { [key.name]: true }).throwOnError()",
        '}'
      )
    )
    expect(escaped(r)).toEqual([3])
    expect(selects(r)).toEqual(['f|*|f():GET|*', 'f|*|f():HEAD|*', 'f|*|f():POST|*'])
  })

  it('warns for a referencedTable that a changed object holds as undefined', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const defaults = { referencedTable: undefined }',
        "  Object.assign(defaults, { referencedTable: 'channels' })",
        "  const q = supabase.from('messages').select('id, channels(id)')",
        '  q.limit(0, { referencedTable: defaults.referencedTable })',
        '  await q',
        '}'
      )
    )
    expect(escaped(r)).toEqual([5])
    expect(failing(r)).toEqual([])
  })

  it('is a finding for a referencedTable a member that nothing else reads names', () => {
    const r = scan(
      program(
        'async function f() {',
        "  const defaults = { referencedTable: 'channels' }",
        "  const q = supabase.from('messages').select('id, channels(id)')",
        '  q.limit(0, { referencedTable: defaults.referencedTable })',
        '  await q',
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toEqual([['discarded-widening', 4]])
  })

  it('warns for an rpc head that a changed object holds as undefined', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const flags = { head: undefined }',
        '  Object.assign(flags, { head: true })',
        "  await supabase.rpc('f', { p: 1 }, { head: flags.head })",
        '}'
      )
    )
    expect(escaped(r)).toEqual([4])
    // round 38: a flag of a changed object is no proof of absence, so the head may be set: both methods
    expect(selects(r)).toEqual(['f|*|f(p):HEAD|*', 'f|*|f(p):POST|*'])
  })

  it('reads an rpc head that is an undefined const nothing else changes as absent', () => {
    const r = scan(
      program(
        'async function f() {',
        '  const flags = { head: undefined }',
        "  await supabase.rpc('f', { p: 1 }, { head: flags.head })",
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
    expect(selects(r)).toEqual(['f|*|f(p):POST|*'])
  })
})

describe('F5: a spread before the arguments or the options of an rpc call', () => {
  it('warns at a spread in the place of the arguments', () => {
    const r = scan(
      program(
        'async function f(rest: [{ p: number }]) {',
        "  await supabase.rpc('f', ...rest)",
        '}'
      )
    )
    expect(escaped(r)).toEqual([2])
    expect(targetOf(r).keys).toBeNull()
  })

  it('plans every method for options a spread in the place of the arguments shifts', () => {
    const r = scan(
      program(
        'async function f(rest: [{ p: number }]) {',
        "  await supabase.rpc('f', ...rest, { get: true })",
        '}'
      )
    )
    expect(escaped(r)).toEqual([2])
    expect(selects(r)).toEqual(['f|*|f(?):GET|*', 'f|*|f(?):HEAD|*', 'f|*|f(?):POST|*'])
  })

  it('warns at a spread in the place of the options', () => {
    const r = scan(
      program(
        'async function f(rest: [{ get: true }]) {',
        "  await supabase.rpc('f', { p: 1 }, ...rest)",
        '}'
      )
    )
    expect(escaped(r)).toEqual([2])
    expect(selects(r)).toEqual(['f|*|f(p):GET|*', 'f|*|f(p):HEAD|*', 'f|*|f(p):POST|*'])
  })
})

describe('F7: the options an rpc call or a select is given', () => {
  const rpc = (...lines: string[]) =>
    scan(program('async function f() {', ...lines.map((l) => `  ${l}`), '}'))

  it('plans every method and warns for options read through a member of a const read once', () => {
    const r = rpc(
      'const config = { options: { get: true } }',
      "await supabase.rpc('get_status', { name_param: 'x' }, config.options)"
    )
    // round 38: an object a member path reaches is not proven (`classify`: no member paths of two levels), so its flags
    // are not either; round 43: the options are then not known to be quiet, and the call warns at them
    expect(selects(r)).toEqual([
      'f|*|get_status(name_param):GET|*',
      'f|*|get_status(name_param):HEAD|*',
      'f|*|get_status(name_param):POST|*',
    ])
    expect(escaped(r)).toEqual([3])
  })

  it('plans every method and warns for options read through a member of a held const', () => {
    const r = rpc(
      'const config = { options: { get: true } }',
      'console.log(config)',
      "await supabase.rpc('get_status', { name_param: 'x' }, config.options)"
    )
    // round 38: the flags of options a held object may have changed are no proof either
    expect(selects(r)).toEqual([
      'f|*|get_status(name_param):GET|*',
      'f|*|get_status(name_param):HEAD|*',
      'f|*|get_status(name_param):POST|*',
    ])
    expect(escaped(r)).toEqual([4])
  })

  it('plans a literal flag of an inline object for that method alone', () => {
    const r = rpc("await supabase.rpc('get_status', { name_param: 'x' }, { get: true })")
    expect(selects(r)).toEqual(['f|*|get_status(name_param):GET|*'])
    expect(escaped(r)).toEqual([])
  })

  it('warns at the select options an object that may have changed holds (the HEAD witness)', () => {
    const r = rpc(
      "const opts = { count: 'exact' as const }",
      'Object.assign(opts, { head: true })',
      "const { data } = await supabase.from('messages').select('id', opts).throwOnError()",
      'return data'
    )
    expect(escaped(r)).toEqual([4])
    expect(failing(r)).toEqual([])
  })

  it('is quiet for select options that are literals', () => {
    const r = rpc(
      "await supabase.from('messages').select('id', { head: true })",
      "await supabase.from('messages').select('id', { count: 'exact' })",
      "await supabase.from('messages').select('id', { count: 'exact', head: false })"
    )
    expect(escaped(r)).toEqual([])
  })

  it('warns at select options a parameter holds, and at a head that is not a literal', () => {
    const r = scan(
      program(
        'async function f(opts: { head?: boolean }, head: boolean) {',
        "  await supabase.from('messages').select('id', opts)",
        "  await supabase.from('messages').select('id', { head })",
        '}'
      )
    )
    expect(escaped(r)).toEqual([2, 3])
  })

  it('warns at the select options of a later select of a GET rpc call', () => {
    const r = rpc(
      "const opts = { count: 'exact' as const }",
      'Object.assign(opts, { head: true })',
      "const q = supabase.rpc('f', { p: 1 }, { get: true }).select('*', opts)",
      'await q'
    )
    expect(escaped(r)).toEqual([4])
  })
})

describe('F12: a member of a const object literal is a sure key, an undefined one is absent', () => {
  it('leaves the keys the consumer sees: only the parameters vary', () => {
    const r = scan(
      program(
        'const cfg = { a: 1, h: undefined }',
        'function f(b: number, c: number, d: number, e: number, f: number, g: number | undefined) {',
        "  supabase.rpc('polymorphic_function_with_named_and_unnamed_jsonb', {",
        '    a: cfg.a,',
        '    b, c, d, e, f, g,',
        '    h: cfg.h,',
        '  })',
        '}'
      )
    )
    const target = targetOf(r)
    expect(target.keys).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g'])
    expect(target.maybe).toEqual(['b', 'c', 'd', 'e', 'f', 'g'])
  })
})
