import { COLUMN_METHODS, scanFiles, scanSource } from '../src'
import { operands, scan, selects } from './helpers'

describe('relations and selects', () => {
  it('records a read select under the relation and exposed schemas', () => {
    const r = scan(`supabase.from('todos').select('id, title')`)
    expect(selects(r)).toEqual(['r|*|todos|id, title'])
  })

  it('keeps the raw cooked select, whitespace included', () => {
    const r = scan(`supabase.from('t').select('a,b')\nsupabase.from('t').select(' a , b ')`)
    expect(selects(r)).toEqual(['r|*|t| a , b ', 'r|*|t|a,b'])
  })

  it('defaults a bare select() to *', () => {
    expect(selects(scan(`supabase.from('t').select()`))).toEqual(['r|*|t|*'])
    expect(selects(scan(`supabase.from('t').select(undefined)`))).toEqual(['r|*|t|*'])
  })

  it('records a mutation with .select() as a write representation', () => {
    const r = scan(`
      supabase.from('t').insert({ a: 1 }).select('a')
      supabase.from('t').update({ a: 1 }).eq('id', 1).select()
      supabase.from('t').upsert({ a: 1 }).select('a, b')
      supabase.from('t').delete().eq('id', 1).select('id')
    `)
    expect(selects(r)).toEqual(['w|*|t|*', 'w|*|t|a', 'w|*|t|a, b', 'w|*|t|id'])
  })

  it('records no select for a mutation without .select()', () => {
    const r = scan(`supabase.from('t').insert({ a: 1 })`)
    expect(r.selects).toEqual([])
    expect(r.fallbacks).toEqual([])
  })

  it('keeps reads and writes of one relation apart', () => {
    const r = scan(`
      supabase.from('t').select('a')
      supabase.from('t').insert({}).select('a')
    `)
    expect(selects(r)).toEqual(['r|*|t|a', 'w|*|t|a'])
  })

  it('applies .schema() before and after resolution of the schema', () => {
    const r = scan(`
      supabase.schema('private').from('t').select('a')
      supabase.schema(cond ? 'a' : 'b').from('t').select('b')
    `)
    expect(selects(r)).toEqual(['r|a,b|t|b', 'r|private|t|a'])
  })

  it('reports an unresolved schema and falls back to every exposed schema', () => {
    const r = scan(`supabase.schema(name).from('t').select('a')`)
    expect(selects(r)).toEqual(['r|*|t|a'])
    expect(r.coverage.map((c) => c.kind)).toEqual(['unresolved-schema'])
  })

  it('expands exposed to the exposedSchemas option', () => {
    const r = scan(`supabase.from('t').select('a'); supabase.schema('x').from('t').select('b')`, {
      exposedSchemas: ['public', 'api'],
    })
    expect(selects(r)).toEqual(['r|api,public|t|a', 'r|x|t|b'])
  })

  it('sends a chain without .schema() to the default schema and one with an unresolved .schema() to every exposed schema', () => {
    const r = scan(
      `
      supabase.from('t').select('a')
      supabase.schema(name).from('t').select('b')
      supabase.schema('x').from('t').select('c')
    `,
      { exposedSchemas: ['public', 'api', 'x'], defaultSchema: 'public' }
    )
    expect(selects(r)).toEqual(['r|api,public,x|t|b', 'r|public|t|a', 'r|x|t|c'])
    expect(r.coverage.map((c) => c.kind)).toEqual(['unresolved-schema'])
  })

  it('keeps an unresolved .schema() on a function and a fallback pair wide', () => {
    const r = scan(
      `
      function load(q) { return q.select('x') }
      supabase.schema(name).from('t').select('a')
      supabase.rpc('f')
    `,
      { exposedSchemas: ['public', 'api'], defaultSchema: 'public' }
    )
    expect(r.fallbacks.map((f) => [f.target.name, f.schemas])).toEqual([
      ['f', ['public']],
      ['t', ['api', 'public']],
    ])
  })

  it('reads from a split chain through consts', () => {
    const r = scan(`
      const table = supabase.schema('s').from('t')
      const base = table.select('a, b')
      const filtered = base.eq('a', 1)
      filtered.order('b')
    `)
    expect(selects(r)).toEqual(['r|s|t|a, b'])
    expect(operands(r)).toEqual(['r|s|t|a, b|a', 'r|s|t|a, b|b'])
  })

  it('does not follow let, parameters or annotated consts', () => {
    const r = scan(`
      let a = supabase.from('t')
      a.select('x')
      function f(q) { q.select('y') }
      const b: Foo = supabase.from('t')
      b.select('z')
    `)
    expect(r.selects).toEqual([])
  })

  it('respects lexical shadowing of const bindings', () => {
    const r = scan(`
      const q = supabase.from('t')
      function f(q) { return q.select('inner') }
      q.select('outer')
    `)
    expect(selects(r)).toEqual(['r|*|t|outer'])
  })

  it('scans past cyclic aliases, which are not builders', () => {
    const r = scan(`
      const a = b; const b = a
      a.select('two')
      const s = s
      s.select('self')
      const x = y; const y = z; const z = x
      x.select('three')
      const q = supabase.from('t'); const alias = q
      alias.select('ok')
    `)
    expect(selects(r)).toEqual(['r|*|t|ok'])
  })

  it('handles the optional-chain, await, as and non-null wrappers', () => {
    const r = scan(`
      async function f() {
        await (supabase.from('t') as any).select('a')
        await supabase!.from('u')!.select('b')
        await supabase?.from('v')?.select('c')
      }
    `)
    expect(selects(r)).toEqual(['r|*|t|a', 'r|*|u|b', 'r|*|v|c'])
  })

  it('does not treat other from() receivers as clients', () => {
    const r = scan(`Array.from('x'); Buffer.from('abc'); Object.from('y').select('z')`)
    expect(r.selects).toEqual([])
    expect(r.fallbacks).toEqual([])
  })

  it('scans tsx', () => {
    const r = scan(
      `export const C = () => { const { data } = useQuery(() => supabase.from('todos').select('id')); return <div>{data}</div> }`,
      undefined,
      'c.tsx'
    )
    expect(selects(r)).toEqual(['r|*|todos|id'])
    expect(r.files[0].parseErrors).toBe(0)
  })
})

describe('string resolution', () => {
  it('resolves literals, templates, consts, conditionals, as const and parentheses', () => {
    const r = scan(`
      const rel = 'todos'
      const cols = \`id, title\`
      const sel = cond ? 'a' : (other ? 'b' : 'c')
      supabase.from(rel).select(cols)
      supabase.from('x').select(sel)
      supabase.from(('y' as const)).select(('z' as const))
      supabase.from('w').select(\`k\`)
    `)
    expect(selects(r)).toEqual([
      'r|*|todos|id, title',
      'r|*|w|k',
      'r|*|x|a',
      'r|*|x|b',
      'r|*|x|c',
      'r|*|y|z',
    ])
  })

  it('records a union from a conditional relation', () => {
    const r = scan(`supabase.from(cond ? 'a' : 'b').select('id')`)
    expect(selects(r)).toEqual(['r|*|a|id', 'r|*|b|id'])
  })

  it('cooks escapes in template and string literals', () => {
    const r = scan('supabase.from("t").select(`a\\n,b`); supabase.from("t").select("c\\u0020d")')
    expect(selects(r)).toEqual(['r|*|t|a\n,b', 'r|*|t|c d'])
  })

  it('leaves templates with substitutions unresolved', () => {
    const r = scan('supabase.from("t").select(`id, ${cols}`)')
    expect(r.selects).toEqual([])
    expect(r.coverage.map((c) => c.kind)).toEqual(['unresolved-select'])
  })

  it('leaves identifiers, calls and concatenation unresolved, and plans an annotated const and a let with a warning', () => {
    const r = scan(`
      let a = 'x'
      const b: string = 'y'
      supabase.from('t').select(name)
      supabase.from('t').select(fn())
      supabase.from('t').select('a' + 'b')
      supabase.from('t').select(a)
      supabase.from('t').select(b)
    `)
    // the annotated const is discovered as initialized (never proven): its unresolved select is a warning now; so is
    // the `let`, read at what it was written as (round 60: discovery keeps the initializer, the call sees `string`)
    expect(r.selects.map((x) => x.select)).toEqual(['x', 'y'])
    expect(r.coverage.map((c) => c.kind)).toEqual([
      ...Array(3).fill('unresolved-select'),
      'escaped-builder',
      'escaped-builder',
    ])
  })

  it('leaves a conditional with an unresolvable branch unresolved', () => {
    const r = scan(`supabase.from('t').select(cond ? 'a' : other)`)
    // round 60: discovery plans the alternative it resolves; the incomplete select still fails
    expect(r.selects.map((x) => x.select)).toEqual(['a'])
    expect(r.coverage.map((c) => c.kind)).toEqual(['unresolved-select'])
  })

  it('reports an unresolved relation and rpc name', () => {
    const r = scan(`supabase.from(name).select('a'); supabase.rpc(fn)`)
    expect(r.selects).toEqual([])
    expect(r.coverage.map((c) => c.kind).sort()).toEqual([
      'unresolved-function',
      'unresolved-relation',
    ])
  })

  it('terminates on self-referential consts', () => {
    const r = scan(`const a = a; const q = q.select('x'); supabase.from(a).select('b')`)
    expect(r.selects).toEqual([])
  })
})

describe('rpc', () => {
  it('records a POST rpc with its key set', () => {
    expect(selects(scan(`supabase.rpc('f', { b: 1, a: 2 })`))).toEqual(['f|*|f(a,b):POST|*'])
  })

  it('records an argument-less rpc with an empty key set', () => {
    expect(selects(scan(`supabase.rpc('f')`))).toEqual(['f|*|f():POST|*'])
    expect(selects(scan(`supabase.rpc('f', undefined)`))).toEqual(['f|*|f():POST|*'])
  })

  it('records GET and HEAD from literal options, head winning', () => {
    const r = scan(`
      supabase.rpc('a', {}, { get: true })
      supabase.rpc('b', {}, { head: true })
      supabase.rpc('c', {}, { head: true, get: true })
      supabase.rpc('d', {}, { get: false })
      supabase.rpc('e', {}, {})
    `)
    expect(selects(r)).toEqual([
      'f|*|a():GET|*',
      'f|*|b():HEAD|*',
      'f|*|c():HEAD|*',
      'f|*|d():POST|*',
      'f|*|e():POST|*',
    ])
  })

  // round 38: an object that the file reads again is `changed` (`classify`), so each object here is read once
  it('widens the booleans of a mutable const object, keeps them for inline and as const objects', () => {
    const r = scan(`
      const mutable = { get: true }
      const spread = { get: true }
      const aliased = { get: true }
      const alias = aliased
      const frozen = { get: true } as const
      const frozenAliased = { get: true } as const
      const frozenAlias = frozenAliased
      const flag = true
      const viaFlag = { get: flag }
      supabase.rpc('a', {}, mutable)
      supabase.rpc('b', {}, alias)
      supabase.rpc('c', {}, { get: true })
      supabase.rpc('d', {}, frozen)
      supabase.rpc('e', {}, frozenAlias)
      supabase.rpc('g', {}, { get: flag })
      supabase.rpc('h', {}, viaFlag)
      supabase.rpc('i', {}, { head: false } satisfies Opts)
      // a flag through a spread may be widened (\`{ ...spread }\` has \`get: boolean\`): every method
      supabase.rpc('j', {}, { ...spread })
    `)
    expect(selects(r)).toEqual([
      'f|*|a():GET|*',
      'f|*|a():POST|*',
      'f|*|b():GET|*',
      'f|*|b():POST|*',
      'f|*|c():GET|*',
      'f|*|d():GET|*',
      'f|*|e():GET|*',
      'f|*|g():GET|*',
      'f|*|h():GET|*',
      'f|*|h():POST|*',
      'f|*|i():POST|*',
      'f|*|j():GET|*',
      'f|*|j():HEAD|*',
      'f|*|j():POST|*',
    ])
  })

  it('records every possible method for non-literal options', () => {
    const r = scan(`
      supabase.rpc('a', {}, { get: flag })
      supabase.rpc('b', {}, opts)
      supabase.rpc('c', {}, { ...opts })
    `)
    expect(selects(r)).toEqual([
      'f|*|a():GET|*',
      'f|*|a():POST|*',
      'f|*|b():GET|*',
      'f|*|b():HEAD|*',
      'f|*|b():POST|*',
      'f|*|c():GET|*',
      'f|*|c():HEAD|*',
      'f|*|c():POST|*',
    ])
  })

  it('marks the key set unknown when the arguments are not a literal', () => {
    const r = scan(`supabase.rpc('f', args); supabase.rpc('g', { ...rest, a: 1 })`)
    // scope4 §3: g retains its recoverable key beside the unknown coverage
    expect(r.selects.map((s) => s.target.kind === 'f' && s.target.keys)).toEqual([
      null,
      ['a'],
      null,
    ])
  })

  it('records the select of a set-returning rpc and its operands', () => {
    const r = scan(`supabase.rpc('f', { a: 1 }).select('id, name').eq('id', 1).order('name')`)
    expect(selects(r)).toEqual(['f|*|f(a):POST|*', 'f|*|f(a):POST|id, name'])
    expect(operands(r)).toEqual(['f|*|f|id, name|id', 'f|*|f|id, name|name'])
  })

  it('honours .schema() on rpc', () => {
    expect(selects(scan(`supabase.schema('s').rpc('f')`))).toEqual(['f|s|f():POST|*'])
  })
})

describe('operands', () => {
  it('records every column-taking filter method', () => {
    const calls = COLUMN_METHODS.filter((m) => m !== 'not' && m !== 'filter' && m !== 'order')
    const source = calls.map((m) => `q.${m}('col_${m}', 1)`).join('\n')
    const r = scan(`const q = supabase.from('t').select('a')\n${source}`)
    expect(operands(r)).toEqual(calls.map((m) => `r|*|t|a|col_${m}`).sort())
  })

  it('records not, filter and order', () => {
    const r = scan(`
      supabase.from('t').select('a')
        .not('n', 'eq', 1)
        .filter('f', 'eq', 1)
        .order('o', { ascending: false })
    `)
    expect(operands(r)).toEqual(['r|*|t|a|f', 'r|*|t|a|n', 'r|*|t|a|o'])
  })

  it('records an order column apart from a filter on the same column', () => {
    const r = scan(`supabase.from('t').select('a, e(id)').order('e(id)').eq('e(id)', 1)`)
    expect(r.operands.map((o) => [o.operand, o.via])).toEqual([
      ['e(id)', 'column'],
      ['e(id)', 'order'],
    ])
  })

  it('records the keys of match', () => {
    const r = scan(`supabase.from('t').select('a').match({ x: 1, 'y z': 2, ['w']: 3 })`)
    expect(operands(r)).toEqual(['r|*|t|a|w', 'r|*|t|a|x', 'r|*|t|a|y z'])
  })

  it('records no match key when the object is not a literal', () => {
    expect(scan(`supabase.from('t').select('a').match(obj)`).operands).toEqual([])
    expect(scan(`supabase.from('t').select('a').match({ ...obj })`).operands).toEqual([])
  })

  it('records the columns of the conditions of an or tree', () => {
    const r = scan(`
      const c = 'k'
      const tree = [{ column: 'l', operator: 'eq', value: 1 }]
      supabase.from('t').select('a').or([
        { column: 'x', operator: 'eq', value: 1 },
        { and: [{ column: 'y', operator: 'gte', value: 1 }, { not: { column: 'z', operator: 'is', value: null } }] },
        { not: { or: [{ column: c, operator: 'eq', value: 1 }, { column: 'x', operator: 'eq', value: 2 }] } },
        { column: cond ? 'm' : 'n', operator: 'eq', value: 1 },
        ...tree,
      ])
    `)
    // conf69 F7: the conditions of a locally written tree a spread reads are planned
    expect(operands(r)).toEqual([
      'r|*|t|a|k',
      'r|*|t|a|l',
      'r|*|t|a|m',
      'r|*|t|a|n',
      'r|*|t|a|x',
      'r|*|t|a|y',
      'r|*|t|a|z',
    ])
    expect(r.operands.every((o) => o.via === 'column')).toBe(true)
  })

  it('follows a const tree and skips what is not literal in an or tree', () => {
    // round 64 (scope4 §1, structured or): a column written before a spread is a candidate, planned with a warning
    const r = scan(`
      const tree = [{ column: 'l', operator: 'eq', value: 1 }]
      supabase.from('t').select('a').or(tree)
      supabase.from('t').select('b').or([
        { column: dyn, operator: 'eq', value: 1 },
        { column: 'p', ...cond },
        { and: nested },
        { column: 'q', ...rest },
        cond,
        make(),
        null,
      ])
    `)
    expect(operands(r)).toEqual(['r|*|t|a|l', 'r|*|t|b|p', 'r|*|t|b|q'])
  })

  it('records no column for a string or', () => {
    expect(scan(`supabase.from('t').select('a').or('x.eq.1,y.eq.2')`).operands).toEqual([])
    expect(scan(`supabase.from('t').select('a').or(filters)`).operands).toEqual([])
  })

  it('records the columns of an or tree only on the root', () => {
    const r = scan(`
      supabase.from('t').select('a, e(id)')
        .or([{ column: 'x', operator: 'eq', value: 1 }], { referencedTable: 'e' })
        .or([{ column: 'y', operator: 'eq', value: 1 }], { referencedTable: '' })
        .or([{ column: 'w', operator: 'eq', value: 1 }], opts)
    `)
    // options that don't resolve might hold no table, so that column is recorded too
    expect(operands(r)).toEqual(['r|*|t|a, e(id)|w', 'r|*|t|a, e(id)|y', 'r|*|t|a, e(id)|@e'])
  })

  it('resolves the column like any string', () => {
    const r = scan(`
      const col = 'c'
      supabase.from('t').select('a').eq(col, 1).eq(cond ? 'x' : 'y', 2).eq(dyn, 3)
    `)
    expect(operands(r)).toEqual(['r|*|t|a|c', 'r|*|t|a|x', 'r|*|t|a|y'])
  })

  it('records @table for referencedTable and not the column', () => {
    const r = scan(`
      supabase.from('t').select('a, e(id)')
        .order('x', { referencedTable: 'e' })
        .limit(1, { referencedTable: 'e' })
        .range(0, 1, { referencedTable: 'e' })
        .or('x.eq.1', { referencedTable: 'e' })
        .filter('y', 'eq', 1, { referencedTable: 'e' })
    `)
    expect(operands(r)).toEqual(['r|*|t|a, e(id)|e#x', 'r|*|t|a, e(id)|@e'])
    expect(r.operands.map((o) => o.via)).toEqual(['order', 'referencedTable'])
  })

  it('accepts the deprecated foreignTable option', () => {
    const r = scan(`supabase.from('t').select('a').order('x', { foreignTable: 'e' })`)
    expect(operands(r)).toEqual(['r|*|t|a|e#x', 'r|*|t|a|@e'])
  })

  it('records the column of an order through one literal table apart from the root one', () => {
    const r = scan(`
      supabase.from('t').select('a, e(id, f(id))')
        .order('x')
        .order('x', { referencedTable: 'e' })
        .order('y', { referencedTable: 'e.f', ascending: false })
        .order('x', { referencedTable: 'e' })
    `)
    expect(operands(r)).toEqual([
      'r|*|t|a, e(id, f(id))|e#x',
      'r|*|t|a, e(id, f(id))|x',
      'r|*|t|a, e(id, f(id))|e.f#y',
      'r|*|t|a, e(id, f(id))|@e',
      'r|*|t|a, e(id, f(id))|@e.f',
    ])
  })

  it('records the column of an order through foreignTable only when referencedTable is absent', () => {
    const r = scan(`
      supabase.from('t').select('a')
        .order('x', { foreignTable: 'e' })
        .order('y', { referencedTable: 'f', foreignTable: 'e' })
        .order('z', { referencedTable: undefined, foreignTable: 'g' })
    `)
    expect(operands(r)).toEqual([
      'r|*|t|a|e#x',
      'r|*|t|a|f#y',
      'r|*|t|a|g#z',
      'r|*|t|a|@e',
      'r|*|t|a|@f',
      'r|*|t|a|@g',
    ])
  })

  it('keeps a definite option over a spread whose keys resolve and omit it, and lets one that writes it win', () => {
    const r = scan(`
      const DESC = { ascending: false } as const
      const OTHER = { referencedTable: 'f' } as const
      const NONE = { referencedTable: undefined } as const
      declare const rest: { referencedTable?: string }
      supabase.from('t').select('a, e(id), f(id)')
        .order('a1', { referencedTable: 'e' as const, ...{ ascending: false } })
        .order('a2', { referencedTable: 'e', ...DESC })
        .order('a3', { referencedTable: 'e', ...{ ...DESC } })
        .order('b1', { referencedTable: 'e', ...OTHER })
        .order('b2', { foreignTable: 'e', ...OTHER })
        .order('b3', { referencedTable: 'e', ...NONE })
        .order('c1', { referencedTable: 'e', ...rest })
    `)
    // `...rest` has keys the scan can't see: it may overwrite the table, as before; the table written before it is
    // kept beside the root (conf65 F12). A spread through a binding is no proven write (conf67 F5 / scope4 §1): the
    // table written before `...OTHER` and `...NONE` is kept beside the one it may write. A spread of a binding read
    // elsewhere (`DESC`, `OTHER`) is held evidence the table may be unset by, with no fallback: the root (conf71 F5); one
    // that may overwrite the fallback holds it too (`...OTHER` after `foreignTable`): the root of `b2` (r73 item 2)
    expect(operands(r)).toEqual([
      'r|*|t|a, e(id), f(id)|e#a1',
      'r|*|t|a, e(id), f(id)|e#a2',
      'r|*|t|a, e(id), f(id)|a2',
      'r|*|t|a, e(id), f(id)|e#a3',
      'r|*|t|a, e(id), f(id)|a3',
      'r|*|t|a, e(id), f(id)|e#b1',
      'r|*|t|a, e(id), f(id)|f#b1',
      'r|*|t|a, e(id), f(id)|b1',
      'r|*|t|a, e(id), f(id)|e#b2',
      'r|*|t|a, e(id), f(id)|f#b2',
      'r|*|t|a, e(id), f(id)|b2',
      'r|*|t|a, e(id), f(id)|e#b3',
      'r|*|t|a, e(id), f(id)|b3',
      'r|*|t|a, e(id), f(id)|e#c1',
      'r|*|t|a, e(id), f(id)|c1',
      'r|*|t|a, e(id), f(id)|@e',
      'r|*|t|a, e(id), f(id)|@f',
    ])
  })

  // round 64 (scope4 §3): an order is planned on every table it may name, the root one kept
  it('records the column of an order on each table it may name', () => {
    const r = scan(`
      supabase.from('t').select('a')
        .order('x', { referencedTable: c ? 'e' : 'f' })
        .order('y', { referencedTable: c ? '' : 'e' })
        .order('z', { referencedTable: dyn })
    `)
    expect(operands(r)).toEqual([
      'r|*|t|a|e#x',
      'r|*|t|a|f#x',
      'r|*|t|a|e#y',
      'r|*|t|a|y',
      'r|*|t|a|@e',
      'r|*|t|a|@f',
    ])
  })

  it('reads an option written after a spread as definite, and one before it as unknown', () => {
    const r = scan(`
      declare const rest: { ascending?: boolean; referencedTable?: string }
      supabase.from('t').select('a, e(id)')
        .order('x', { ...{ ascending: false }, referencedTable: 'e' })
        .order('y', { ...rest, referencedTable: 'e' })
        .order('z', { referencedTable: 'e', ...rest })
    `)
    // the last write wins, as at run time: `...rest` after `referencedTable` may overwrite it, and may not (conf65
    // F12: the recovered table stays beside the root)
    expect(operands(r)).toEqual([
      'r|*|t|a, e(id)|e#x',
      'r|*|t|a, e(id)|e#y',
      'r|*|t|a, e(id)|e#z',
      'r|*|t|a, e(id)|z',
      'r|*|t|a, e(id)|@e',
    ])
  })

  it('takes a const undefined referencedTable as absent, like the literal', () => {
    const r = scan(`
      const none = undefined
      supabase.from('t').select('a')
        .order('x', { referencedTable: none, foreignTable: 'e' })
        .order('y', { referencedTable: undefined, foreignTable: 'e' })
    `)
    expect(operands(r)).toEqual(['r|*|t|a|e#x', 'r|*|t|a|e#y', 'r|*|t|a|@e'])
  })

  it('leaves the order of an embed unplanned on an rpc or a mutation before its select', () => {
    const r = scan(`
      supabase.rpc('f').order('a', { referencedTable: 'e' }).select('id, e(id)')
      supabase.from('t').update({ x: 1 }).order('b', { referencedTable: 'e' }).select('id, e(id)')
      supabase.from('t').update({ x: 1 }).order('c', { referencedTable: 'e' })
      supabase.rpc('f').select('id, e(id)').order('d', { referencedTable: 'e' })
      supabase.from('t').update({ x: 1 }).select('id, e(id)').order('f', { referencedTable: 'e' })
      supabase.from('t').select().order('g', { referencedTable: 'e' })
      supabase.rpc('f').order('h')
    `)
    expect(operands(r)).toEqual([
      'f|*|f|*|h',
      'f|*|f|*|@e',
      'f|*|f|id, e(id)|e#d',
      'f|*|f|id, e(id)|@e',
      'r|*|t|*|e#g',
      'r|*|t|*|@e',
      'w|*|t|*|@e',
      'w|*|t|id, e(id)|e#f',
      'w|*|t|id, e(id)|@e',
    ])
  })

  it('resolves referencedTable through consts and conditionals', () => {
    const r = scan(`
      const e = 'e'
      supabase.from('t').select('a').limit(1, { referencedTable: e }).limit(1, { referencedTable: c ? 'f' : 'g' })
    `)
    expect(operands(r)).toEqual(['r|*|t|a|@e', 'r|*|t|a|@f', 'r|*|t|a|@g'])
  })

  it('treats an undefined or absent referencedTable as none', () => {
    const r = scan(`
      supabase.from('t').select('a')
        .order('x', { referencedTable: undefined })
        .order('y', { ascending: true })
        .limit(1)
        .or('z.eq.1')
    `)
    expect(operands(r)).toEqual(['r|*|t|a|x', 'r|*|t|a|y'])
  })

  it('treats an empty referencedTable as a root filter, like the runtime', () => {
    const r = scan(`
      supabase.from('t').select('a, e(id)')
        .filter('e.id', 'eq', 1, { referencedTable: '' })
        .order('x', { referencedTable: c ? '' : 'e' })
    `)
    // round 64 (scope4 §3): the order is planned on the embed too, the root entry kept
    expect(operands(r)).toEqual([
      'r|*|t|a, e(id)|e.id',
      'r|*|t|a, e(id)|e#x',
      'r|*|t|a, e(id)|x',
      'r|*|t|a, e(id)|@e',
    ])
    expect(r.operands.find((o) => o.operand === 'e.id')?.via).toBe('column')
  })

  it('records nothing for an unresolved referencedTable but keeps the select', () => {
    const r = scan(`supabase.from('t').select('a').order('x', { referencedTable: dyn })`)
    expect(r.operands).toEqual([])
    expect(selects(r)).toEqual(['r|*|t|a'])
  })

  it('keeps the column when the options are not a literal', () => {
    const r = scan(`supabase.from('t').select('a').order('x', opts)`)
    expect(operands(r)).toEqual(['r|*|t|a|x'])
  })

  it('attaches operands to the select current at that point', () => {
    const r = scan(`
      const q = supabase.from('t')
      q.select('a').eq('x', 1)
      q.select('b').eq('y', 1)
    `)
    expect(operands(r)).toEqual(['r|*|t|a|x', 'r|*|t|b|y'])
  })

  it('attaches operands of a re-select to the new select', () => {
    const r = scan(`supabase.from('t').insert({}).select('a').eq('x', 1)`)
    expect(operands(r)).toEqual(['w|*|t|a|x'])
  })

  it('attaches operands of a mutation without select to the default select', () => {
    const r = scan(`supabase.from('t').update({ a: 1 }).eq('id', 1)`)
    expect(operands(r)).toEqual(['w|*|t|*|id'])
  })

  it('ignores filter-named calls that are not on a recorded chain', () => {
    const r = scan(`list.eq('x', 1); other.order('y'); Array.from('t').eq('x', 1)`)
    expect(r.operands).toEqual([])
  })

  it('records every select of a union for each operand', () => {
    const r = scan(`supabase.from('t').select(c ? 'a' : 'b').eq('x', 1)`)
    expect(operands(r)).toEqual(['r|*|t|a|x', 'r|*|t|b|x'])
  })

  it('records rpc operands under the function', () => {
    const r = scan(`supabase.rpc('f', {}).eq('x', 1)`)
    expect(operands(r)).toEqual(['f|*|f|*|x'])
  })
})

describe('locations and determinism', () => {
  it('reports UTF-16 offsets, 1-based lines and columns', () => {
    const src = `// 😀\nsupabase.from('t').select('a')\n`
    const r = scan(src)
    const loc = r.selects[0].locations[0]
    expect(src.slice(loc.start, loc.end)).toBe(`'a'`)
    expect(loc).toMatchObject({ fileName: 'a.ts', line: 2, column: 27 })
  })

  it('counts CRLF as one line break', () => {
    const r = scan(`a\r\nb\r\nsupabase.from('t').select('a')`)
    expect(r.selects[0].locations[0].line).toBe(3)
  })

  it('locates a bare select() at the call', () => {
    const src = `supabase.from('t').select()`
    const loc = scan(src).selects[0].locations[0]
    expect(src.slice(loc.start, loc.end)).toBe('select()')
  })

  it('merges locations of one request across files, independent of file order', () => {
    const files = [
      { fileName: 'b.ts', sourceText: `supabase.from('t').select('a')` },
      {
        fileName: 'a.ts',
        sourceText: `supabase.from('t').select('a')\nsupabase.from('t').select('a')`,
      },
    ]
    const forward = scanFiles(files)
    const backward = scanFiles([...files].reverse())
    expect(forward).toEqual(backward)
    expect(forward.selects).toHaveLength(1)
    expect(forward.selects[0].locations.map((l) => [l.fileName, l.line])).toEqual([
      ['a.ts', 1],
      ['a.ts', 2],
      ['b.ts', 1],
    ])
  })

  it('reports parse errors without throwing', () => {
    const r = scan(`supabase.from('t').select('a'); const = ;`)
    expect(r.files[0].parseErrors).toBeGreaterThan(0)
  })

  it('does no I/O and works on empty input', () => {
    expect(scanSource('x.ts', '')).toEqual({
      selects: [],
      operands: [],
      fallbacks: [],
      coverage: [],
      files: [{ fileName: 'x.ts', parseErrors: 0, fallbackTruncated: false }],
    })
  })
})

describe('fallback pairs', () => {
  it('pairs a select that is not connected to a chain with every relation and function of the file', () => {
    const r = scan(`
      const cols = 'id, name'
      function load(q) { return q.select(cols) }
      supabase.from('a').select('x')
      supabase.from('b').insert({}).select('y')
      supabase.rpc('f', {})
    `)
    expect(r.fallbacks.map((f) => [f.select, f.target.kind, f.target.name, f.schemas])).toEqual([
      ['id, name', 'function', 'f', 'exposed'],
      ['id, name', 'relation', 'a', 'exposed'],
      ['id, name', 'relation', 'b', 'exposed'],
    ])
    const rel = r.fallbacks.find((f) => f.target.name === 'b')!
    expect(rel.target.kind === 'relation' && rel.target.kinds).toEqual(['r', 'w'])
    expect(rel.locations).toHaveLength(1)
  })

  it('does not pair a bare * select', () => {
    const r = scan(`function f(q) { return q.select() }; supabase.from('a').select('x')`)
    expect(r.fallbacks).toEqual([])
  })

  it('does not pair a select that resolved on a chain', () => {
    const r = scan(`supabase.from('a').select('x'); supabase.from('b').select('y')`)
    expect(r.fallbacks).toEqual([])
  })

  it('carries the schemas the relation was used with', () => {
    const r = scan(`
      function f(q) { return q.select('x') }
      supabase.schema('s1').from('a').select('i')
      supabase.schema('s2').from('a').select('i')
    `)
    expect(r.fallbacks[0].schemas).toEqual(['s1', 's2'])
  })

  it('widens to exposed schemas when one use has no schema', () => {
    const r = scan(
      `
      function f(q) { return q.select('x') }
      supabase.schema('s1').from('a').select('i')
      supabase.from('a').select('i')
    `,
      { exposedSchemas: ['public', 's1'] }
    )
    expect(r.fallbacks[0].schemas).toEqual(['public', 's1'])
  })

  it('is per file', () => {
    const r = scanFiles([
      { fileName: 'a.ts', sourceText: `function f(q) { return q.select('x') }` },
      { fileName: 'b.ts', sourceText: `supabase.from('t').select('y')` },
    ])
    expect(r.fallbacks).toEqual([])
  })

  it('caps the pairs of a file at 64 and flags the truncation', () => {
    const relations = Array.from({ length: 10 }, (_, i) => `supabase.from('r${i}').select('a')`)
    const selects = Array.from({ length: 10 }, (_, i) => `q.select('c${i}')`)
    const r = scan(`function f(q) { ${selects.join('; ')} }\n${relations.join('\n')}`)
    expect(r.fallbacks).toHaveLength(64)
    expect(r.files[0].fallbackTruncated).toBe(true)
  })

  it('does not flag a file at exactly 64 pairs', () => {
    const relations = Array.from({ length: 8 }, (_, i) => `supabase.from('r${i}').select('a')`)
    const selects = Array.from({ length: 8 }, (_, i) => `q.select('c${i}')`)
    const r = scan(`function f(q) { ${selects.join('; ')} }\n${relations.join('\n')}`)
    expect(r.fallbacks).toHaveLength(64)
    expect(r.files[0].fallbackTruncated).toBe(false)
  })
})
