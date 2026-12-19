import { FAILING_COVERAGE } from '../src'
import { scan } from './helpers'

const failing = (r: ReturnType<typeof scan>): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const escaped = (r: ReturnType<typeof scan>): number[] =>
  r.coverage.filter((c) => c.kind === 'escaped-builder').map((c) => c.location.line)

const widening = (...lines: number[]): [string, number][] =>
  lines.map((l) => ['discarded-widening', l])

// `q` is an rpc call that answers with one row: a `limit` on it may remove the row, which the type does not say. The
// expression under test is line 4.
const body = (expression: string): string => `
  async function f() {
    const q = supabase.rpc('function_returning_row')
    ${expression}
  }
`

// A builder that a position the scanner reads holds (an input of a promise combinator, the receiver of a call whose
// arguments are still being evaluated) is read only if what runs before it is consumed neither suspends nor touches
// its request. What does change it unconditionally is a finding; whatever else runs meanwhile (an `await` included)
// warns at the builder, next to the finding.
describe('a builder held while later code is evaluated', () => {
  it('is a discarded widening when a voided input changes it', () => {
    const r = scan(body('await Promise.all([q, void q.limit(0)])'))
    expect(failing(r)).toEqual(widening(4))
    expect(escaped(r)).toEqual([])
  })

  it.each([
    ['an awaited input', 'await Promise.all([q.throwOnError(), await q.limit(0)])'],
    [
      'an input of a combinator that is awaited in an input',
      'await Promise.all([q, await Promise.all([q.limit(0)])])',
    ],
    [
      'an argument of the call on the receiver',
      'await q.throwOnError().retry((await q.limit(0)).error !== null)',
    ],
    ['an argument of a call whose result is kept', "const p = q.eq('a', await q.limit(0))"],
    [
      'an argument of the result method of the combinator',
      'await Promise.all([q.throwOnError()]).then((rows) => rows, (await q.limit(0), undefined))',
    ],
  ])(
    'is a discarded widening, and a warning for the await, when %s changes it',
    (_, expression) => {
      const r = scan(body(expression))
      expect(failing(r)).toEqual(widening(4))
      expect(escaped(r)).toEqual([4])
    }
  )

  it('warns instead where the change runs only under a condition', () => {
    const r = scan(body('await Promise.all([q.throwOnError(), enabled && (await q.limit(0))])'))
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it.each([
    ['an await', 'await Promise.all([q.throwOnError(), await sleep()])'],
    ['an await in an argument', 'await q.throwOnError().retry((await sleep()) > 0)'],
    ['a use of the request', 'await Promise.all([q.throwOnError(), q.then((r) => r)])'],
    [
      'a call that does not change the type',
      'await Promise.all([q.throwOnError(), q.retry(false)])',
    ],
  ])('warns when %s runs while it is held', (_, expression) => {
    const r = scan(body(expression))
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it('warns when a yield runs while it is held', () => {
    const r = scan(`
      async function* f() {
        const q = supabase.rpc('function_returning_row')
        await Promise.all([q.throwOnError(), yield 1])
      }
    `)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it('warns when a filter of the same relation runs while it is held', () => {
    const r = scan(`
      async function f() {
        const q = supabase.from('users').select('username')
        await Promise.all([q.throwOnError(), q.eq('username', 'a')])
      }
    `)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it('stays silent where nothing that runs meanwhile suspends or reaches the request', () => {
    const r = scan(`
      async function f(items: number[]) {
        const q = supabase.rpc('function_returning_row')
        const other = supabase.rpc('function_returning_row')
        const [a, b] = await Promise.all([q.throwOnError(), other.limit(0)])
        const c = await q.throwOnError().retry(items.length > 0)
        const d = await Promise.all([q.throwOnError(), (() => 1)(), items.map(async () => await sleep())])
        const e = await supabase.rpc('function_returning_row').eq('id', await getId())
        const g = await Promise.all([supabase.rpc('function_returning_row').throwOnError(), await sleep()])
        await q.limit(0)
        return [a, b, c, d, e, g]
      }
    `)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })

  it('stays silent for sequential awaits of the same request', () => {
    const r = scan(`
      async function f() {
        const q = supabase.from('users').select('username')
        const first = await q.throwOnError()
        const second = await q.eq('username', 'a')
        return [first, second]
      }
    `)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })
})

describe('a return that a finalizer runs after', () => {
  it('warns for a combinator returned from a try with a finally', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        try {
          return Promise.all([q])
        } finally {
          await q.limit(0)
        }
      }
    `)
    expect(escaped(r)).toEqual([5])
  })

  it('warns for a combinator returned from the catch of a try with a finally', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        try {
          await work()
        } catch (e) {
          return Promise.all([q])
        } finally {
          log()
        }
      }
    `)
    expect(escaped(r)).toEqual([7])
  })

  it('warns when the try is nested in another that has a finally', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        try {
          try {
            return Promise.all([q])
          } catch (e) {
            log(e)
          }
        } finally {
          await q.limit(0)
        }
      }
    `)
    expect(escaped(r)).toEqual([6])
  })

  it('reads a return that nothing runs after', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        const a = supabase.rpc('function_returning_row')
        const b = supabase.rpc('function_returning_row')
        const c = supabase.rpc('function_returning_row')
        try {
          return await Promise.all([q])
        } finally {
          await q.limit(0)
        }
        try {
          return Promise.all([a])
        } catch (e) {
          log(e)
        }
        try {
          log()
        } finally {
          return Promise.all([b])
        }
        return Promise.all([c])
      }
    `)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })
})

describe('inputs that only escaped alternatives bring together', () => {
  it('are a warning, not a failure, for the exclusive inputs of the review', () => {
    const r = scan(`
      async function f(single: boolean) {
        const q = supabase.from('users').select('username')
        await Promise.all([
          !single && q,
          single && q.maybeSingle(),
        ])
      }
    `)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([5, 6])
  })

  it('are a warning where the change is an alternative and a later use reads the request', () => {
    const r = scan(`
      async function f(enabled: boolean) {
        const q = supabase.rpc('function_returning_row')
        const a = enabled ? q.limit(0) : 1
        const { data } = await q.throwOnError()
        return [a, data]
      }
    `)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4])
  })

  it('are a warning where a later alternative reads the request an alternative changed', () => {
    const r = scan(`
      async function f(enabled: boolean) {
        const q = supabase.rpc('function_returning_row')
        const a = enabled && q.limit(0)
        const b = enabled ? q : undefined
        return [a, b]
      }
    `)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4, 5])
  })

  it('stay a failure where both uses are in positions the scanner reads', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        const a = q.limit(0)
        const { data } = await q.throwOnError()
        return data
      }
    `)
    expect(failing(r)).toEqual(widening(5))
    expect(escaped(r)).toEqual([])
  })
})

describe('the expression of an export assignment', () => {
  it('warns where it exports a builder', () => {
    const r = scan(
      `
      const q = supabase.rpc('function_returning_row')
      export = q
    `,
      undefined,
      'a.cts'
    )
    expect(escaped(r)).toEqual([3])
  })
})

describe('the header a builder is given', () => {
  const header = (call: string, declarations = ''): number[] =>
    escaped(
      scan(`
        async function f(name: string, id: string) {
          ${declarations}
          const q = supabase.from('users').select('username')
          ${call}
          return await q.throwOnError()
        }
      `)
    )

  it.each([
    "q.setHeader('Accept', 'text/csv')",
    "q.setHeader('accept', 'text/csv')",
    "q.setHeader('ACCEPT', 'text/csv')",
    "q.setHeader(`Accept`, 'text/csv')",
    "q.setHeader(name, 'text/csv')",
    'q.setHeader(`x-${name}`, id)',
  ])('warns for %s', (call) => {
    expect(header(call)).toEqual([5])
  })

  it.each([
    ["q.setHeader('x-request-id', id)", ''],
    ["q.setHeader('traceparent', id)", ''],
    ['q.setHeader(TRACE, id)', "const TRACE = 'x-trace-id'"],
  ])('does not warn for %s', (call, declarations) => {
    expect(header(call, declarations)).toEqual([])
  })

  it('keeps tracing a builder that is given another header', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        q.setHeader('x-request-id', 'a')
        await q.limit(0)
        return await q.throwOnError()
      }
    `)
    expect(failing(r)).toEqual(widening(6))
  })
})

describe('a discarded match', () => {
  const grade = (source: string) =>
    failing(
      scan(`
        async function f(maybe: unknown) {
          ${source}
        }
      `)
    )

  it('drops the properties that are provably undefined', () => {
    expect(
      grade(`
        const u = undefined
        const q = supabase.from('messages').select('id,channels(id)')
        q.match({ 'channels.id': undefined })
        q.match({ 'channels.id': u, id: undefined })
        q.match({ '"channels"."id"': undefined })
        await q
      `)
    ).toEqual([])
  })

  // round 38: a property that may be `undefined` is not a change that every key set gives, so it is a warning of the
  // request and ends what is traced of it: it comes last
  it('keeps the properties that are sent', () => {
    expect(
      grade(`
        const q = supabase.from('messages').select('id,channels(id)')
        q.match({ 'channels.id': 1 })
        q.match({ id: undefined, 'channels.id': 2 })
        q.match({ 'channels.id': maybe })
        await q
      `)
    ).toEqual(widening(5, 6))
  })

  it('is not a change when nothing is sent, for a single-row rpc call too', () => {
    expect(
      grade(`
        const q = supabase.rpc('function_returning_row')
        q.match({})
        q.match({ id: undefined })
        await q
      `)
    ).toEqual([])
  })

  it('is a change for an rpc call when a property is sent', () => {
    expect(
      grade(`
        const q = supabase.rpc('function_returning_row')
        q.match({ id: 1 })
        await q
      `)
    ).toEqual(widening(5))
  })
})
