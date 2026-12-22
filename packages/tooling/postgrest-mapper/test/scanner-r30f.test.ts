import { FAILING_COVERAGE, scanFiles } from '../src'
import { scan } from './helpers'

const failing = (r: ReturnType<typeof scan>): [string, number][] =>
  r.coverage.filter((c) => FAILING_COVERAGE.has(c.kind)).map((c) => [c.kind, c.location.line])

const warned = (r: ReturnType<typeof scan>, kind: string): number[] =>
  r.coverage.filter((c) => c.kind === kind).map((c) => c.location.line)

const escaped = (r: ReturnType<typeof scan>): number[] => warned(r, 'escaped-builder')

const widening = (...lines: number[]): [string, number][] =>
  lines.map((l) => ['discarded-widening', l])

// The scanner traces the request a builder holds only while every use of it sits in a position it reads fully (the
// allowlist in `escapeContext`). Anywhere else the request is reported as an `escaped-builder` warning and what is done
// to it there is not seen. These tests pin that direction: a form the scanner cannot read warns, it does not pass.

describe('a result method ends the builder', () => {
  it('is a separate promise: a later use of it is not a use of the changed request', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        const first = q.then((res) => res.data)
        await q.limit(0)
        return await first
      }
    `)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })

  it('is not the request an earlier input of a combinator holds: then runs when it is called', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        return await Promise.all([q.then((res) => res.data), q.limit(0)])
      }
    `)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })

  it('still reads its receiver: a change made before the call is a stale use of the receiver only', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        await q.limit(0)
        const p = q.then((res) => res.data)
        return await p
      }
    `)
    expect(failing(r)).toEqual(widening(5))
  })
})

describe('a request that a promise combinator takes in', () => {
  // Since round 32 a conflict that only escaped alternatives bring together (a branch of `?:`, the right of `&&`, the
  // value of a sequence) is the warning at each of them: nothing proves that both run, or that the order is as written.
  // The hard finding needs a change and a holding use that the allowlist reads (`scanner-r32f.test.ts`).
  it('warns for a conditional input of the same combinator that changes it', () => {
    const r = scan(`
      async function f(enabled: boolean) {
        const q = supabase.rpc('function_returning_row')
        return await Promise.all([q.throwOnError(), enabled && q.limit(0)])
      }
    `)
    // the held input (the builder is read while the other input runs) and the change that escaped
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4, 4])
  })

  it('warns for a branch of a conditional input that changes it', () => {
    const r = scan(`
      async function f(enabled: boolean) {
        const q = supabase.rpc('function_returning_row')
        return await Promise.all([q.throwOnError(), enabled ? q.limit(0) : q])
      }
    `)
    // the held input, the consequent and the alternate
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4, 4, 4])
  })

  it('warns for the last expression of a sequence input that changes it', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        return await Promise.all([q.throwOnError(), (log(), q.limit(0))])
      }
    `)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4, 4])
  })

  it('warns where an earlier conditional input holds the request a later input changes', () => {
    const r = scan(`
      async function f(enabled: boolean) {
        const q = supabase.rpc('function_returning_row')
        return await Promise.all([enabled ? q.throwOnError() : q, q.limit(0)])
      }
    `)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([4, 4])
  })

  it('warns where a promise that holds it is kept and its inputs are changed meanwhile', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        const pending = Promise.all([q.throwOnError()])
        await q.limit(0)
        await pending
      }
    `)
    expect(escaped(r)).toEqual([4])
  })

  it('reads inputs that are plain builders, awaited where they are built, without a warning', () => {
    const r = scan(`
      async function f() {
        const a = supabase.rpc('function_returning_row')
        const b = supabase.from('users').select('username')
        const [x, y] = await Promise.all([a.throwOnError(), b.eq('username', 'a')])
        const all = await Promise.allSettled([a.throwOnError()])
        return [x, y, all]
      }
    `)
    expect(failing(r)).toEqual([])
    expect(escaped(r)).toEqual([])
  })
})

describe('a request that leaves the positions the scanner reads', () => {
  it('warns for a conditional receiver', () => {
    const r = scan(`
      async function f(signal?: AbortSignal) {
        const base = supabase.rpc('function_returning_row')
        return await (signal ? base.abortSignal(signal) : base).retry(false)
      }
    `)
    expect(escaped(r)).toEqual([4, 4])
  })

  it('warns for a default parameter', () => {
    const r = scan(`
      async function load(q = supabase.rpc('function_returning_row')) {
        await q.limit(0)
        return await q
      }
    `)
    expect(escaped(r)).toEqual([2])
  })

  it('warns for a computed member', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        const method = 'limit'
        await q[method](0)
        return await q
      }
    `)
    expect(escaped(r)).toEqual([5])
  })

  it('reads a computed member that is a string literal like the named one', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        await q['limit'](0)
        return await q
      }
    `)
    expect(failing(r)).toEqual(widening(5))
    expect(escaped(r)).toEqual([])
  })

  it('warns for a closure that captures it', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        const read = async () => await q.throwOnError()
        await q.limit(0)
        return await read()
      }
    `)
    expect(escaped(r)).toEqual([4])
  })

  it('warns for a loop that uses it', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        for (const n of [1, 2]) {
          await q.throwOnError()
          await q.limit(n)
        }
      }
    `)
    expect(escaped(r)).toEqual([5, 6])
  })

  it('warns for a nested array', () => {
    const r = scan(`
      async function f() {
        const q = supabase.rpc('function_returning_row')
        const [[a]] = await Promise.all([[q]])
        a.limit(0)
        await a
      }
    `)
    expect(escaped(r)).toEqual([4])
  })

  it('warns for a request that another file made, and not for a bare relation builder', () => {
    const r = scanFiles([
      {
        fileName: 'src/q.ts',
        sourceText: `
          export const q = supabase.rpc('function_returning_row')
          export const users = supabase.from('users')
        `,
      },
      {
        fileName: 'src/use.ts',
        sourceText: `
          import { q, users } from './q'
          export async function f() {
            await users.select('username')
            return await q.throwOnError()
          }
        `,
      },
    ])
    expect(
      r.coverage
        .filter((c) => c.kind === 'escaped-builder')
        .map((c) => [c.location.fileName, c.location.line])
    ).toEqual([
      ['src/q.ts', 2],
      ['src/q.ts', 3],
      ['src/use.ts', 5],
    ])
  })

  it.each([
    ['an object property', 'const o = { q }'],
    ['an argument of a function', 'consume(q)'],
    ['an argument of a function that is not a combinator', 'await Promise.resolve(q)'],
    ['a combinator argument that is not an array literal', 'await Promise.all(q)'],
    ['a spread in a combinator array', 'await Promise.all([...q])'],
    ['an operand of &&', 'const x = flag && q'],
    ['an operand of ??', 'const x = other ?? q'],
    ['a default value in a pattern', 'const { a = q } = obj'],
    ['a template', 'const s = `${q}`'],
    ['a let', 'let l = q'],
    ['an annotated const', 'const t: unknown = q'],
    ['an assignment', 'holder.q = q'],
    ['a returned builder', 'return q'],
    ['a combinator whose promise is kept', 'const p = Promise.all([q])'],
    ['a combinator whose promise is dropped', 'Promise.all([q])'],
    ['a member that is not read', 'const u = q.url'],
    ['a method the scanner does not know', 'await q.customMethod()'],
  ])('warns for %s', (_what, statement) => {
    const r = scan(`
      async function f(flag: boolean, other: unknown, obj: any, holder: any) {
        const q = supabase.rpc('function_returning_row')
        ${statement}
      }
    `)
    expect(escaped(r)).toEqual([4])
  })

  it.each([
    ['an await', 'await q'],
    ['an await in a const initializer', 'const res = await q.throwOnError()'],
    ['a destructured await', 'const { data } = await q'],
    ['a returned await', 'return await q'],
    ['an expression statement', 'q'],
    ['void', 'void q'],
    ['a typeof', 'typeof q'],
    ['a test', 'q ? 1 : 2'],
    ['a dropped conditional', 'flag && q'],
    ['a const alias', 'const alias = q\n        await alias'],
    ['a result method', 'const first = q.then((res) => res.data)\n        await first'],
    ['an awaited combinator', 'const [x] = await Promise.all([q])'],
    [
      'an awaited combinator of a map callback that builds its own',
      "await Promise.all([1, 2].map((n) => supabase.from('users').select('username').eq('id', n)))",
    ],
    ['a returned combinator', 'return Promise.all([q])'],
    [
      'a returned combinator that a result method follows',
      'return Promise.all([q]).then((x) => x)',
    ],
    ['a combinator of the wrapped array', 'await Promise.race([q] as const)'],
  ])('does not warn for %s', (_what, statement) => {
    const r = scan(`
      async function f(flag: boolean) {
        const q = supabase.rpc('function_returning_row')
        ${statement}
      }
    `)
    expect(escaped(r)).toEqual([])
    expect(failing(r)).toEqual([])
  })
})

describe('an embed filter whose operand has quoted identifiers', () => {
  it('is an embed when the separator is outside the quotes', () => {
    const r = scan(`
      async function f() {
        supabase.from('s109_dotted').select('id').eq('"x->y".id', 1)
        supabase.from('s109_dotted').select('id').eq('x.id', 1)
        supabase.from('s109_dotted').select('id').eq('"x.y".id', 1)
        supabase.from('s109_dotted').select('id').match({ '"x->y".id': 1 })
      }
    `)
    expect(failing(r)).toEqual(widening(3, 4, 5, 6))
  })

  it('is a column of the relation when the dot is inside the quotes, or in a JSON path', () => {
    const r = scan(`
      async function f() {
        supabase.from('s109_dotted').select('id').eq('"s109_ref.id"', 'x')
        supabase.from('s109_dotted').select('id').eq('data->"a.b"', 1)
        supabase.from('s109_dotted').select('id').eq('data->a.b', 1)
        supabase.from('s109_dotted').select('id').eq('"s109_ref.id"->>k', 1)
      }
    `)
    expect(failing(r)).toEqual([])
  })
})
