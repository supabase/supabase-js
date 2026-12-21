import { FAILING_COVERAGE, ModuleGraph, scanFiles } from '../src'
import { classify, discoverStrings } from '../src/resolve'
import { operands, probeOf, scan, selects } from './helpers'

// Round 68, the engine slice. review round 67 findings F1-F8 and F16, each reproduced from its witness: the shared
// operations (choice, projection, construction, binding expansion) keep the evidence they compose, and a definite write
// needs the frozen syntactic proof.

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

const COLUMNS = {
  'columns.ts': program("export const compact = 'id'", "export const full = 'id, username'"),
}

describe('F1: a default keeps the evidence of the absence it replaces', () => {
  it('warns at a default a held object chose by its absence (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'const patch: { extra?: object } = {}',
        'patch.extra = { toJSON() { return undefined } }',
        'const { extra: chosen = {} } = patch',
        "await supabase.rpc('s119_wide', {",
        '  a: 1,',
        '  extra: chosen,',
        '}).throwOnError()'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([7])
  })

  it('warns at a default destructured out of a spread of the held object (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'const patch: { extra?: object } = {}',
        'patch.extra = { toJSON() { return undefined } }',
        'const { extra: chosen = {} } = { ...patch }',
        "await supabase.rpc('s119_wide', {",
        '  a: 1,',
        '  extra: chosen,',
        '}).throwOnError()'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([7])
  })

  it('stays quiet on a default out of an object nothing else reads (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'const patch: { extra?: object } = {}',
        'const { extra: chosen = {} } = patch',
        "await supabase.rpc('s119_wide', { a: 1, extra: chosen }).throwOnError()"
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })
})

describe('F2: a projection of a written value keeps its loss', () => {
  it('warns at a hook an incomplete key may select out of a loaded namespace (the witness)', () => {
    const r = across(
      [
        "import * as values from './values'",
        'declare const supabase: any',
        "export async function load(key: keyof typeof values = 'safe') {",
        "  return await supabase.rpc('s119_wide', {",
        '    a: 1,',
        '    extra: values[key],',
        '  }).throwOnError()',
        '}',
      ],
      {
        'values.ts': program(
          'export const safe = 1',
          'export const hook = { toJSON() { return undefined } }'
        ),
      }
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r, 'app.ts')).toEqual([6])
  })

  it('warns at a hook a string index reads out of a written tuple (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'const items = [{ toJSON() { return undefined } }] as const',
        "await supabase.rpc('s119_wide', {",
        '  a: 1,',
        "  extra: items['0'],",
        '}).throwOnError()'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5])
  })

  it('stays quiet on a string index into a tuple of plain values (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'const items = [{ n: 1 }] as const',
        "await supabase.rpc('s119_wide', { a: 1, extra: items['0'] }).throwOnError()"
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })
})

describe('F3: a computed rpc key that names nothing keeps its location', () => {
  it('warns at a key of an unresolved type beside a written key (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "type Slot = 'extra'",
        'export async function send(slot: Slot) {',
        "  return await supabase.rpc('s119_wide', {",
        '    a: 1,',
        '    [slot]: 2,',
        '  })',
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([6])
  })
})

describe('F4: an alternative that is no object literal establishes no key', () => {
  it('keeps every key a maybe-key beside a parameter alternative (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'export function send(flag: boolean, base: { a: number }) {',
        "  return supabase.rpc('s119_wide', flag ? { a: 1, extra: 2 } : base)",
        '}'
      )
    )
    expect(failing(r)).toEqual([])
    expect(keySets(r)[0]).toEqual({ keys: ['a', 'extra'], maybe: ['a', 'extra'] })
  })
})

describe('F5: a definite write needs the syntactic proof', () => {
  it('keeps the column before a spread of a held object (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const patch: { col?: 'username' } = { col: 'username' }",
        'delete patch.col',
        'const cfg = {',
        "  col: 'data->>theme' as const,",
        '  ...patch,',
        '}',
        "await supabase.from('users').select('*').eq(cfg.col, 'dark')"
      )
    )
    expect(failing(r)).toEqual([])
    expect(operands(r).sort()).toEqual(['r|*|users|*|data->>theme', 'r|*|users|*|username'])
  })

  it('keeps the column before a template key read out of a held object (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const key = { name: 'col' }",
        "key.name = 'other'",
        'const cfg = {',
        "  col: 'data->>theme' as const,",
        "  [`${key.name}`]: 'username' as const,",
        '}',
        "await supabase.from('users').select('*').eq(cfg.col, 'dark')"
      )
    )
    expect(failing(r)).toEqual([])
    expect(operands(r).sort()).toEqual(['r|*|users|*|data->>theme', 'r|*|users|*|username'])
  })

  it('establishes no rpc key that conditionals agree on (the witness)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const flag: boolean',
        "const k = flag ? 'extra' : 'extra'",
        "await supabase.rpc('s119_wide', { a: 1, [k]: 2 })"
      )
    )
    expect(failing(r)).toEqual([])
    expect(keySets(r)[0]).toEqual({ keys: ['a', 'extra'], maybe: ['extra'] })
  })

  it('replaces the column before an inline spread that writes it (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        'const cfg = {',
        "  col: 'data->>theme' as const,",
        "  ...{ col: 'username' as const },",
        '}',
        "await supabase.from('users').select('*').eq(cfg.col, 'dark')"
      )
    )
    expect(failing(r)).toEqual([])
    expect(operands(r)).toEqual(['r|*|users|*|username'])
  })

  it('establishes an rpc key a constant names (control)', () => {
    const r = scan(
      program(
        'declare const supabase: any',
        "const k = 'extra'",
        "await supabase.rpc('s119_wide', { a: 1, [k]: 2 })"
      )
    )
    expect(failing(r)).toEqual([])
    expect(keySets(r)[0]).toEqual({ keys: ['a', 'extra'], maybe: [] })
  })
})

describe('F6: an optional member of a nullish base is undefined', () => {
  it.each([['undefined'], ['null']])(
    'plans the star and its operand for an optional member of %s (the witness)',
    (nullish) => {
      const r = scan(
        program(
          'declare const supabase: any',
          'declare const compact: boolean',
          `const view = compact ? { columns: 'username' as const } : ${nullish}`,
          "await supabase.from('users').select(view?.columns).eq('data->>theme', 'dark')"
        )
      )
      expect(failing(r)).toEqual([])
      expect(selects(r).sort()).toEqual(['r|*|users|*', 'r|*|users|username'])
      expect(operands(r).sort()).toEqual([
        'r|*|users|*|data->>theme',
        'r|*|users|username|data->>theme',
      ])
    }
  )
})

describe('F7: a write a spread survives keeps its causes', () => {
  it('warns at the incomplete namespace key a spread writes (the witness)', () => {
    const r = across(
      [
        "import * as columns from './columns'",
        'declare const supabase: any',
        'export async function load(',
        '  flag: boolean,',
        "  key: keyof typeof columns = 'compact'",
        ') {',
        '  const bag = {',
        "    projection: 'id' as const,",
        '    ...(flag ? { projection: columns[key] } : {}),',
        '  }',
        "  return await supabase.from('users').select(bag.projection)",
        '}',
      ],
      COLUMNS
    )
    expect(failing(r)).toEqual([])
    expect(selects(r).sort()).toEqual(['r|*|users|id'])
    expect(escaped(r, 'app.ts')).toEqual([9])
  })

  it('keeps the held initializer of a declared set a spread writes (the witness)', () => {
    const { node, scope, access } = probeOf({
      'app.ts': program(
        "const holder = { col: 'username' as const }",
        "holder.col = 'username'",
        "const col: 'username' | 'status' = holder.col",
        'const cfg = { ...{ col } }',
        'probe(cfg.col)'
      ),
    })
    expect(classify(node, scope, access).kind).toBe('changed')
  })
})

describe('F8: a template keeps the causes of its substitutions', () => {
  it('keeps the incomplete namespace key a substitution reads (the witness)', () => {
    const { node, scope } = probeOf({
      'app.ts': program(
        "import * as columns from './columns'",
        "export function load(key: keyof typeof columns = 'compact') {",
        '  probe(`id,${columns[key]}` as const)',
        '}'
      ),
      ...COLUMNS,
    })
    const strings = discoverStrings(node, scope)
    expect(strings.values).toEqual(['id,id'])
    expect(strings.complete).toBe(false)
    expect(strings.gaps.map((g) => g.key?.node.name)).toContain('key')
    expect(strings.keys.map((k) => k.node.name)).toEqual(['key'])
  })

  it('keeps an unresolved substitution beside one that resolves (the witness)', () => {
    const { node, scope } = probeOf({
      'app.ts': program(
        'declare const flag: boolean',
        'declare function pick(): string',
        "probe(`id,${flag ? pick() : 'username'}`)"
      ),
    })
    const strings = discoverStrings(node, scope)
    expect(strings.values).toEqual(['id,username'])
    expect(strings.gaps.filter((g) => g.kind === 'unresolved').map((g) => g.node.type)).toEqual([
      'CallExpression',
    ])
  })
})

describe('F16: the proof path reads no computed key', () => {
  it('classifies a member beside a long chain of conditionals quickly (the witness)', () => {
    const levels = Array.from({ length: 22 }, (_, i) => `const v${i + 1} = flag ? v${i} : v${i}`)
    const started = Date.now()
    const r = scan(
      program(
        'declare const supabase: any',
        'declare const flag: boolean',
        "const v0 = 'extra'",
        ...levels,
        "const bag = { [v22]: 1, col: 'username' as const }",
        "await supabase.from('users').select(bag.col)"
      )
    )
    expect(Date.now() - started).toBeLessThan(2_000)
    expect(failing(r)).toEqual([])
    expect(selects(r)).toEqual(['r|*|users|username'])
  })
})
