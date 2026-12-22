import { FAILING_COVERAGE, MAX_CALL_REQUESTS, MAX_RESOLVED_VALUES } from '../src'
import { operands, scan, selects } from './helpers'

/** `'p0' | 'p1' | ...`: a union of `n` string literal types */
const union = (n: number, prefix: string): string =>
  Array.from({ length: n }, (_, i) => `'${prefix}${i}'`).join(' | ')

/** The kinds of the findings that fail a run, in source order */
const kinds = (r: ReturnType<typeof scan>): string[] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => c.kind)

describe('a parameter annotated with string literal types', () => {
  it('stands for each of its literals in from, select, filters and order', () => {
    const r = scan(`
      export function list(table: 'a' | 'b', cols: 'x' | 'y, z', col: 'k' | 'j', sort: 'id' | 'name') {
        return supabase.from(table).select(cols).eq(col, 1).order(sort)
      }
    `)
    expect(selects(r)).toEqual(['r|*|a|x', 'r|*|a|y, z', 'r|*|b|x', 'r|*|b|y, z'])
    // every relation x select x column, an order column apart from a filter column
    expect(operands(r)).toHaveLength(2 * 2 * 2 + 2 * 2 * 2)
    expect(operands(r)).toContain('r|*|a|y, z|k')
    expect(operands(r)).toContain('r|*|b|x|j')
    expect(operands(r)).toContain('r|*|b|y, z|name')
    expect(kinds(r)).toEqual([])
  })

  it('takes one literal, arrow functions, methods and parenthesised or template literal types', () => {
    const r = scan(`
      const f = (t: 'one') => supabase.from(t).select('a')
      class C {
        m(t: ('two' | 'three')) { return supabase.from(t).select('b') }
      }
      function g(t: \`four\`) { return supabase.from(t).select('c') }
    `)
    expect(selects(r)).toEqual(['r|*|four|c', 'r|*|one|a', 'r|*|three|b', 'r|*|two|b'])
  })

  it('reads the select, the relation and a referencedTable alike', () => {
    const r = scan(`
      function f(t: 'a' | 'b', e: 'x' | 'y') {
        return supabase.from(t).select('id, x(id), y(id)').order('id', { referencedTable: e })
      }
    `)
    // round 64 (scope4 §3): the order is planned on every table the option may name
    expect(operands(r)).toEqual([
      'r|*|a|id, x(id), y(id)|x#id',
      'r|*|a|id, x(id), y(id)|y#id',
      'r|*|a|id, x(id), y(id)|@x',
      'r|*|a|id, x(id), y(id)|@y',
      'r|*|b|id, x(id), y(id)|x#id',
      'r|*|b|id, x(id), y(id)|y#id',
      'r|*|b|id, x(id), y(id)|@x',
      'r|*|b|id, x(id), y(id)|@y',
    ])
  })

  it('leaves every other kind of parameter unresolved', () => {
    const r = scan(`
      type Col = 'a' | 'b'
      function optional(t?: 'a' | 'b') { supabase.from(t) }
      function wide(t: string) { supabase.from(t) }
      function mixed(t: 'a' | string) { supabase.from(t) }
      function nullable(t: 'a' | undefined) { supabase.from(t) }
      function alias(t: Col) { supabase.from(t) }
      function keys(t: keyof Foo) { supabase.from(t) }
      function generic<T extends 'a' | 'b'>(t: T) { supabase.from(t) }
      function destructured({ t }: { t: 'a' | 'b' }) { supabase.from(t) }
      function rest(...t: 'a'[]) { supabase.from(t) }
      function number(t: 1 | 2) { supabase.from(t) }
    `)
    expect(r.selects).toEqual([])
    // round 60: a defaulted parameter of literal types resolves as an annotated one (scanner-r60p F5)
    expect(kinds(r)).toEqual(Array(10).fill('unresolved-relation'))
  })

  it('stops at an inner binding of the same name', () => {
    const r = scan(`
      function f(t: 'a' | 'b') {
        const inner = (t: string) => supabase.from(t).select('inner')
        {
          let t = other()
          supabase.from(t).select('block')
        }
        function g() { const t = 'c'; return supabase.from(t).select('const') }
        return supabase.from(t).select('outer')
      }
      supabase.from(t).select('outside')
    `)
    expect(selects(r)).toEqual(['r|*|a|outer', 'r|*|b|outer', 'r|*|c|const'])
    expect(kinds(r)).toEqual(['unresolved-relation', 'unresolved-relation', 'unresolved-relation'])
  })

  it('reads the parameter of an enclosing function from a nested one that does not shadow it', () => {
    const r = scan(`
      function f(t: 'a' | 'b') {
        return () => supabase.from(t).select('nested')
      }
    `)
    expect(selects(r)).toEqual(['r|*|a|nested', 'r|*|b|nested'])
    expect(kinds(r)).toEqual([])
  })

  it('reports a literal type of more than the resolvable number of alternatives, a const one too', () => {
    const wide = union(MAX_RESOLVED_VALUES + 1, 't')
    const r = scan(`
      function f(t: ${wide}) { supabase.from(t).select('a') }
      const c: ${wide} = 't0'
      supabase.from(c).select('b')
      function ok(t: ${union(MAX_RESOLVED_VALUES, 'u')}) { supabase.from(t).select('c') }
    `)
    expect(r.selects).toHaveLength(MAX_RESOLVED_VALUES)
    expect(selects(r)[0]).toBe('r|*|u0|c')
    expect(
      r.coverage
        .filter((c) => FAILING_COVERAGE.has(c.kind))
        .map((c) => [c.kind, c.location.line, c.reason])
    ).toEqual([
      ['unresolved-relation', 2, `a type of more than ${MAX_RESOLVED_VALUES} literals`],
      ['unresolved-relation', 4, `a type of more than ${MAX_RESOLVED_VALUES} literals`],
    ])
  })
})

describe('a parameter annotated with a list of string literal types', () => {
  const lists: [string, string][] = [
    [`cols: ('id' | 'name')[]`, ''],
    [`cols: readonly ('id' | 'name')[]`, ''],
    [`cols: Array<'id' | 'name'>`, ''],
    [`cols: ReadonlyArray<'id' | 'name'>`, ''],
    [`cols: readonly ['id', 'name']`, ''],
    [`cols: ['id']`, ''],
    [`cols: C`, `<C extends readonly ('id' | 'name')[]>`],
    [`cols: C`, `<C extends ['id', 'name']>`],
  ]
  it.each(lists)('plans a select of it like the star (%s%s)', (param, generics) => {
    const r = scan(`
      function f${generics}(${param}) {
        return supabase.from('t').select(cols).eq('x', 1)
      }
    `)
    // the star, no finding, and the operands belong to the star
    expect(selects(r)).toEqual(['r|*|t|*'])
    expect(kinds(r)).toEqual([])
    expect(operands(r)).toEqual(['r|*|t|*|x'])
  })

  it('maps to the star on a mutation and on an rpc too', () => {
    const r = scan(`
      function f(cols: readonly ('id' | 'name')[]) {
        supabase.from('t').insert({}).select(cols)
        supabase.rpc('fn').select(cols)
      }
    `)
    expect(selects(r)).toEqual(['f|*|fn():POST|*', 'w|*|t|*'])
    expect(kinds(r)).toEqual([])
  })

  it('is not a column or a relation name', () => {
    const r = scan(`
      function f(cols: ('id' | 'name')[]) {
        supabase.from(cols).select('a')
        supabase.from('t').select('a').eq(cols, 1)
      }
    `)
    expect(kinds(r)).toEqual(['unresolved-relation', 'unresolved-operand'])
    expect(r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => c.reason)).toEqual([
      'a list of columns, not a string',
      'a list of columns, not a string',
    ])
  })

  it('leaves a list of anything but literals, an optional one and a shadowed Array unresolved', () => {
    const r = scan(`
      function wide(cols: string[]) { supabase.from('t').select(cols) }
      function mixed(cols: ('id' | string)[]) { supabase.from('t').select(cols) }
      function optional(cols?: ('id' | 'name')[]) { supabase.from('t').select(cols) }
      function tuple(cols: ['id', string]) { supabase.from('t').select(cols) }
      function nested(cols: ('id' | 'name')[][]) { supabase.from('t').select(cols) }
      function constrained<C extends string[]>(cols: C) { supabase.from('t').select(cols) }
      function unconstrained<C>(cols: C) { supabase.from('t').select(cols) }
      function outer<C extends ('id')[]>() { return (cols: C) => supabase.from('t').select(cols) }
      function nullable(cols: ('id' | 'name')[] | undefined) { supabase.from('t').select(cols) }
    `)
    expect(kinds(r)).toEqual(Array(9).fill('unresolved-select'))
  })

  it('does not take a type named Array or ReadonlyArray that the file declares for the global one', () => {
    const local = scan(`
      type Array<T> = { items: T }
      function f(cols: Array<'id'>) { supabase.from('t').select(cols) }
      function g(cols: ReadonlyArray<'id'>) { supabase.from('t').select(cols) }
    `)
    // only the declared one is not the global
    expect(kinds(local)).toEqual(['unresolved-select'])

    const imported = scan(`
      import type { ReadonlyArray } from './lists'
      function f(cols: ReadonlyArray<'id'>) { supabase.from('t').select(cols) }
      function g(cols: Array<'id'>) { supabase.from('t').select(cols) }
    `)
    expect(kinds(imported)).toEqual(['unresolved-select'])

    const typeParam = scan(`
      function f<Array>(cols: Array<'id'>) { supabase.from('t').select(cols) }
      function g(cols: Array<'id'>) { supabase.from('t').select(cols) }
    `)
    expect(kinds(typeParam)).toEqual(['unresolved-select'])
    expect(local.coverage[0]!.location.line).toBe(3)
    expect(imported.coverage[0]!.location.line).toBe(3)
    expect(typeParam.coverage[0]!.location.line).toBe(2)
  })

  it('stops at an inner binding of the same name', () => {
    const r = scan(`
      function f(cols: ('id' | 'name')[]) {
        const inner = (cols: string[]) => supabase.from('t').select(cols)
        return supabase.from('t').select(cols)
      }
    `)
    expect(kinds(r)).toEqual(['unresolved-select'])
    expect(r.coverage[0]!.location.line).toBe(3)
  })
})

describe('the requests one call plans', () => {
  it('are bounded: a call whose alternatives multiply past the limit plans nothing and is located', () => {
    const side = Math.sqrt(MAX_CALL_REQUESTS)
    const r = scan(`
      function f(t: ${union(side, 't')}, s: ${union(side, 's')}, c: ${union(2, 'c')}) {
        const q = supabase.from(t).select(s)
        q.eq('one', 1)
        q.eq(c, 1)
      }
    `)
    // exactly the limit passes, and the call that doubles it is reported at the column
    expect(r.selects).toHaveLength(MAX_CALL_REQUESTS)
    expect(operands(r)).toHaveLength(MAX_CALL_REQUESTS)
    expect(r.coverage).toEqual([
      {
        kind: 'unresolved-operand',
        location: expect.objectContaining({ line: 5, column: 14 }),
        reason: `the alternatives multiply to ${2 * MAX_CALL_REQUESTS} requests (${side} relations or functions x ${side} selects x 2 columns), more than ${MAX_CALL_REQUESTS}`,
        request: expect.anything(),
      },
    ])
  })

  it('bound a select the same way', () => {
    const r = scan(`
      function f(t: ${union(MAX_RESOLVED_VALUES, 't')}, s: ${union(5, 's')}) {
        supabase.from(t).select(s)
      }
    `)
    expect(r.selects).toEqual([])
    expect(r.coverage).toEqual([
      {
        kind: 'unresolved-select',
        location: expect.objectContaining({ line: 3, column: 33 }),
        reason: expect.stringContaining('multiply to 1280 requests'),
        request: expect.anything(),
      },
    ])
  })

  it('bound three 256-way unions before they are expanded', () => {
    const wide = union(MAX_RESOLVED_VALUES, 'w')
    const r = scan(`
      function f(t: ${wide}, s: ${wide}, c: ${wide}) {
        supabase.from(t).select(s).eq(c, 1)
      }
    `)
    expect(r.selects).toEqual([])
    expect(r.operands).toEqual([])
    expect(kinds(r)).toEqual(['unresolved-select', 'unresolved-operand'])
  })
})

describe('the requests one call plans across schemas', () => {
  it('count each schema of a select, before anything is expanded', () => {
    const r = scan(`
      function f(db: ${union(MAX_RESOLVED_VALUES, 'db')}, t: ${union(32, 't')}, s: ${union(32, 's')}) {
        supabase.schema(db).from(t).select(s)
      }
    `)
    expect(r.selects).toEqual([])
    expect(r.coverage).toEqual([
      {
        kind: 'unresolved-select',
        location: expect.objectContaining({ line: 3, column: 44 }),
        reason: expect.stringContaining(
          `multiply to ${256 * 32 * 32} requests (32 relations or functions x 256 schemas x 32 selects)`
        ),
        request: expect.anything(),
      },
    ])
  })

  it('count each schema of an operand', () => {
    const r = scan(`
      function f(db: ${union(40, 'db')}, c: ${union(30, 'c')}) {
        supabase.schema(db).from('t').select('id').eq(c, 1)
      }
    `)
    expect(r.selects).toHaveLength(1)
    expect(r.operands).toEqual([])
    expect(r.coverage).toEqual([
      {
        kind: 'unresolved-operand',
        location: expect.objectContaining({ line: 3, column: 55 }),
        reason: expect.stringContaining(
          'multiply to 1200 requests (1 relations or functions x 40 schemas x 1 selects x 30 columns)'
        ),
        request: expect.anything(),
      },
    ])
  })

  it('plan a call whose schemas keep it within the limit', () => {
    const r = scan(`
      function f(db: ${union(2, 'db')}, t: ${union(32, 't')}, s: ${union(16, 's')}, c: ${union(1, 'c')}) {
        supabase.schema(db).from(t).select(s).eq(c, 1)
      }
    `)
    expect(r.selects).toHaveLength(32 * 16)
    expect(r.selects.every((x) => x.target.schemas.length === 2)).toBe(true)
    expect(r.operands).toHaveLength(32 * 16)
    expect(kinds(r)).toEqual([])
  })
})

describe('the implicit select of an rpc call', () => {
  it('counts the schemas and functions it plans, like a select written out', () => {
    const r = scan(`
      function f(db: ${union(32, 'db')}, fn: ${union(33, 'fn')}) {
        supabase.schema(db).rpc(fn)
      }
    `)
    expect(r.selects).toEqual([])
    expect(r.coverage).toEqual([
      {
        kind: 'unresolved-select',
        location: expect.objectContaining({ line: 3, column: 29 }),
        reason: `the alternatives multiply to ${32 * 33} requests (33 relations or functions x 32 schemas), more than ${MAX_CALL_REQUESTS}`,
        request: expect.anything(),
      },
    ])
  })

  it('is planned while the call stays within the limit', () => {
    const r = scan(`
      function f(db: ${union(32, 'db')}, fn: ${union(32, 'fn')}) {
        supabase.schema(db).rpc(fn)
      }
    `)
    expect(r.selects).toHaveLength(32)
    expect(r.selects.every((x) => x.target.schemas.length === 32)).toBe(true)
    expect(kinds(r)).toEqual([])
  })
})

describe('a discarded chain', () => {
  it('reports a match on an embed that a later call hides, not the root filter it ends with', () => {
    const r = scan(`
      function f() {
        const q = supabase.from('messages').select('id, channels(id)')
        q.match({ 'channels.id': -1 }).eq('id', 1)
        q.eq('channels.slug', 'a').limit(1).order('id')
        q.match({ id: 1 }).eq('id', 1)
        q.eq('id', 1).limit(1)
      }
    `)
    expect(r.coverage.map((c) => [c.kind, c.location.line])).toEqual([
      ['discarded-widening', 4],
      ['discarded-widening', 5],
    ])
  })

  it('reports a filter on a JSON path of an embed, but not on a JSON path of the root', () => {
    const r = scan(`
      function f() {
        const q = supabase.from('s20_notes').select('id, s20_accounts(id)')
        q.match({ 's20_accounts.metadata->>tier': 'free' })
        q.eq('s20_accounts.metadata->tier', 'free')
        q.match({ 'metadata->>tier': 'free' })
        q.eq('metadata->a.b', 'free')
      }
    `)
    expect(r.coverage.map((c) => [c.kind, c.location.line])).toEqual([
      ['discarded-widening', 4],
      ['discarded-widening', 5],
    ])
  })

  it('reports a referencedTable filter or OR group that a later call hides, not the root forms', () => {
    const r = scan(`
      function f() {
        const q = supabase.from('s20_notes').select('id, s20_accounts(id)')
        q.filter('id', 'eq', -1, { referencedTable: 's20_accounts' }).eq('id', 1)
        q.or('id.eq.-1', { referencedTable: 's20_accounts' }).eq('id', 1)
        q.filter('id', 'eq', -1).eq('id', 1)
        q.or('id.eq.-1').eq('id', 1)
        q.filter('id', 'eq', -1, { referencedTable: '' }).eq('id', 1)
      }
    `)
    expect(r.coverage.map((c) => [c.kind, c.location.line])).toEqual([
      ['discarded-widening', 4],
      ['discarded-widening', 5],
    ])
  })

  it('reports a discarded referencedTable call whose alternatives include an embed, not only root ones', () => {
    const r = scan(`
      function f(flag: boolean) {
        const q = supabase.from('s20_notes').select('id, s20_accounts(id)')
        q.filter('id', 'eq', -1, { referencedTable: flag ? 's20_accounts' : '' }).eq('id', 1)
        q.or('id.eq.-1', { referencedTable: flag ? 's20_accounts' : '' }).eq('id', 1)
        q.filter('id', 'eq', -1, { referencedTable: flag ? '' : '' }).eq('id', 1)
        q.or('id.eq.-1', { referencedTable: flag ? '' : '' }).eq('id', 1)
      }
    `)
    // round 36: an option that is not a constant is a warning at its call, not a finding
    expect(r.coverage.map((c) => [c.kind, c.location.line])).toEqual([
      ['escaped-builder', 4],
      ['escaped-builder', 5],
      ['escaped-builder', 6],
      ['escaped-builder', 7],
    ])
  })

  it('reports nothing for a chain consumed by then, catch or finally, but still a discarded one', () => {
    const r = scan(`
      function f() {
        supabase.from('messages').select('id, channels(id)').eq('channels.id', 1).then(handle)
        supabase.from('messages').select('id, channels(id)').eq('channels.id', 1).then(handle).catch(log)
        supabase.from('messages').select('id, channels(id)').eq('channels.id', 1).finally(done)
        const q = supabase.from('messages').select('id, channels(id)')
        q.eq('channels.id', 1).limit(1)
      }
    `)
    expect(r.coverage.map((c) => [c.kind, c.location.line])).toEqual([['discarded-widening', 7]])
  })

  it('reports nothing for a chain that is used', () => {
    const r = scan(`
      async function f() {
        const p = supabase.from('messages').select('id, channels(id)')
        const a = p.match({ 'channels.id': -1 }).eq('id', 1)
        const q = supabase.from('messages').select('id, channels(id)')
        await q.match({ 'channels.id': -1 }).eq('id', 1)
        const r = supabase.from('messages').select('id, channels(id)')
        return r.match({ 'channels.id': -1 }).eq('id', 1)
      }
    `)
    expect(kinds(r)).toEqual([])
  })
})

describe('a filter on an embed whose column is resolved from a type', () => {
  it('is a warning: a column that is not a constant is not seen (round 36)', () => {
    const r = scan(`
      function f(col: 'id' | 'channels.slug') {
        const q = supabase.from('messages').select('id, channels(slug)')
        q.eq(col, 1)
      }
    `)
    expect(kinds(r)).toEqual([])
    expect(r.coverage.map((c) => [c.kind, c.location.line])).toEqual([['escaped-builder', 4]])
    expect(operands(r)).toEqual([
      'r|*|messages|id, channels(slug)|channels.slug',
      'r|*|messages|id, channels(slug)|id',
    ])
  })

  it('is no widening when its column is a root column, which a discarded filter leaves alone', () => {
    const r = scan(`
      function f(col: 'id' | 'message') {
        const q = supabase.from('messages').select('id, channels(slug)')
        q.eq(col, 1)
      }
    `)
    expect(kinds(r)).toEqual([])
  })
})

describe('receivers that are not a client', () => {
  it('leaves ReadableStream.from and Temporal.Instant.from alone, assigned or returned directly', () => {
    const r = scan(`
      export const a = ReadableStream.from(chunks)
      export function b(value: string) { return Temporal.Instant.from(value) }
      export const c = globalThis.Temporal.Instant.from(text)
      export const d = Temporal['Instant'].from(text)
    `)
    expect(r.selects).toEqual([])
    expect(r.coverage).toEqual([])
    expect(r.fallbacks).toEqual([])
  })

  it('still scans the other Instant and Temporal receivers, and a client called Stream', () => {
    const r = scan(`
      supabase.from('a').select('x')
      clock.Instant.from('b').select('y')
      Instant.from('c').select('z')
      Temporal.from('d').select('w')
      ReadableStreamClient.from('e').select('v')
    `)
    expect(selects(r)).toEqual(['r|*|a|x', 'r|*|b|y', 'r|*|c|z', 'r|*|d|w', 'r|*|e|v'])
  })
})
