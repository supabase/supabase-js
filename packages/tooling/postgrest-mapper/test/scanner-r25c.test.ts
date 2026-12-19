import { FAILING_COVERAGE } from '../src'
import { scan } from './helpers'

const failing = (r: ReturnType<typeof scan>): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

// A filter, `limit`, `range`, `order` or `select` of an rpc mutates the request in place and may remove the one row of a
// call that answers with one (the response is then `null`), which only the type the call returns says. Dropping the
// result keeps the type of the bare call.
describe('a discarded operation on an rpc builder', () => {
  it('is a discarded widening for every operation that may remove the one result', () => {
    const r = scan(`
      function f() {
        const q = supabase.rpc('function_returning_row')
        q.eq('username', 'missing')
        q.match({ username: 'missing' })
        q.not('username', 'is', null)
        q.or('username.eq.missing')
        q.filter('username', 'eq', 'missing')
        q.limit(0)
        q.range(1, 2)
        q.order('username')
        q.select('username, best_friends!second_user!inner(id)')
      }
    `)
    expect(failing(r)).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12].map((l) => ['discarded-widening', l]))
  })

  it('reads every call of the chain that starts at a held builder', () => {
    const r = scan(`
      function f() {
        const q = supabase.rpc('function_returning_row')
        q.limit(1).eq('username', 'missing')
      }
    `)
    expect(failing(r)).toEqual([
      ['discarded-widening', 4],
      ['discarded-widening', 4],
    ])
  })

  it('reports nothing for a chain written out from the rpc call: it is never awaited', () => {
    const r = scan(`
      function f() {
        supabase.rpc('function_returning_row').eq('username', 'missing')
        supabase.schema('public').rpc('function_returning_row').limit(0)
      }
    `)
    expect(failing(r)).toEqual([])
  })

  it('reports nothing for a builder that is used, nor for the same operations on a table', () => {
    const r = scan(`
      async function f() {
        const p = supabase.rpc('function_returning_row')
        const a = p.eq('username', 'missing')
        const q = supabase.rpc('function_returning_row')
        await q.eq('username', 'missing')
        supabase.rpc('function_returning_row').eq('username', 'missing').then(handle)
        const t = supabase.from('users').select('username')
        t.eq('username', 'missing')
        t.limit(0)
        const r = supabase.rpc('function_returning_row')
        return r.limit(1)
      }
    `)
    expect(failing(r)).toEqual([])
  })

  it('does not see an alias that leaves the code that traced it', () => {
    // the builder came in as a parameter: no root, so nothing is known of what is discarded on it
    const r = scan(`
      function f(q: PostgrestFilterBuilder<any, any, any, any>) {
        q.eq('username', 'missing')
      }
    `)
    expect(failing(r)).toEqual([])
  })
})
