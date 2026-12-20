import { FAILING_COVERAGE, ModuleGraph, scanFiles } from '../src'
import { scan } from './helpers'

// Round 45, provenance. A binding that nothing records a source for must never yield a proof, and every way a value
// reaches a binding keeps what was written there:
// - F1: a default export and an exported destructured name are held like a named export, and every import form warns;
// - F2: a parameter default and a `for...of` variable keep their origin; a file's own write through an otherwise opaque
//   binding (a parameter, a call result) makes it held, and an ordinary read of one stays quiet;
// - F3: `var` is function scoped, so a read counts against the declaration it resolves to;
// - F13: a `toJSON` that an object spread writes, and a function declaration a namespace member names, are no value the
//   request sends.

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

const RPC = "supabase.rpc('s106_pick', { p: %s }).limit(0).throwOnError()"
const call = (read: string): string => RPC.replace('%s', read)

/**
 * `defining` is the module the object comes from; `using` is the file that imports it, mutates it and reads `read` out of
 * it into the request (line 4). `walked` says whether the scan walks the defining module too.
 */
function across(defining: string, using: string[], walked: boolean): Result {
  const files = [
    { fileName: 'app.ts', sourceText: program(...using) },
    { fileName: 'options.ts', sourceText: defining },
  ]
  if (walked) return scanFiles(files)
  const modules = new ModuleGraph()
  for (const f of files) modules.add(f.fileName, f.sourceText)
  return scanFiles(files.slice(0, 1), { modules })
}

describe('F1: every export and import syntax of one mutated source warns', () => {
  const mutate = 'Object.assign(opts, { p: undefined })'
  const DEFAULT = "import opts from './options'"
  const NAMED = "import { opts } from './options'"
  const NS = "import * as ns from './options'"

  /** the defining module, the lines that come before the request in the importing file, and what the request reads */
  const witnesses: [string, string, string[], string][] = [
    ['a default export', 'export default { p: 1 }', [DEFAULT, mutate], 'opts.p'],
    ['a default export nobody mutates', 'export default { p: 1 }', [DEFAULT], 'opts.p'],
    [
      'a default export of a const',
      'const base = { p: 1 }\nexport default base',
      [DEFAULT, mutate],
      'opts.p',
    ],
    [
      'a default export through `as const` and `satisfies`',
      'export default { p: 1 } as const satisfies { p: number }',
      [DEFAULT, mutate],
      'opts.p',
    ],
    [
      'an export specifier named default',
      'const base = { p: 1 }\nexport { base as default }',
      [DEFAULT, mutate],
      'opts.p',
    ],
    ['a named export', 'export const opts = { p: 1 }', [NAMED, mutate], 'opts.p'],
    [
      'a namespace import of a named export',
      'export const opts = { p: 1 }',
      [NS, 'Object.assign(ns.opts, { p: undefined })'],
      'ns.opts.p',
    ],
    [
      'a namespace import of the default export',
      'export default { p: 1 }',
      [NS, 'Object.assign(ns.default, { p: undefined })'],
      'ns.default.p',
    ],
    [
      'a destructured export',
      'const cfg = { p: 1 }\nObject.assign(cfg, { p: undefined })\nexport const { p } = cfg',
      ["import { p } from './options'"],
      'p',
    ],
    [
      'a destructured export with a default, and an array pattern',
      'const cfg = [{ p: 1 }]\nObject.assign(cfg[0]!, { p: undefined })\nexport const [{ p = 1 }] = cfg',
      ["import { p } from './options'"],
      'p',
    ],
  ]

  describe.each([
    ['unwalked', false],
    ['walked', true],
  ])('a defining module that is %s', (_label, walked) => {
    it.each(witnesses)('warns at %s', (_name, defining, before, read) => {
      const lines = [...before, 'async function f() {', `  return await ${call(read)}`, '}']
      const r = across(defining, lines, walked)
      expect(failing(r)).toEqual([])
      expect(escaped(r)).toEqual([before.length + 2])
      // the key is planned as the candidate says (`p: 1` is sent), and the warning is the evidence that it may not be
      expect(targetOf(r)).toMatchObject({ keys: ['p'] })
    })
  })

  it('keeps a call quiet when the imported default is a primitive (control)', () => {
    const r = across(
      'export default 1',
      ["import p from './options'", 'async function f() {', `  return await ${call('p')}`, '}'],
      false
    )
    expect(failing(r)).toEqual([])
    expect(targetOf(r)).toMatchObject({ keys: ['p'] })
  })
})

describe('F2: a visible initializer is kept at every declaration form', () => {
  it('warns at a destructured parameter whose default is a held object (the witness)', () => {
    const r = scan(
      program(
        'const opts = { p: 1 }',
        'Object.assign(opts, { p: undefined })',
        'async function load({ p } = opts) {',
        `  return await ${call('p')}`,
        '}',
        'await load()'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
    expect(targetOf(r)).toMatchObject({ keys: ['p'], maybe: ['p'] })
  })

  it('warns at an identifier parameter whose default is a held object', () => {
    const r = scan(
      program(
        'const opts = { p: 1 }',
        'Object.assign(opts, { p: undefined })',
        'async function load(o = opts) {',
        `  return await ${call('o.p')}`,
        '}'
      )
    )
    expect(escaped(r)).toEqual([4])
  })

  it('warns at an arrow function parameter, and at a nested pattern default', () => {
    const arrow = scan(
      program(
        'const opts = { p: 1 }',
        'Object.assign(opts, { p: undefined })',
        'const load = async ({ p } = opts) => {',
        `  return await ${call('p')}`,
        '}'
      )
    )
    expect(escaped(arrow)).toEqual([4])
    const nested = scan(
      program(
        'const dflt = { p: 1 }',
        'Object.assign(dflt, { p: undefined })',
        'async function load({ p = dflt.p }) {',
        `  return await ${call('p')}`,
        '}'
      )
    )
    expect(escaped(nested)).toEqual([4])
  })

  it('warns at a `for...of` variable whose iterable holds a mutated element (the witness)', () => {
    const r = scan(
      program(
        'const inputs = [{ p: 1 }]',
        'Object.assign(inputs[0]!, { p: undefined })',
        'for (const opts of inputs) {',
        `  await ${call('opts.p')}`,
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
    expect(targetOf(r)).toMatchObject({ keys: ['p'], maybe: ['p'] })
  })

  it('warns at a destructured `for...of` variable, and at one declared with `var`', () => {
    const destructured = scan(
      program(
        'const inputs = [{ p: 1 }]',
        'Object.assign(inputs[0]!, { p: undefined })',
        'for (const { p } of inputs) {',
        `  await ${call('p')}`,
        '}'
      )
    )
    expect(escaped(destructured)).toEqual([4])
    const hoisted = scan(
      program(
        'const inputs = [{ p: 1 }]',
        'Object.assign(inputs[0]!, { p: undefined })',
        'for (var opts of inputs) {',
        '}',
        `await ${call('opts.p')}`
      )
    )
    expect(escaped(hoisted)).toEqual([5])
  })

  it('keeps a `for...of` variable of an iterable nothing holds quiet (control)', () => {
    const r = scan(
      program(
        'const inputs = [{ p: 1 }]',
        'for (const opts of inputs) {',
        `  await ${call('opts.p')}`,
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toEqual([])
  })

  it('keeps a `for...of` variable over a call result quiet (control)', () => {
    const r = scan(program('for (const opts of await list()) {', `  await ${call('opts.p')}`, '}'))
    expect(escaped(r)).toEqual([])
  })

  it('keeps a parameter default that nothing holds quiet (control)', () => {
    const r = scan(
      program(
        'async function load({ p } = { p: 1 }) {',
        `  return await ${call('p')}`,
        '}',
        'async function other(o = {}) {',
        `  return await ${call('o.p')}`,
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toEqual([])
  })
})

describe('F2: a write through an opaque binding makes it held', () => {
  const write = (lines: string[], read = 'opts.p'): Result =>
    scan(program(...lines, `  return await ${call(read)}`, '}'))

  const writes: [string, string][] = [
    ['Object.assign', 'Object.assign(opts, { p: undefined })'],
    ['a property assignment', 'opts.p = undefined'],
    ['a computed property assignment', "opts['p'] = undefined"],
    ['a compound assignment', 'opts.p ??= undefined'],
    ['an update', 'opts.p++'],
    ['a delete', 'delete opts.p'],
    ['a write through a nested member', 'opts.nested.p = 1'],
    ['Object.defineProperty', "Object.defineProperty(opts, 'p', { value: undefined })"],
    ['Reflect.set', "Reflect.set(opts, 'p', undefined)"],
    ['a write through `!` and `as`', '(opts! as { p: number | undefined }).p = undefined'],
  ]

  it.each(writes)('warns at a parameter written with %s (the witness)', (_name, line) => {
    const r = write(['async function load(opts: { p: number }) {', `  ${line}`])
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([3])
    expect(targetOf(r)).toMatchObject({ keys: ['p'], maybe: ['p'] })
  })

  it('warns at a call result that is written', () => {
    const r = write([
      'async function load() {',
      '  const opts = await getOpts()',
      '  Object.assign(opts, { p: undefined })',
    ])
    expect(escaped(r)).toEqual([4])
  })

  it('warns at a destructured parameter whose container is written', () => {
    const r = scan(
      program(
        'async function load(opts: { p: number }) {',
        '  opts.p = undefined',
        `  return await ${call('opts.p')}`,
        '}'
      )
    )
    expect(escaped(r)).toEqual([3])
  })

  it('warns at a parameter written in a nested function', () => {
    const r = scan(
      program(
        'async function load(opts: { p: number }) {',
        '  const reset = () => { opts.p = undefined }',
        '  reset()',
        `  return await ${call('opts.p')}`,
        '}'
      )
    )
    expect(escaped(r)).toEqual([4])
  })

  it('keeps a read of a parameter, a call result and a shadowing name quiet (controls)', () => {
    const quiet = scan(
      program(
        'async function load(opts: { p: number }) {',
        '  log(opts)',
        `  return await ${call('opts.p')}`,
        '}',
        'async function other() {',
        '  const opts = await getOpts()',
        '  log(opts)',
        `  return await ${call('opts.p')}`,
        '}',
        'async function third(opts: { p: number }) {',
        '  { const inner = { q: 1 }; inner.q = 2 }',
        `  return await ${call('opts.p')}`,
        '}'
      )
    )
    expect(escaped(quiet)).toEqual([])
    expect(failing(quiet)).toEqual([])
    for (const s of quiet.selects) expect(s.target).toMatchObject({ keys: ['p'], maybe: ['p'] })
  })

  it('does not take a write of another variable of the same name for a write of this one (control)', () => {
    const r = scan(
      program(
        'async function a() {',
        '  const opts = { q: 1 }',
        '  opts.q = 2',
        '}',
        'async function b(opts: { p: number }) {',
        `  return await ${call('opts.p')}`,
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
  })
})

describe('F3: a var is function scoped', () => {
  const head = (...inner: string[]): string =>
    program(
      'const options = { head: true } as const',
      '',
      'async function load() {',
      '  {',
      ...inner.map((l) => `    ${l}`),
      '  }',
      '',
      "  const q = supabase.from('users').select('username', options).limit(1)",
      '  q.single()',
      '  return await q',
      '}'
    )

  it('does not read the outer constant through a var of a nested block (the witness)', () => {
    const r = scan(head('var options = { head: false } as const'))
    // the options are the var's, which no proof reads: the request is a warned one, not an exempt HEAD
    expect(escaped(r)).toEqual([8])
    expect(failing(r)).toEqual([])
  })

  it('still proves the outer constant where a block declares a let of the name (control)', () => {
    const r = scan(head('let options = { head: false } as const'))
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toEqual([])
  })

  it('hoists a var out of a loop, a branch, a try and a switch', () => {
    for (const nest of [
      (v: string) => `for (let i = 0; i < 1; i++) { ${v} }`,
      (v: string) => `if (flag) { ${v} }`,
      (v: string) => `try { ${v} } catch {}`,
      (v: string) => `switch (flag) { case 1: ${v} }`,
      (v: string) => `for (const k of keys) { ${v} }`,
      (v: string) => `label: { ${v} }`,
    ]) {
      const r = scan(
        program(
          'const options = { head: true } as const',
          'async function load() {',
          `  ${nest('var options = { head: false } as const')}`,
          "  const q = supabase.from('users').select('username', options).limit(1)",
          '  q.single()',
          '  return await q',
          '}'
        )
      )
      expect([nest('v'), escaped(r)]).toEqual([nest('v'), [4]])
    }
  })

  it('hoists a var of the module out of a block, and a for-initializer var out of its loop', () => {
    const block = scan(
      program(
        'if (flag) {',
        '  var opts = { p: 1 }',
        '}',
        'Object.assign(opts, { p: undefined })',
        `await ${call('opts.p')}`
      )
    )
    expect(escaped(block)).toEqual([5])
    const loop = scan(
      program(
        'for (var opts = { p: 1 }, i = 0; i < 1; i++) {}',
        'Object.assign(opts, { p: undefined })',
        `await ${call('opts.p')}`
      )
    )
    expect(escaped(loop)).toEqual([3])
  })

  it('does not hoist a var out of a nested function (control)', () => {
    const r = scan(
      program(
        'const options = { head: true } as const',
        'async function load() {',
        '  const inner = () => { var options = { head: false } as const; return options }',
        "  const q = supabase.from('users').select('username', options).limit(1)",
        '  q.single()',
        '  return await q',
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toEqual([])
  })

  it('keeps a let and a const block scoped (control)', () => {
    const r = scan(
      program(
        'const options = { head: true } as const',
        'async function load() {',
        '  { const options = { head: false } as const }',
        "  const q = supabase.from('users').select('username', options).limit(1)",
        '  q.single()',
        '  return await q',
        '}'
      )
    )
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toEqual([])
  })
})

describe('F13: a serialization hook through a spread, a function through a namespace', () => {
  const rpc = (value: string): string =>
    `  return await supabase.rpc('polymorphic_function_with_named_and_unnamed_jsonb', { n: 1, extra: ${value} })`

  it('warns at an object spread of an object with a toJSON (the witness)', () => {
    const r = scan(
      program(
        'const serializer = { toJSON() { return undefined } }',
        'async function f() {',
        rpc('{ ...serializer }'),
        '}'
      )
    )
    expect(escaped(r)).toEqual([3])
    expect(targetOf(r)).toMatchObject({ keys: ['extra', 'n'], maybe: ['extra'] })
  })

  it('warns at a spread written in place, a nested spread and a spread through an alias', () => {
    for (const [value, before] of [
      ['{ ...{ toJSON() { return undefined } } }', []],
      ['{ ...outer }', ['const inner = { toJSON: () => undefined }', 'const outer = { ...inner }']],
      ['{ a: 1, ...alias }', ['const base = { toJSON: 1 }', 'const alias = base']],
      ['{ ...cfg.serializer }', ['const cfg = { serializer: { toJSON() { return 1 } } }']],
    ] as [string, string[]][]) {
      const r = scan(program(...before, 'async function f() {', rpc(value), '}'))
      expect([value, escaped(r)]).toEqual([value, [before.length + 2]])
      expect(targetOf(r)).toMatchObject({ keys: ['extra', 'n'], maybe: ['extra'] })
    }
  })

  it('keeps a spread of an object without a hook quiet (controls)', () => {
    for (const before of [
      'const plain = { a: 1, nested: { toJSON() { return 1 } } }',
      'const plain = { f() {} }',
      'function plain() {}',
      'const plain = {}',
    ]) {
      const r = scan(program(before, 'async function f() {', rpc('{ ...plain }'), '}'))
      expect([before, escaped(r)]).toEqual([before, []])
      expect(targetOf(r)).toMatchObject({ keys: ['extra', 'n'] })
      expect(targetOf(r).maybe).toBeUndefined()
    }
  })

  it('warns at a namespace member that names a function declaration (the witness)', () => {
    const files = [
      {
        fileName: 'app.ts',
        sourceText: program(
          "import * as helpers from './helpers'",
          'async function f() {',
          rpc('helpers.extra'),
          '}'
        ),
      },
      { fileName: 'helpers.ts', sourceText: 'export function extra() { return 2 }' },
    ]
    const r = scanFiles(files)
    expect(escaped(r).filter((l) => l === 3)).toEqual([3])
    expect(targetOf(r)).toMatchObject({ keys: ['extra', 'n'], maybe: ['extra'] })
  })

  it('warns at a namespace member that names a class, and keeps a data member quiet', () => {
    const run = (exported: string): Result =>
      scanFiles([
        {
          fileName: 'app.ts',
          sourceText: program(
            "import * as helpers from './helpers'",
            'async function f() {',
            rpc('helpers.extra'),
            '}'
          ),
        },
        { fileName: 'helpers.ts', sourceText: exported },
      ])
    const cls = run('export class extra {}')
    expect(targetOf(cls)).toMatchObject({ keys: ['extra', 'n'], maybe: ['extra'] })
    const data = run('export const extra = 2')
    expect(targetOf(data)).toMatchObject({ keys: ['extra', 'n'] })
    expect(targetOf(data).maybe).toBeUndefined()
  })
})
