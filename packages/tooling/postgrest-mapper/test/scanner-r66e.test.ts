import { FAILING_COVERAGE, ModuleGraph, scanFiles } from '../src'
import { operands, scan, selects } from './helpers'

// Round 66, the engine slice. review round 65 findings F1-F8 and F15-F17, each reproduced from its witness: one discovery
// result whose shared operations (choice, projection, construction, binding expansion) keep every contributing
// uncertainty, which every reader projects.

type Result = ReturnType<typeof scan>

const failing = (r: Result): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: Result, fileName = 'a.ts'): number[] =>
  r.coverage
    .filter((c) => c.kind === 'escaped-builder' && c.location.fileName === fileName)
    .map((c) => c.location.line)
    .sort((a, b) => a - b)

const keySets = (r: Result) =>
  r.selects.map((s) =>
    s.target.kind === 'f' ? { keys: s.target.keys, maybe: s.target.maybe ?? [] } : undefined
  )

const program = (...lines: string[]): string => lines.join('\n')

/** `app` is the file the scan walks and `libs` the modules it imports, which no walk covers. */
function across(app: string[], libs: Record<string, string>): Result {
  const main = { fileName: 'app.ts', sourceText: program(...app) }
  const modules = new ModuleGraph()
  modules.add(main.fileName, main.sourceText)
  for (const [fileName, sourceText] of Object.entries(libs)) modules.add(fileName, sourceText)
  return scanFiles([main], { modules })
}

const FN = 'polymorphic_function_with_named_and_unnamed_jsonb'

describe('F1: an incomplete lookup on a local base keeps its loss for serialization', () => {
  it('warns at a hook an incomplete key may select (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "type Key = 'safe' | 'hook'",
        "export async function load(key: Key = 'safe') {",
        '  const box = {',
        '    safe: {},',
        '    hook: { toJSON() { return undefined } },',
        '  }',
        "  return await supabase.rpc('s119_wide', {",
        '    a: 1,',
        '    extra: box[key],',
        '  }).throwOnError()',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([10])
  })

  it('warns at a hook a key with no candidate may select out of a local tuple (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'const list = [{ toJSON() { return undefined } }]',
        'const i = 0',
        "await supabase.rpc('s119_wide', {",
        '  a: 1,',
        '  extra: list[i],',
        '})'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([6])
  })

  it('stays quiet on an incomplete key into a base the program does not write (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const box: Record<string, object>',
        'export async function load(key: string) {',
        "  return await supabase.rpc('s119_wide', { a: 1, extra: box[key] })",
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })
})

describe('F2: namespace exports expand as every binding does', () => {
  it('warns at an export assigned after an unsourced declaration (the witness)', () => {
    const r = across(
      [
        "import * as values from './values'",
        'declare const supabase: any',
        "await supabase.rpc('s119_wide', {",
        '  a: 1,',
        '  extra: values.extra,',
        '})',
      ],
      {
        'values.ts': program(
          'export let extra: object',
          'extra = { toJSON() { return undefined } }'
        ),
      }
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'app.ts')).toEqual([5])
  })

  it('reads every initializer of a repeated exported var (the witness)', () => {
    const r = across(
      [
        "import * as values from './values'",
        'declare const supabase: any',
        "await supabase.rpc('s119_wide', {",
        '  a: 1,',
        '  extra: { [values.hook]() { return undefined } },',
        '})',
      ],
      {
        'values.ts': program(
          'declare const enabled: boolean',
          "var hook = 'label'",
          'if (enabled) {',
          "  var hook = 'toJSON'",
          '}',
          'export { hook }'
        ),
      }
    )
    expect(failing(r)).toEqual([])
    expect(keySets(r)).toEqual([{ keys: ['a', 'extra'], maybe: ['extra'] }])
    expect(escaped(r, 'app.ts')).toEqual([5])
  })

  const TYPED = {
    'values.ts': program(
      "export const box = { name: 'username' }",
      "export const column: 'username' | 'status' = box.name"
    ),
  }

  it('keeps the held initializer of a typed export beside its declared set (the witness)', () => {
    const r = across(
      [
        "import * as values from './values'",
        'declare const supabase: any',
        "await supabase.from('users').select('*').neq(values.column, 'x')",
      ],
      TYPED
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'app.ts')).toEqual([3])
  })

  it('reads a typed export imported by name alike (control)', () => {
    const r = across(
      [
        "import { column } from './values'",
        'declare const supabase: any',
        "await supabase.from('users').select('*').neq(column, 'x')",
      ],
      TYPED
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'app.ts')).toEqual([3])
  })
})

describe('F3: a spread that contributes only absence keeps its evidence', () => {
  it('warns at a value whose later spread source is held (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'const patch: { extra?: object } = {}',
        'patch.extra = { toJSON() { return undefined } }',
        'const payload = { extra: {}, ...patch }',
        "await supabase.rpc('s119_wide', {",
        '  a: 1,',
        '  extra: payload.extra,',
        '})'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([7])
  })

  it('stays quiet where a definite write follows the spread (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'const patch: { extra?: object } = {}',
        'patch.extra = { toJSON() { return undefined } }',
        'const payload = { ...patch, extra: {} }',
        "await supabase.rpc('s119_wide', {",
        '  a: 1,',
        '  extra: payload.extra,',
        '})'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })
})

describe('F4: the initializer of a declared finite set is provenance, not a value', () => {
  it('selects each declared column without an unresolved failure (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "declare function choose(): 'username' | 'status'",
        "const columns: 'username' | 'status' = choose()",
        "await supabase.from('users').select(columns)"
      )
    )
    expect(failing(r)).toEqual([])
    expect(selects(r).sort()).toEqual(['r|*|users|status', 'r|*|users|username'])
    expect(escaped(r)).toEqual([])
  })

  it('plans each declared operand without an unresolved failure (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "declare function choose(): 'username' | 'status'",
        "const columns: 'username' | 'status' = choose()",
        "await supabase.from('users').select('*').neq(columns, 'x')"
      )
    )
    expect(failing(r)).toEqual([])
    expect(operands(r).sort()).toEqual(['r|*|users|*|status', 'r|*|users|*|username'])
  })

  it('still warns at a typed constant whose initializer is held (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const box = { name: 'username' as const }",
        'console.log(box)',
        "const column: 'username' | 'status' = box.name",
        "await supabase.from('users').select('*').neq(column, 'x')"
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5])
  })
})

describe('F5: holding an argument never strengthens its lower bound', () => {
  const ARGS = [
    'declare const supabase: any',
    'const args: { a: number; extra?: number } = {',
    '  a: 1,',
    '  extra: 2,',
    '}',
  ]

  it('keeps the keys of a held annotated argument uncertain (the witness)', () => {
    const r = scan(program(...ARGS, 'console.log(args)', "await supabase.rpc('s119_wide', args)"))
    expect(failing(r)).toEqual([])
    expect(keySets(r)[0]).toEqual({ keys: ['a', 'extra'], maybe: ['a', 'extra'] })
    expect(escaped(r)).toEqual([7])
  })

  it('grades the same argument alike before it is held (control)', () => {
    const r = scan(program(...ARGS, "await supabase.rpc('s119_wide', args)"))
    expect(failing(r)).toEqual([])
    expect(keySets(r)[0]).toEqual({ keys: ['a', 'extra'], maybe: ['a', 'extra'] })
  })
})

describe('F6: whole-object readers keep recoverable spread contents and finite coverage', () => {
  it('reads the keys a local spread writes into an rpc argument (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'const extra = { extra: 2 }',
        `await supabase.rpc('${FN}', { n: 1, ...extra })`
      )
    )
    expect(failing(r)).toEqual([])
    expect(keySets(r)[0]).toEqual({ keys: ['extra', 'n'], maybe: ['extra', 'n'] })
  })

  it('reads the keys a local spread writes into a match object (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const filters = { 'data->>theme': 'dark' }",
        "await supabase.from('users').select('*').match({ ...filters })"
      )
    )
    expect(failing(r)).toEqual([])
    expect(operands(r)).toContain('r|*|users|*|data->>theme')
  })

  it('keeps the established keys beside a key that cannot be named (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "type Key = 'unused'",
        'declare const key: Key',
        `await supabase.rpc('${FN}', { n: 1, extra: 2, [key]: undefined })`
      )
    )
    expect(failing(r)).toEqual([])
    expect(keySets(r)[0]).toEqual({ keys: ['extra', 'n'], maybe: ['extra', 'n'] })
  })
})

describe('F7: key uncertainty reaches construction and grading', () => {
  it('warns at a computed rpc key whose candidates are incomplete (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "type Key = 'k1' | 'extra'",
        "export async function load(key: Key = 'k1') {",
        "  if (key !== 'extra') return",
        "  return await supabase.rpc('s119_wide', {",
        '    a: 1,',
        '    [key]: 2,',
        '  })',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([7])
  })

  it('keeps the earlier operand beside a held singleton key (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const key = { name: 'col' }",
        "key.name = 'other'",
        "const config = { col: 'data->>theme', [key.name]: 'username' }",
        "await supabase.from('users').select('*').eq(config.col, 'dark')"
      )
    )
    expect(failing(r)).toEqual([])
    expect(operands(r).sort()).toEqual(['r|*|users|*|data->>theme', 'r|*|users|*|username'])
  })
})

describe('F8: an optional member short-circuits to the undefined alternative', () => {
  it('plans the star operands where an optional base lacks the property (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const compact: boolean',
        'const config = compact',
        "  ? { view: { columns: 'username' as const } }",
        '  : {}',
        "await supabase.from('users')",
        '  .select(config.view?.columns)',
        "  .eq('data->>theme', 'dark')"
      )
    )
    expect(failing(r)).toEqual([])
    expect(operands(r).sort()).toEqual([
      'r|*|users|*|data->>theme',
      'r|*|users|username|data->>theme',
    ])
  })
})

describe('F15: template substitution keeps successful alternatives and nested loss', () => {
  it('keeps the candidate of a recoverable substitution beside an unresolved one (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'export function load(flag: boolean, n: 1 | 2) {',
        '  const suffix = flag ? 1 : n',
        '  if (suffix !== 1) return',
        "  return supabase.from('users').select(`name${suffix}:username` as const)",
        '}'
      )
    )
    expect(selects(r)).toContain('r|*|users|name1:username')
  })

  const DB = {
    'db.ts': program(
      'declare const supabase: any',
      "export const first = supabase.from('users')",
      'export const second = 1'
    ),
  }
  const keyed = (key: string): Result =>
    across(
      [
        "import * as db from './db'",
        'let name: string',
        "name = 'first'",
        'export async function load() {',
        `  const q = db[${key}].select('*')`,
        '  q.csv()',
        '  await q',
        '}',
      ],
      DB
    )

  it('grades a template key around a written variable as the variable itself (the witness)', () => {
    const direct = keyed('name')
    const template = keyed('`${name}`')
    expect(escaped(direct, 'app.ts')).toContain(5)
    expect(escaped(template, 'app.ts')).toEqual(escaped(direct, 'app.ts'))
    expect(failing(template)).toEqual(failing(direct))
  })
})

describe('F16: an inline intermediate container is part of the explain path', () => {
  it('warns at an explain bag read through an inline computed spread (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const field = { name: 'options' }",
        'const box = {',
        '  opts: ({',
        '    options: { analyze: true },',
        '    ...{',
        "      [field.name]: { analyze: true, format: 'json' },",
        '    },',
        '  }).options,',
        '}',
        "await supabase.from('users').select('username').explain(box.opts)"
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([11])
  })
})

describe('F17: computed rpc keys are read within the discovery budget', () => {
  it('resolves a long chain of conditionals naming a key quickly (the witness)', () => {
    const levels = Array.from({ length: 22 }, (_, i) => `const v${i + 1} = flag ? v${i} : v${i}`)
    const started = Date.now()
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const flag: boolean',
        "const v0 = 'extra'",
        ...levels,
        "await supabase.rpc('s119_wide', { a: 1, [v22]: 2 })"
      )
    )
    expect(Date.now() - started).toBeLessThan(2_000)
    expect(failing(r)).toEqual([])
    // conf67 F5: conditionals that agree prove no definite write, so the key is a maybe-key (the conservative lower bound)
    expect(keySets(r)[0]).toEqual({ keys: ['a', 'extra'], maybe: ['extra'] })
  })
})
