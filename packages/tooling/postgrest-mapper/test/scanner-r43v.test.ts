import { FAILING_COVERAGE } from '../src'
import { scan, selects } from './helpers'

// Round 43, provenance. `heldSource` reads the runtime initializer of every variable the program declares with one
// (`Binding.source`), whatever the candidate and the proof read of it: an annotated or literal-typed const, `as T`, a
// destructured name, an element read, a `let`. The warning is at the value, discovery is unchanged and none of these
// is a proof. Also: a transparent wrapper in a member key, a nested options container is not proven, a declared
// function and a `toJSON` are no value the request sends, the `__proto__:` setter is no own property.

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

describe('F1: a mutation that provenance loses at a binding the candidate does not follow', () => {
  /** `lines` declare the holder, the mutation is on the next line, the call reads `read` out of it */
  const call = (holder: string[], read: string): Result =>
    scan(
      program(
        ...holder,
        'Object.assign(opts, { p: undefined })',
        'async function f() {',
        `  return await supabase.rpc('s106_pick', { p: ${read} }).limit(0).throwOnError()`,
        '}'
      )
    )

  const witnesses: [string, string[], string][] = [
    ['an annotated const (the witness)', ['const opts: { p: number } = { p: 1 }'], 'opts.p'],
    [
      'an `as T` assertion on the initializer',
      ['const opts = { p: 1 } as { p: number }'],
      'opts.p',
    ],
    ['an element read as the origin', ['const opts = [{ p: 1 }][0]!'], 'opts.p'],
    [
      'a constant key into an array literal',
      ['const list = [{ p: 1 }]', 'const opts = list[0]!'],
      'opts.p',
    ],
    [
      'an alias of an annotated const',
      ['const base: { p: number } = { p: 1 }', 'const opts = base'],
      'opts.p',
    ],
    ['a let', ['let opts = { p: 1 }'], 'opts.p'],
    ['a var', ['var opts = { p: 1 }'], 'opts.p'],
    ['a name destructured after the mutation', ['const opts = { p: 1 }'], '$destructured'],
  ]

  it.each(witnesses)('warns at %s, and plans the key both ways', (_name, holder, read) => {
    const destructured = read === '$destructured'
    const r = destructured
      ? scan(
          program(
            ...holder,
            'Object.assign(opts, { p: undefined })',
            'const { p } = opts',
            'async function f() {',
            "  return await supabase.rpc('s106_pick', { p }).limit(0).throwOnError()",
            '}'
          )
        )
      : call(holder, read)
    expect(escaped(r)).toEqual([destructured ? 5 : holder.length + 3])
    expect(failing(r)).toEqual([])
    expect(targetOf(r)).toMatchObject({ keys: ['p'], maybe: ['p'] })
  })

  it('warns at a name destructured from an annotated const, a nested pattern and a renamed key', () => {
    for (const pattern of ['{ p }', '{ p: renamed }', '{ inner: { p } }']) {
      const name = pattern.includes('renamed') ? 'renamed' : 'p'
      const holder = pattern.includes('inner')
        ? 'const opts: { inner: { p: number } } = { inner: { p: 1 } }'
        : 'const opts: { p: number } = { p: 1 }'
      const r = scan(
        program(
          holder,
          'Object.assign(opts, { p: undefined })',
          `const ${pattern} = opts`,
          'async function f() {',
          `  return await supabase.rpc('s106_pick', { p: ${name} }).limit(0).throwOnError()`,
          '}'
        )
      )
      expect([pattern, escaped(r)]).toEqual([pattern, [5]])
    }
  })

  it('warns at the member of an object a destructuring pulls out, mutated through its own name', () => {
    const r = scan(
      program(
        'const cfg = { inner: { p: 1 } }',
        'const { inner } = cfg',
        'Object.assign(inner, { p: undefined })',
        'async function f() {',
        "  return await supabase.rpc('s106_pick', { p: inner.p }).limit(0).throwOnError()",
        '}'
      )
    )
    expect(escaped(r)).toEqual([5])
  })

  it('warns at a const with literal types whose initializer reads a held object, and keeps the candidate', () => {
    const r = scan(
      program(
        "const cfg = { col: 'message' } as const",
        "Object.assign(cfg, { col: 'id' })",
        "const col: 'message' = cfg.col",
        'async function f() {',
        "  return await supabase.from('messages').select('id, actual:message').not(col, 'is', null).throwOnError()",
        '}'
      )
    )
    expect(escaped(r)).toEqual([5])
    expect(failing(r)).toEqual([])
    // discovery reads the declared type: the column is planned
    expect(r.operands.map((o) => o.operand)).toContain('message')
  })

  it('warns at a literal-typed const that is exported or read again, as an unannotated one would', () => {
    const r = scan(
      program(
        "const names = { fn: 'function_returning_row' }",
        "Object.assign(names, { fn: 'function_returning_set_of_rows' })",
        "const fn: 'function_returning_row' = names.fn",
        'async function f() {',
        '  return await supabase.rpc(fn).limit(0).throwOnError()',
        '}'
      )
    )
    expect(escaped(r)).toEqual([5])
  })

  it('keeps the member of a parameter quiet: nothing in the program holds it (control)', () => {
    const r = scan(
      program(
        'async function f(opts: { p: number }) {',
        "  return await supabase.rpc('s106_pick', { p: opts.p }).limit(0).throwOnError()",
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
    expect(targetOf(r)).toMatchObject({ keys: ['p'], maybe: ['p'] })
  })

  it('keeps a destructured parameter quiet (control)', () => {
    const r = scan(
      program(
        'async function f({ p }: { p: number }) {',
        "  return await supabase.rpc('s106_pick', { p }).limit(0).throwOnError()",
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
  })

  it('keeps an annotated const read once quiet: nothing else reads it (control)', () => {
    const r = scan(
      program(
        'const opts: { p: number } = { p: 1 }',
        'async function f() {',
        "  return await supabase.rpc('s106_pick', { p: opts.p }).limit(0).throwOnError()",
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
  })

  it('keeps a name destructured from an object nothing else reads quiet (control)', () => {
    const r = scan(
      program(
        'const opts = { p: 1 }',
        'const { p } = opts',
        'async function f() {',
        "  return await supabase.rpc('s106_pick', { p }).limit(0).throwOnError()",
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
  })

  it('warns at a name destructured from an object something else reads, as a member read does', () => {
    // precision loss: the other read (`console.log(cfg.other)`) may not change `cfg`; the member form warns the same
    for (const read of ['const { table } = cfg', 'const table = cfg.table']) {
      const r = scan(
        program(
          "const cfg = { table: 'messages', other: { x: 1 } }",
          'console.log(cfg.other)',
          read,
          'async function f() {',
          '  return await supabase.from(table).select(`id`)',
          '}'
        )
      )
      expect([read, escaped(r)]).toEqual([read, [5]])
    }
  })

  it('keeps a let primitive and a let call result quiet (control)', () => {
    const r = scan(
      program(
        'let p = 1',
        'let q = makeOptions()',
        'console.log(p, q)',
        'async function f() {',
        "  return await supabase.rpc('s106_pick', { p, q }).limit(0).throwOnError()",
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
  })
})

describe('F7: a computed member key through the transparent wrappers', () => {
  it("plans the projection that `cfg['columns' as const]` names (the witness)", () => {
    const r = scan(
      program(
        "const cfg = { columns: 'id' } as const",
        "await supabase.from('messages').select(cfg['columns' as const])"
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|messages|id'])
  })

  it('reads a key behind `satisfies` and a non-null assertion too', () => {
    const r = scan(
      program(
        "const cfg = { columns: 'id' } as const",
        "await supabase.from('messages').select(cfg[('columns' satisfies string)!])"
      )
    )
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|messages|id'])
  })
})

describe('F8: an options container that is not proven establishes nothing', () => {
  it('warns at the options of an rpc call that a nested object holds, instead of a hard finding (the witness)', () => {
    const r = scan(
      program(
        'const config = { options: { head: true } } as const',
        'async function f() {',
        "  const q = supabase.rpc('function_returning_row', {}, config.options)",
        '  q.limit(1)',
        '  await q',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
  })

  it('still discovers every method for it', () => {
    const r = scan(
      program(
        'const config = { options: { head: true } } as const',
        "supabase.rpc('function_returning_row', {}, config.options)"
      )
    )
    expect(selects(r)).toEqual([
      'f|*|function_returning_row():GET|*',
      'f|*|function_returning_row():HEAD|*',
      'f|*|function_returning_row():POST|*',
    ])
  })

  it('keeps the options object that is written inline or bound and read once a proof (control)', () => {
    const r = scan(
      program(
        'const options = { head: true } as const',
        'async function f() {',
        "  const q = supabase.rpc('function_returning_row', {}, options)",
        '  q.limit(1)',
        '  await q',
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
  })

  it('warns at a nested referencedTable options object instead of a finding of the embedded discard', () => {
    const r = scan(
      program(
        "const cfg = { opts: { referencedTable: 'channels' } } as const",
        'async function f() {',
        "  const q = supabase.from('messages').select('id, channels(id)')",
        '  q.limit(1, cfg.opts)',
        '  await q.throwOnError()',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it('keeps the inline referencedTable a finding (control)', () => {
    const r = scan(
      program(
        'async function f() {',
        "  const q = supabase.from('messages').select('id, channels(id)')",
        "  q.limit(1, { referencedTable: 'channels' })",
        '  await q.throwOnError()',
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toEqual([['discarded-widening', 3]])
  })

  it('warns for a computed match name that a member supplies, not a finding of the embedded filter', () => {
    const r = scan(
      program(
        "const cfg = { col: 'channels.id' } as const",
        'async function f() {',
        "  const q = supabase.from('messages').select('id, channels(id)')",
        '  q.match({ [cfg.col]: 1 })',
        '  await q.throwOnError()',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it('keeps an inline string-literal computed match name a finding (control)', () => {
    const r = scan(
      program(
        'async function f() {',
        "  const q = supabase.from('messages').select('id, channels(id)')",
        "  q.match({ ['channels.id']: 1 })",
        '  await q.throwOnError()',
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toEqual([['discarded-widening', 3]])
  })
})

describe('F10: a function or a serialization hook is no value the request sends', () => {
  const call = (...before: string[]): Result =>
    scan(
      program(
        ...before,
        'async function f() {',
        "  return await supabase.rpc('polymorphic_function_with_named_and_unnamed_jsonb', { n: 1, extra })",
        '}'
      )
    )

  it('warns at a function declaration, a maybe-key (the witness)', () => {
    const r = call('function extra() {', '  return 2', '}')
    expect(targetOf(r)).toMatchObject({ keys: ['extra', 'n'], maybe: ['extra'] })
    expect(escaped(r)).toEqual([5])
  })

  it('warns at a class declaration', () => {
    const r = call('class extra {}')
    expect(targetOf(r)).toMatchObject({ keys: ['extra', 'n'], maybe: ['extra'] })
    expect(escaped(r)).toEqual([3])
  })

  it('warns at an alias of a declared function, and at an annotated function const', () => {
    const alias = call('function base() {}', 'const extra = base')
    expect(targetOf(alias)).toMatchObject({ keys: ['extra', 'n'], maybe: ['extra'] })
    expect(escaped(alias)).toEqual([4])
    const annotated = call('const extra: () => number = () => 2')
    expect(targetOf(annotated)).toMatchObject({ keys: ['extra', 'n'], maybe: ['extra'] })
    expect(escaped(annotated)).toEqual([3])
  })

  it('warns at an object with an explicit toJSON method, whatever the way it is written', () => {
    for (const hook of [
      'toJSON() { return undefined }',
      "'toJSON': () => undefined",
      "['toJSON']: function () { return undefined }",
      'get toJSON() { return undefined }',
    ]) {
      const r = scan(
        program(
          'async function f() {',
          `  return await supabase.rpc('polymorphic_function_with_named_and_unnamed_jsonb', { n: 1, extra: { ${hook} } })`,
          '}'
        )
      )
      expect([hook, escaped(r)]).toEqual([hook, [2]])
      expect(targetOf(r)).toMatchObject({ keys: ['extra', 'n'], maybe: ['extra'] })
    }
  })

  it('warns at a const object with a toJSON that the value names', () => {
    const r = call('const extra = { toJSON() { return undefined } }')
    expect(targetOf(r)).toMatchObject({ keys: ['extra', 'n'], maybe: ['extra'] })
    expect(escaped(r)).toEqual([3])
  })

  it('keeps an ordinary object value, and a toJSON that is only a nested key, quiet (control)', () => {
    const plain = call('const extra = { a: 1, nested: { toJSON() { return 1 } } }')
    expect(escaped(plain)).toEqual([])
    expect(targetOf(plain)).toMatchObject({ keys: ['extra', 'n'] })
    expect(targetOf(plain).maybe).toBeUndefined()
  })

  it('keeps a function that the request does not send as a value quiet (control)', () => {
    const r = scan(
      program(
        'function extra() {}',
        'async function f() {',
        "  return await supabase.rpc('polymorphic_function_with_named_and_unnamed_jsonb', { n: extra() })",
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
  })
})

describe('F11: the prototype-setting `__proto__` is no own data property', () => {
  const select = (options: string): Result =>
    scan(
      program(
        `const options = ${options} as const`,
        "await supabase.from('users').select('username', options).throwOnError()"
      )
    )

  it('warns: the options may hold an inherited head (the witness)', () => {
    const r = select("{ __proto__: { head: true }, count: 'exact' }")
    expect(escaped(r)).toEqual([2])
  })

  it('warns for the quoted spelling too', () => {
    expect(escaped(select("{ '__proto__': { head: true }, count: 'exact' }"))).toEqual([2])
  })

  it('keeps a shorthand and a computed key ordinary properties (control)', () => {
    expect(escaped(select("{ ['__proto__']: { head: true }, count: 'exact' }"))).toEqual([])
    const shorthand = scan(
      program(
        'const __proto__ = { head: true }',
        "const options = { __proto__, count: 'exact' } as const",
        "await supabase.from('users').select('username', options).throwOnError()"
      )
    )
    expect(escaped(shorthand)).toEqual([])
  })

  it('keeps an object without it a proof (control)', () => {
    expect(escaped(select("{ head: false, count: 'exact' }"))).toEqual([])
  })
})
