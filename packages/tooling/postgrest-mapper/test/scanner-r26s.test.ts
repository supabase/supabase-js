import { FAILING_COVERAGE } from '../src'
import { scan } from './helpers'

const failing = (r: ReturnType<typeof scan>): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const warned = (r: ReturnType<typeof scan>, kind: string): number[] =>
  r.coverage.filter((c) => c.kind === kind).map((c) => c.location.line)

const widening = (...lines: number[]): [string, number][] =>
  lines.map((l) => ['discarded-widening', l])

// postgrest-js builders change their URL in place: a call whose result is not the value that is finally awaited still
// changes the request of the builder that is. The consumer types only see the awaited expression's type.
describe('a discarded subexpression', () => {
  it('is a discarded widening in a logical, conditional, void or sequence expression', () => {
    const r = scan(`
      function f(enabled: boolean) {
        const q = supabase.rpc('function_returning_row')
        enabled && q.eq('username', 'missing')
        enabled || q.eq('username', 'missing')
        enabled ? q.eq('username', 'missing') : undefined
        void q.eq('username', 'missing')
        ;(q.eq('username', 'missing'), 0)
        enabled && (q.limit(1), q.order('username'))
      }
    `)
    expect(failing(r)).toEqual(widening(4, 5, 6, 7, 8, 9, 9))
  })

  it('is one in a sequence whose last expression is used', () => {
    const r = scan(`
      function f() {
        const q = supabase.rpc('function_returning_row')
        const n = (q.eq('username', 'missing'), 1)
        return n
      }
    `)
    expect(failing(r)).toEqual(widening(4))
  })

  it('reads an embed filter the same way on a relation', () => {
    const r = scan(`
      async function f(enabled: boolean) {
        const t = supabase.from('messages').select('id, channels(slug)')
        enabled && t.eq('channels.slug', 'a')
        enabled && t.eq('id', 1)
        await t
      }
    `)
    expect(failing(r)).toEqual(widening(4))
  })

  it('does not take a value that is used for one', () => {
    const r = scan(`
      async function f(enabled: boolean) {
        const q = supabase.rpc('function_returning_row')
        const a = await (enabled ? q.eq('username', 'missing') : undefined)
        const p = supabase.rpc('function_returning_row')
        const b = enabled && (await p.limit(1))
        return [a, b]
      }
    `)
    expect(failing(r)).toEqual([])
  })
})

describe('a builder used after a call that changed it in place', () => {
  it('is a discarded widening when the first call went to another variable', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        const filtered = q.eq('username', 'missing')
        await q.throwOnError()
        return filtered
      }
    `)
    expect(failing(r)).toEqual(widening(5))
  })

  it('is one when the first call was awaited', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        await q.eq('username', 'missing')
        await q
      }
    `)
    expect(failing(r)).toEqual(widening(5))
  })

  it('is one for an embed filter of a relation', () => {
    const r = scan(`
      async function f() {
        const t = supabase.from('messages').select('id, channels(slug)')
        const a = t.eq('channels.slug', 'a')
        await t
        return a
      }
    `)
    expect(failing(r)).toEqual(widening(5))
  })

  it('reads a harmless call, a builder used once and a bare query builder as such', () => {
    const r = scan(`
      async function f() {
        const t = supabase.from('users').select('username')
        const a = t.eq('username', 'x')
        await t
        const users = supabase.from('users')
        await users.select('id')
        await users.select('username')
        const q = supabase.rpc('function_returning_row')
        const b = q.throwOnError()
        await q
        const c = supabase.rpc('function_returning_row')
        await c.eq('username', 'missing')
        return [a, b]
      }
    `)
    expect(failing(r)).toEqual([])
  })
})

describe('a builder the scanner cannot follow', () => {
  it('warns where a `let`, an annotated const, a field or an assignment holds it', () => {
    const r = scan(`
      class C {
        q = supabase.rpc('function_returning_row')
        constructor() {
          this.p = supabase.rpc('function_returning_row')
        }
      }
      async function f() {
        let a = supabase.rpc('function_returning_row')
        const b: Builder = supabase.rpc('function_returning_row')
        let c
        c = supabase.rpc('function_returning_row')
        const d = supabase.rpc('function_returning_row')
        let e = d
        a.eq('username', 'missing')
        await a
        return [b, c, e]
      }
    `)
    expect(warned(r, 'escaped-builder')).toEqual([3, 5, 9, 10, 12, 14])
  })

  it('does not warn for a const that is traced, nor for a reassigned builder that has no root', () => {
    const r = scan(`
      async function f(cond: boolean) {
        const a = supabase.rpc('function_returning_row')
        const b = a
        let update = supabase.from('users')
        if (cond) update = update.neq('username', 'b')
        await b
        return update
      }
    `)
    // only the `let`: its value is the chain the scanner has no variable to follow
    expect(warned(r, 'escaped-builder')).toEqual([5])
  })
})

describe('a discarded modifier that changes the response', () => {
  it('is a discarded widening on a held builder, whatever the root and its cardinality', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_set_of_rows')
        q.maybeSingle()
        q.single()
        q.csv()
        q.geojson()
        q.explain()
        q.stripNulls()
        const t = supabase.from('users').select('username')
        t.maybeSingle()
        await q
        await t
      }
    `)
    expect(failing(r)).toEqual(widening(4, 5, 6, 7, 8, 9, 11))
    // no function name to grade it by: it fails whatever the function returns
    expect(r.coverage.filter((c) => c.rpc !== undefined)).toEqual([])
  })

  it('is not one for a chain written out, nor for a modifier that leaves the response alone', () => {
    const r = scan(`
      function f() {
        supabase.from('users').select('username').maybeSingle()
        supabase.rpc('function_returning_row').single()
        const q = supabase.rpc('function_returning_row')
        q.throwOnError()
        q.abortSignal(signal)
        q.rollback()
      }
    `)
    expect(failing(r)).toEqual([])
  })
})

describe('a discarded reselection', () => {
  it('is a discarded widening on a held relation builder', () => {
    const r = scan(`
      async function f() {
        const q = supabase.from('best_friends').select('id, actual:first_user')
        q.select('actual:third_wheel')
        const w = supabase.from('users').insert({ username: 'a' })
        w.select('username')
        await q
        await w
      }
    `)
    expect(failing(r)).toEqual(widening(4, 6))
  })

  it('is not one for a bare query builder, which a select does not change', () => {
    const r = scan(`
      async function f() {
        const users = supabase.from('users')
        users.select('id')
        await users.select('username')
      }
    `)
    expect(failing(r)).toEqual([])
  })
})

// A function that always answers with a set keeps its array shape and row type through a root filter, `limit`,
// `range` or `order`: the generator grades those by the planned function (`rpc` names it). What can change the shape
// stays a finding without one.
describe('a discarded root operation on an rpc builder', () => {
  it('names the functions of the root, and only for operations that touch the root alone', () => {
    const r = scan(`
      async function f(name: string) {
        const q = supabase.rpc('function_returning_set_of_rows')
        if (name) q.eq('username', name)
        q.limit(1)
        q.range(0, 1)
        q.order('username')
        q.match({ username: name })
        q.or('username.eq.a')
        q.eq('channels.slug', 'a')
        q.limit(1, { referencedTable: 'channels' })
        q.select('username')
        await q
      }
    `)
    const rpcs = (line: number) =>
      r.coverage.find((c) => c.location.line === line)?.rpc?.map((t) => t.function)
    for (const line of [4, 5, 6, 7, 8, 9]) {
      expect(rpcs(line)).toEqual(['function_returning_set_of_rows'])
    }
    for (const line of [10, 11, 12]) expect(rpcs(line)).toBeUndefined()
    expect(failing(r)).toEqual(widening(4, 5, 6, 7, 8, 9, 10, 11, 12))
  })

  it('names them on the use of a builder after a call that changed it, but not once a call changes the shape', () => {
    const r = scan(`
      async function f(name: string) {
        const q = supabase.rpc('function_returning_set_of_rows')
        const a = q.eq('username', name)
        await q
        const p = supabase.rpc('function_returning_set_of_rows')
        const b = p.eq('username', name)
        const c = p.maybeSingle()
        await p
        await Promise.all([a, b, c])
      }
    `)
    // line 10: `b` and `c` share the request of `p` and each misses a change the other made (r28s: a request is what
    // changes, not a binding), so a use of either is reported as well
    expect(failing(r)).toEqual(widening(5, 8, 9, 10, 10))
    const rpcs = (line: number) =>
      r.coverage.find((c) => c.location.line === line)?.rpc?.map((t) => t.function)
    expect(rpcs(5)).toEqual(['function_returning_set_of_rows'])
    expect(rpcs(8)).toEqual(['function_returning_set_of_rows'])
    expect(rpcs(9)).toBeUndefined()
  })

  it('has no function name when the name does not resolve', () => {
    const r = scan(`
      async function f(name: string, fn: string) {
        const q = supabase.rpc(fn)
        q.eq('username', name)
        await q
      }
    `)
    expect(r.coverage.filter((c) => c.rpc !== undefined)).toEqual([])
  })
})
