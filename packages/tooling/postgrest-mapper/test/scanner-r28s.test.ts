import { FAILING_COVERAGE } from '../src'
import { scan, selects } from './helpers'

const failing = (r: ReturnType<typeof scan>): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const warned = (r: ReturnType<typeof scan>, kind: string): number[] =>
  r.coverage.filter((c) => c.kind === kind).map((c) => c.location.line)

const widening = (...lines: number[]): [string, number][] =>
  lines.map((l) => ['discarded-widening', l])

// postgrest-js builders change their request in place, so what a held builder sends is decided by every call made on
// the request, through any variable that holds it. A binding keeps the type of the calls that made it only.
describe('a request shared by const aliases', () => {
  it('is a discarded widening when the original is used after a change made through an alias', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        const alias = q
        await alias.eq('username', 'missing')
        const { data } = await q.throwOnError()
        return data
      }
    `)
    expect(failing(r)).toEqual(widening(6))
  })

  it('is one when the alias was made before the change and is used after it', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        const alias = q
        await q.eq('username', 'missing')
        await alias
      }
    `)
    expect(failing(r)).toEqual(widening(6))
  })

  it('is one for the uses of a builder and of the alias made after the change', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        await q.eq('username', 'missing')
        const alias = q
        await alias
      }
    `)
    expect(failing(r)).toEqual(widening(5, 6))
  })

  it('reads response modifiers, reselections and embed filters through an alias the same way', () => {
    const r = scan(`
      async function f() {
        const t = supabase.from('messages').select('id, channels(slug)')
        const t2 = t
        const a = t2.eq('channels.slug', 'a')
        const p = supabase.rpc('function_returning_set_of_rows')
        const p2 = p
        const m = p2.maybeSingle()
        const w = supabase.from('users').insert({ username: 'a' })
        const w2 = w
        const s = w2.select('username')
        await t
        await p
        await w
        return [a, m, s]
      }
    `)
    expect(failing(r)).toEqual(widening(12, 13, 14))
  })

  it('is not one for the builder a change returned, for independent requests, nor without a change', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        const filtered = q.eq('username', 'missing')
        await filtered
        const a = supabase.rpc('function_returning_row')
        const b = supabase.rpc('function_returning_row')
        await a.eq('username', 'missing')
        await b
        const c = supabase.rpc('function_returning_row')
        const alias = c
        await alias
        await c.throwOnError()
      }
    `)
    expect(failing(r)).toEqual([])
  })
})

describe('the inputs of a promise combinator', () => {
  it('are a discarded widening when one changes the request another consumes', () => {
    const r = scan(`
      async function f() {
        const a = supabase.rpc('function_returning_row')
        await Promise.all([a.throwOnError(), a.limit(0)])
        const b = supabase.rpc('function_returning_row')
        await Promise.allSettled([b.throwOnError(), b.limit(0)])
        const c = supabase.rpc('function_returning_row')
        await Promise.race([c.throwOnError(), c.limit(0)])
        const d = supabase.rpc('function_returning_row')
        await Promise.any([d.throwOnError(), d.limit(0)])
      }
    `)
    expect(failing(r)).toEqual(widening(4, 6, 8, 10))
  })

  it('are one in either order, through an alias, and for the exact case of the review', () => {
    const r = scan(`
      async function f() {
        const a = supabase.rpc('function_returning_row')
        await Promise.all([a.limit(0), a.throwOnError()])
        const b = supabase.rpc('function_returning_row')
        const alias = b
        await Promise.all([alias.throwOnError(), b.limit(0)])
        const q = supabase.rpc('function_returning_row')
        const [first] = await Promise.all([q.throwOnError(), q.limit(0)])
        return first
      }
    `)
    expect(failing(r)).toEqual(widening(4, 7, 9))
  })

  it('are not one for independent requests, a derived builder, nor a change that is alone', () => {
    const r = scan(`
      async function f() {
        const a = supabase.rpc('function_returning_row')
        const b = supabase.rpc('function_returning_row')
        await Promise.all([a.limit(0), b.throwOnError()])
        await Promise.all([
          supabase.rpc('function_returning_row').limit(0),
          supabase.rpc('function_returning_row').throwOnError(),
        ])
        const c = supabase.rpc('function_returning_row')
        const filtered = c.limit(1)
        await Promise.all([filtered, filtered.throwOnError()])
        const d = supabase.rpc('function_returning_row')
        await Promise.all([d.limit(0)])
      }
    `)
    expect(failing(r)).toEqual([])
  })
})

describe('a const whose initializer the scanner cannot trace', () => {
  it('warns where a conditional, logical or sequence initializer holds the builder', () => {
    const r = scan(`
      function f(signal: AbortSignal, other: Builder) {
        const base = supabase.rpc('function_returning_row')
        const a = signal ? base.abortSignal(signal) : base
        const b = other || base
        const c = other ?? base
        const d = (log(), base)
        const e = (log(), base.limit(1))
        return [a, b, c, d, e]
      }
    `)
    expect(warned(r, 'escaped-builder')).toEqual([4, 4, 5, 6, 7, 8])
  })

  it('warns instead of passing the review case in silence', () => {
    const r = scan(`
      async function f(signal: AbortSignal) {
        const base = supabase.rpc('function_returning_row')
        const q = signal ? base.abortSignal(signal) : base
        q.limit(0)
        const { data } = await q.throwOnError()
        return data
      }
    `)
    expect(failing(r)).toEqual([])
    expect(warned(r, 'escaped-builder')).toEqual([4, 4])
  })

  it('warns where a named export hands the builder out', () => {
    const r = scan(`
      export const a = supabase.rpc('function_returning_row')
      const b = supabase.rpc('function_returning_row')
      const c = supabase.rpc('function_returning_row')
      export { b, c as d }
      export { e } from './other'
      export const rows = await supabase.from('users').select('username')
    `)
    expect(warned(r, 'escaped-builder')).toEqual([2, 5, 5])
  })

  it('does not warn for an initializer that resolves', () => {
    const r = scan(`
      async function f() {
        const a = supabase.rpc('function_returning_row')
        const b = a
        const c = (a).throwOnError()
        const d = supabase.from('users')!.select('username')
        await Promise.all([b, c, d])
      }
    `)
    expect(warned(r, 'escaped-builder')).toEqual([])
  })
})

// `PostgrestQueryBuilder.select()` / `insert()` / ... clone the state and build a new filter builder: a bare relation
// builder is reusable, and what is done to the builder of one call is not done to the bare one.
describe('a bare relation builder', () => {
  it('is not changed by what a select or a mutation made on a request of its own', () => {
    const r = scan(`
      async function f() {
        const users = supabase.from('users')
        await users.select('username').eq('username', 'supabot').single()
        await users.select('status')
        await users.insert({ username: 'a' }).select().single()
        await users.select('id, channels(slug)').eq('channels.slug', 'a')
        await users.update({ status: 'ONLINE' }).eq('id', 1).select().maybeSingle()
        users.select('username').maybeSingle()
        await users.select('id')
      }
    `)
    expect(failing(r)).toEqual([])
  })

  it('is not changed by what a held select of it went through, which is that request only', () => {
    const r = scan(`
      async function f() {
        const users = supabase.from('users')
        const q = users.select('username')
        const m = q.maybeSingle()
        await users.select('id')
        await q
        return m
      }
    `)
    expect(failing(r)).toEqual(widening(7))
  })
})

describe('cast and retry', () => {
  it('are builder methods: the call is planned, and a builder held through them is traced', () => {
    const r = scan(
      `
      async function f() {
        const a = supabase.rpc('function_returning_set_of_rows').retry(false)
        const b = supabase.rpc('function_returning_row').cast<number>()
        a.limit(1)
        await a
        return b
      }
    `,
      { defaultSchema: 'public' }
    )
    expect(selects(r).sort()).toEqual([
      'f|public|function_returning_row():POST|*',
      'f|public|function_returning_set_of_rows():POST|*',
    ])
  })

  it('warn where they hand a builder out', () => {
    const r = scan(`
      function f() {
        let a = supabase.rpc('function_returning_row').retry(false)
        let b = supabase.rpc('function_returning_row').cast<number>()
        return [a, b]
      }
    `)
    expect(warned(r, 'escaped-builder')).toEqual([3, 4])
  })
})

describe('what a discarded root operation names', () => {
  it('is the planned calls of its own root: schema, key set and method', () => {
    const r = scan(
      `
      async function f(name: string) {
        const q = supabase.rpc('postgrest_resolvable_with_override_function', { profile_id: 1 })
        q.limit(1)
        const p = supabase.schema('personal').rpc('get_status', { name_param: name }, { get: true })
        p.eq('name_param', 'a')
        const o = supabase.rpc('function_returning_set_of_rows')
        const a = o.limit(1)
        await o
        await q
        await p
        return a
      }
    `,
      { defaultSchema: 'public' }
    )
    const rpcs = (line: number) => r.coverage.find((c) => c.location.line === line)?.rpc
    expect(rpcs(4)).toEqual([
      {
        kind: 'f',
        schemas: ['public'],
        function: 'postgrest_resolvable_with_override_function',
        keys: ['profile_id'],
        method: 'POST',
      },
    ])
    expect(rpcs(6)).toEqual([
      {
        kind: 'f',
        schemas: ['personal'],
        function: 'get_status',
        keys: ['name_param'],
        // the value is a parameter: it may be undefined, which the request drops
        maybe: ['name_param'],
        method: 'GET',
      },
    ])
    // the use of a builder after a call that changed it names the root of that request
    expect(rpcs(9)).toEqual([
      {
        kind: 'f',
        schemas: ['public'],
        function: 'function_returning_set_of_rows',
        keys: [],
        method: 'POST',
      },
    ])
  })
})
