import { FAILING_COVERAGE, ModuleGraph, scanFiles } from '../src'
import { operands, scan, selects } from './helpers'

// Round 64 (the discovery engine). review round 63 findings, each reproduced from its witness: one discovery result
// (alternatives with their provenance, `complete`, `lost`) that every reader projects, finite computed members, explicit
// absence, represented defaults, initializer ownership fixed before any read, and bounded expansion.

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

describe('F1: a finite computed member of a local object is projected', () => {
  it('warns at a hook read through a constant key (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const key = 'payload'",
        'const box = {',
        '  payload: { toJSON() { return undefined } },',
        '}',
        "await supabase.rpc('s119_wide', {",
        '  a: 1,',
        '  extra: box[key],',
        '}).throwOnError()'
      )
    )
    expect(failing(r)).toEqual([])
    expect(keySets(r)).toEqual([{ keys: ['a', 'extra'], maybe: ['extra'] }])
    expect(escaped(r)).toEqual([8])
  })

  it('stays quiet on a plain value read through a constant key', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const key = 'payload'",
        "const box = { payload: { label: 'x' } }",
        "await supabase.rpc('s119_wide', { a: 1, extra: box[key] })"
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })
})

describe('F2: written evidence of a binding with no single initializer is kept', () => {
  it('warns at a hook assigned to a variable declared with no initializer (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'let extra: object',
        'extra = { toJSON() { return undefined } }',
        "await supabase.rpc('s119_wide', { a: 1, extra })"
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it('reads every initializer of a repeated var (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'export async function load(rename: boolean) {',
        "  var hook = 'toJSON'",
        '  if (rename) {',
        "    var hook = 'label'",
        '  }',
        "  return await supabase.rpc('s119_wide', {",
        '    a: 1,',
        '    extra: { [hook]() { return undefined } },',
        '  })',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(keySets(r)).toEqual([{ keys: ['a', 'extra'], maybe: ['extra'] }])
    expect(escaped(r)).toEqual([9])
  })
})

describe('F3: namespace discovery and public ownership travel together', () => {
  const VALUES = { 'values.ts': "export const item = { payload: { label: 'x' } }" }

  it('warns at a value read out of an export through an annotated key (the witness)', () => {
    const r = across(
      [
        "import * as values from './values'",
        'declare const supabase: any',
        'const replacement = {',
        "  label: 'x',",
        '  toJSON() { return undefined },',
        '}',
        'values.item.payload = replacement',
        "const key: keyof typeof values = 'item'",
        "await supabase.rpc('s119_wide', {",
        '  a: 1,',
        '  extra: values[key].payload,',
        '})',
      ],
      VALUES
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'app.ts')).toEqual([11])
  })

  it('warns at an order column read out of an export through an annotated key', () => {
    const r = across(
      [
        "import * as values from './values'",
        'declare const supabase: any',
        "const key: keyof typeof values = 'item'",
        "await supabase.from('messages').select('id').order(values[key].column)",
      ],
      { 'values.ts': "export const item = { column: 'id' }" }
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'app.ts')).toEqual([4])
  })
})

describe('F4: a spread keeps the evidence of the key that selected its source', () => {
  const VALUES = {
    'values.ts': program(
      'export const many = { args: { p: 1 } }',
      'export const one = { args: { p: undefined } }'
    ),
  }

  it('keeps the unknown-argument coverage beside the keys of a copied member (the witness)', () => {
    const r = across(
      [
        "import * as values from './values'",
        'declare const supabase: any',
        'export async function load(single: boolean) {',
        "  const choice = { key: 'many' }",
        "  if (single) choice.key = 'one'",
        "  if (choice.key !== 'one') return",
        '  const box = { ...values[choice.key] }',
        "  return await supabase.rpc('s106_pick', box.args)",
        '}',
      ],
      VALUES
    )
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['f|*|s106_pick(p):POST|*', 'f|*|s106_pick(?):POST|*'])
    expect(keySets(r)[0]).toEqual({ keys: ['p'], maybe: ['p'] })
    expect(escaped(r, 'app.ts')).toEqual([8])
  })
})

describe('F5: whole RPC arguments and computed keys are read through discovery', () => {
  const FN = 'polymorphic_function_with_named_and_unnamed_jsonb'

  it('reads the keys of a tuple element passed as the argument (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'const [args] = [{ n: 1, extra: 2 }] as const',
        `await supabase.rpc('${FN}', args)`
      )
    )
    expect(failing(r)).toEqual([])
    expect(keySets(r)).toEqual([{ keys: ['extra', 'n'], maybe: ['extra', 'n'] }])
  })

  it('reads a computed key that a tuple element names (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const [extra] = ['extra'] as const",
        `await supabase.rpc('${FN}', { n: 1, [extra]: 2 })`
      )
    )
    expect(failing(r)).toEqual([])
    expect(keySets(r)).toEqual([{ keys: ['extra', 'n'], maybe: ['extra'] }])
  })

  it('intersects the established keys of alternative argument objects', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const flag: boolean',
        "await supabase.rpc('s106_pick', flag ? { p: 1, q: 2 } : { p: 3 })"
      )
    )
    expect(failing(r)).toEqual([])
    expect(keySets(r)[0]).toEqual({ keys: ['p', 'q'], maybe: ['q'] })
  })
})

describe('F6: initializer ownership does not depend on the order files are scanned in', () => {
  const COLUMNS = program(
    '{',
    "  var projection = 'username' as const",
    '}',
    'export { projection }'
  )
  const APP = program(
    "import { projection } from './columns'",
    'declare const supabase: any',
    "await supabase.from('users').select(projection)"
  )

  function scanInOrder(first: 'app' | 'columns'): Result {
    const app = { fileName: 'app.ts', sourceText: APP }
    const columns = { fileName: 'columns.ts', sourceText: COLUMNS }
    const modules = new ModuleGraph()
    modules.add(app.fileName, app.sourceText)
    modules.add(columns.fileName, columns.sourceText)
    return scanFiles(first === 'app' ? [app, columns] : [columns, app], { modules })
  }

  it('plans the block-scoped var initializer whichever file comes first (the witness)', () => {
    const appFirst = scanInOrder('app')
    const columnsFirst = scanInOrder('columns')
    expect(failing(appFirst)).toEqual([])
    expect(selects(appFirst)).toEqual(['r|*|users|username'])
    expect(appFirst.coverage).toEqual(columnsFirst.coverage)
    expect(selects(appFirst)).toEqual(selects(columnsFirst))
  })
})

describe('F7: an absent property is the undefined alternative of a member', () => {
  it('plans the star operands where a base lacks the selected property (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const compact: boolean',
        "const config: { columns?: 'username' } =",
        "  compact ? { columns: 'username' } : {}",
        "await supabase.from('users')",
        '  .select(config.columns)',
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

describe('F9: a destructuring default is one of the alternatives', () => {
  it('reads a defaulted GET flag as true (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'export async function load(options: { read?: true }) {',
        '  const { read = true } = options',
        '  const q = supabase',
        "    .rpc('function_returning_row', {}, { get: read })",
        "    .select('*', { head: true })",
        '  q.csv()',
        '  return await q',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
  })

  it('follows the builder a defaulted namespace key names, and warns at the key (the witness)', () => {
    const r = across(
      [
        "import * as db from './db'",
        'export async function load(options: { key?: "first" }) {',
        "  const { key = 'first' } = options",
        "  const q = db[key].select('*')",
        '  q.csv()',
        '  await q',
        '}',
      ],
      {
        'db.ts': program(
          'declare const supabase: any',
          "export const first = supabase.from('users')",
          "export const second = supabase.from('users')"
        ),
      }
    )
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|users|*'])
    expect(escaped(r, 'app.ts')).toContain(4)
  })
})

describe('F14: numeric and boolean substitutions are read through discovery', () => {
  it('substitutes a numeric tuple element into a template (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'const [suffix] = [1] as const',
        "await supabase.from('users').select(`name${suffix}:username` as const)"
      )
    )
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|users|name1:username'])
  })
})

describe('F15: shared alternatives are expanded once', () => {
  it('resolves a long chain of conditionals over one value quickly (the witness)', () => {
    const levels = Array.from({ length: 24 }, (_, i) => `const v${i + 1} = flag ? v${i} : v${i}`)
    const started = Date.now()
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const flag: boolean',
        "const v0 = 'x'",
        ...levels,
        "await supabase.rpc('s119_wide', { a: 1, extra: v24 })"
      )
    )
    expect(Date.now() - started).toBeLessThan(2_000)
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['f|*|s119_wide(a,extra):POST|*'])
  })
})
